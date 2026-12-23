// A made-up WhatsApp for rehearsals: enough of its login for a linked number to
// come online, and nothing else. No real number, message or key is ever in here.
// It answers on wss://web.whatsapp.com inside the rehearsal's own network only.
// GET /seen on port 8081 says who is signed in, and with which link. POST /send?number= sends that
// number one stanza (bytes as {"b64"}), GET /got?number= lists the acks and receipts it answered with.
// As the real one: after a sign-in it says when all that waited has been handed over, and it keeps back what
// is behind a status until that is answered. GET /hold?number=&is=1 makes it keep everything back.
// POST /phone gives it a made-up person's device (its keys), so that a number can write to it, and
// GET /sent?number= lists what a number sent, still locked. It takes any photo and throws it away.
import { createRequire } from 'module';
import http from 'http';
import https from 'https';
import fs from 'fs';
import { pathToFileURL } from 'url';

const require = createRequire(process.env.MODULES ? process.env.MODULES + '/x.js' : import.meta.url);
const { WebSocketServer } = require('ws');
const baileys = await import(pathToFileURL(require.resolve('baileys')).href);
const { proto, Curve, sha256, hkdf, aesEncryptGCM, aesDecryptGCM, encodeBinaryNode, decodeBinaryNode } = baileys;

const MODE = Buffer.from('Noise_XX_25519_AESGCM_SHA256\0\0\0\0');
const HEADER = Buffer.from([87, 65, 6, 3]); // "WA", its protocol and dictionary versions
const online = new Map(); // the number -> { link, since, times }
const times = new Map();
const refuse = new Set(); // numbers whose link "was removed on the phone"
let down = false;
const got = new Map(); // the number -> its acks and receipts
const held = new Set(); // numbers that stay connected and get nothing
const people = new Map(); // somebody's number -> { lid, devices: { 7: its keys } }
const sent = new Map(); // the number -> the messages it sent
const seal = (n) => ({ ...n, content: Array.isArray(n.content) ? n.content.map(seal) : n.content instanceof Uint8Array ? { b64: Buffer.from(n.content).toString('base64') } : n.content });

/** What a number asks before it writes to somebody: who has which devices, their keys, where photos go, who is in a group. */
function answer(node) {
  const [ask] = Array.isArray(node.content) ? node.content : [];
  const user = (jid) => String(jid).split('@')[0].split(':')[0];
  const person = (jid) => people.get(user(jid)) || [...people.values()].find((p) => user(p.lid) === user(jid));
  const uint = (n, size) => { const b = Buffer.alloc(size); b.writeUIntBE(n, 0, size); return b; };
  if (ask?.tag === 'usync') {
    const list = ask.content.find((c) => c.tag === 'list').content.map((u) => {
      const phone = u.content?.find?.((c) => c.tag === 'contact')?.content;
      const jid = u.attrs.jid || Buffer.from(phone).toString().replace('+', '') + '@s.whatsapp.net', p = person(jid);
      if (!p) return { tag: 'user', attrs: { jid }, content: [{ tag: 'contact', attrs: { type: 'out' } }, { tag: 'devices', attrs: {}, content: [{ tag: 'device-list', attrs: {}, content: [] }] }] };
      return { tag: 'user', attrs: { jid }, content: [{ tag: 'contact', attrs: { type: 'in' } }, { tag: 'lid', attrs: { val: p.lid } }, { tag: 'devices', attrs: {}, content: [{ tag: 'device-list', attrs: {}, content: Object.keys(p.devices).map((id) => ({ tag: 'device', attrs: { id, 'key-index': '1' } })) }] }] };
    });
    return [{ tag: 'usync', attrs: {}, content: [{ tag: 'result', attrs: {} }, { tag: 'list', attrs: {}, content: list }] }];
  }
  if (node.attrs.xmlns === 'encrypt' && ask?.tag === 'key') return [{ tag: 'list', attrs: {}, content: ask.content.map((u) => {
    const { devices } = person(u.attrs.jid), k = devices[u.attrs.jid.match(/:(\d+)@/)?.[1] || 0] || Object.values(devices)[0], one = k.pre.shift();
    const child = (tag, content) => ({ tag, attrs: {}, content });
    return { tag: 'user', attrs: { jid: u.attrs.jid }, content: [child('registration', uint(k.registrationId, 4)), child('type', Buffer.from([5])), child('identity', Buffer.from(k.identity, 'base64')), child('skey', [child('id', uint(k.signed.id, 3)), child('value', Buffer.from(k.signed.key, 'base64')), child('signature', Buffer.from(k.signed.signature, 'base64'))]), ...(one ? [child('key', [child('id', uint(one.id, 3)), child('value', Buffer.from(one.key, 'base64'))])] : [])] };
  }) }];
  if (ask?.tag === 'media_conn') return [{ tag: 'media_conn', attrs: { auth: 'x', ttl: '300' }, content: [{ tag: 'host', attrs: { hostname: 'web.whatsapp.com', maxContentLengthBytes: '99999999' } }] }];
  if (node.attrs.xmlns === 'w:g2' && String(node.attrs.to).endsWith('@g.us')) return [{ tag: 'group', attrs: { id: user(node.attrs.to), subject: 'Rehearsal', s_t: '1', creation: '1', addressing_mode: 'lid' }, content: [...people.values()].map((p) => ({ tag: 'participant', attrs: { jid: p.lid } })) }];
}

const iv = (n) => { const b = Buffer.alloc(12); b.writeUInt32BE(n, 8); return b; };

/** The server's half of the Noise handshake that Baileys speaks. */
class Wire {
  constructor(ws) { this.ws = ws; this.buffer = Buffer.alloc(0); this.step = 'hello'; this.hash = MODE; this.salt = MODE; this.enc = MODE; this.dec = MODE; this.w = 0; this.r = 0; this.done = false; this.add(HEADER); }
  add(d) { if (!this.done) this.hash = sha256(Buffer.concat([this.hash, d])); }
  encrypt(d) { const out = aesEncryptGCM(d, this.enc, iv(this.w++), this.done ? Buffer.alloc(0) : this.hash); this.add(out); return out; }
  decrypt(d) { const out = aesDecryptGCM(d, this.dec, iv(this.done ? this.r++ : this.w++), this.done ? Buffer.alloc(0) : this.hash); this.add(d); return out; }
  async split(d) { const k = Buffer.from(await hkdf(Buffer.from(d), 64, { salt: this.salt, info: '' })); return [k.subarray(0, 32), k.subarray(32)]; }
  async mix(d) { const [s, k] = await this.split(d); this.salt = s; this.enc = this.dec = k; this.w = this.r = 0; }
  async finish() { const [theirs, ours] = await this.split(new Uint8Array(0)); this.enc = ours; this.dec = theirs; this.w = this.r = 0; this.done = true; }
  frame(d) { const f = Buffer.alloc(3 + d.length); f.writeUInt8(d.length >> 16, 0); f.writeUInt16BE(d.length & 65535, 1); Buffer.from(d).copy(f, 3); this.ws.send(f); }
  node(n) { this.frame(this.encrypt(encodeBinaryNode(n))); }
  waiting = []; behind = null; // the status that isn't answered yet
  hand(n) {
    if (held.has(this.number) || this.behind) return void this.waiting.push(n);
    if (n.tag === 'status') this.behind = n.attrs.id;
    this.node(n);
  }
  answered(id) { if (id === this.behind) { // nothing is behind: null, as after a hold
    this.behind = null; const all = this.waiting.splice(0); for (const n of all) this.hand(n); } }
}

async function onFrame(wire, frame) {
  if (wire.step === 'hello') {
    const { clientHello } = proto.HandshakeMessage.decode(frame);
    const mine = Curve.generateKeyPair(), fixed = Curve.generateKeyPair();
    const theirs = Buffer.from(clientHello.ephemeral);
    wire.add(theirs); wire.add(mine.public);
    await wire.mix(Curve.sharedKey(mine.private, theirs));
    const hidden = wire.encrypt(fixed.public);
    await wire.mix(Curve.sharedKey(fixed.private, theirs));
    const details = proto.CertChain.NoiseCertificate.Details.encode({ serial: 1, issuerSerial: 0, key: fixed.public }).finish();
    const payload = wire.encrypt(proto.CertChain.encode({ intermediate: { details, signature: Buffer.alloc(64) }, leaf: { details, signature: Buffer.alloc(64) } }).finish());
    wire.mine = mine; wire.step = 'finish';
    return wire.frame(proto.HandshakeMessage.encode({ serverHello: { ephemeral: mine.public, static: hidden, payload } }).finish());
  }
  if (wire.step === 'finish') {
    const { clientFinish } = proto.HandshakeMessage.decode(frame);
    const link = Buffer.from(wire.decrypt(clientFinish.static));
    await wire.mix(Curve.sharedKey(wire.mine.private, link));
    const login = proto.ClientPayload.decode(wire.decrypt(clientFinish.payload));
    await wire.finish(); wire.step = 'open';
    const number = login.username ? String(login.username) : '';
    if (!number) return; // it asks for a new code: a rehearsal never gives one
    if (refuse.has(number)) {
      wire.node({ tag: 'failure', attrs: { reason: '401', location: 'atn' } });
      return wire.ws.close();
    }
    wire.number = number;
    times.set(number, (times.get(number) || 0) + 1);
    online.set(number, { wire, link: link.toString('hex'), device: login.device, since: Date.now() });
    // The real one is far away. Baileys isn't ready yet for an answer that comes within a millisecond.
    await new Promise((done) => setTimeout(done, 60));
    setTimeout(() => wire.hand({ tag: 'ib', attrs: { from: 's.whatsapp.net' }, content: [{ tag: 'offline', attrs: { count: '0' } }] }), 300);
    return wire.node({ tag: 'success', attrs: { t: String(Math.floor(Date.now() / 1000)), props: '27', companion_enc_static: 'x', lid: `9${number}@lid`, display_name: 'Rehearsal', location: 'atn' } });
  }
  const node = await decodeBinaryNode(wire.decrypt(frame));
  if (['ack', 'receipt'].includes(node.tag)) got.set(wire.number, [...(got.get(wire.number) || []), { tag: node.tag, attrs: node.attrs }]);
  if (['ack', 'receipt'].includes(node.tag)) wire.answered(node.attrs.id);
  if (node.tag === 'message') {
    sent.set(wire.number, [...(sent.get(wire.number) || []), seal(node)]);
    wire.node({ tag: 'ack', attrs: { class: 'message', id: node.attrs.id, from: node.attrs.to, t: String(Math.floor(Date.now() / 1000)) } });
  }
  if (node.tag !== 'iq' || !['get', 'set'].includes(node.attrs.type)) return;
  const counts = Array.isArray(node.content) && node.content.some((c) => c.tag === 'count');
  wire.node({ tag: 'iq', attrs: { from: 's.whatsapp.net', type: 'result', id: node.attrs.id }, content: counts ? [{ tag: 'count', attrs: { value: '99' } }] : answer(node) });
}

// Without a certificate (a test on one computer) it speaks plain ws.
const web = (process.env.TLS_KEY ? https : http).createServer(process.env.TLS_KEY ? { key: fs.readFileSync(process.env.TLS_KEY), cert: fs.readFileSync(process.env.TLS_CERT) } : {}, (q, r) => {
  if (q.url === '/sw.js') return r.end('"client_revision":1030000000');
  if (q.method === 'POST' && q.url.startsWith('/mms/')) return q.resume().on('end', () => r.end(JSON.stringify({ url: 'https://web.whatsapp.com/photo', direct_path: '/photo' })));
  r.writeHead(404).end();
});
new WebSocketServer({ server: web }).on('connection', (ws) => {
  if (down) return ws.terminate();
  const wire = new Wire(ws);
  let work = Promise.resolve(), started = false;
  ws.on('message', (data) => {
    wire.buffer = Buffer.concat([wire.buffer, data]);
    if (!started && wire.buffer.length >= 4) { started = true; wire.buffer = wire.buffer.subarray(4); }
    while (wire.buffer.length >= 3) {
      const size = (wire.buffer.readUInt8(0) << 16) | wire.buffer.readUInt16BE(1);
      if (wire.buffer.length < size + 3) break;
      const frame = wire.buffer.subarray(3, size + 3);
      wire.buffer = wire.buffer.subarray(size + 3);
      work = work.then(() => onFrame(wire, frame)).catch((e) => { console.log('dropped', wire.step, e.message); ws.terminate(); });
    }
  });
  ws.on('close', () => { if (online.get(wire.number)?.wire === wire) online.delete(wire.number); });
});
web.listen(Number(process.env.PORT || 443));

const withBytes = (n) => ({ ...n, content: Array.isArray(n.content) ? n.content.map(withBytes) : n.content?.b64 ? Buffer.from(n.content.b64, 'base64') : n.content });
http.createServer(async (q, r) => {
  const url = new URL(q.url, 'http://x'), number = url.searchParams.get('number');
  if (url.pathname === '/remove') { refuse.add(number); online.get(number)?.wire.ws.terminate(); }
  if (url.pathname === '/down') { down = url.searchParams.get('is') === '1'; if (down) for (const o of online.values()) o.wire.ws.terminate(); }
  if (url.pathname === '/hold') {
    if (url.searchParams.get('is') === '1') held.add(number);
    else { held.delete(number); online.get(number)?.wire.answered(null); }
  }
  r.setHeader('Content-Type', 'application/json');
  if (url.pathname === '/sent') return r.end(JSON.stringify(sent.get(number) || []));
  if (url.pathname === '/phone') {
    let body = '';
    for await (const part of q) body += part;
    const { lid, device, ...keys } = JSON.parse(body);
    people.set(number, { lid, devices: { ...people.get(number)?.devices, [device]: keys } });
  }
  if (url.pathname === '/got') return r.end(JSON.stringify(got.get(number) || []));
  if (url.pathname === '/send') {
    let body = '';
    for await (const part of q) body += part;
    online.get(number)?.wire.hand(withBytes(JSON.parse(body)));
  }
  r.end(JSON.stringify([...online].map(([n, o]) => ({ number: n, link: o.link, device: o.device, logins: times.get(n) })).sort((a, b) => (a.number < b.number ? -1 : 1))));
}).listen(Number(process.env.PORT_SEEN || 8081), () => console.log('the made-up WhatsApp is up'));
