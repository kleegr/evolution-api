// A made-up WhatsApp for rehearsals: enough of its login for a linked number to
// come online, and nothing else. No real number, message or key is ever in here.
// It answers on wss://web.whatsapp.com inside the rehearsal's own network only.
// GET /seen on port 8081 says who is signed in, and with which link. POST /send?number= sends that
// number one stanza (bytes as {"b64"}), GET /got?number= lists the acks and receipts it answered with.
// As the real one: after a sign-in it says when all that waited has been handed over, and it keeps back what
// is behind a status until that is answered. GET /hold?number=&is=1 makes it keep everything back.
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
  if (node.tag !== 'iq' || !['get', 'set'].includes(node.attrs.type)) return;
  const counts = Array.isArray(node.content) && node.content.some((c) => c.tag === 'count');
  wire.node({ tag: 'iq', attrs: { from: 's.whatsapp.net', type: 'result', id: node.attrs.id }, content: counts ? [{ tag: 'count', attrs: { value: '99' } }] : undefined });
}

// Without a certificate (a test on one computer) it speaks plain ws.
const web = (process.env.TLS_KEY ? https : http).createServer(process.env.TLS_KEY ? { key: fs.readFileSync(process.env.TLS_KEY), cert: fs.readFileSync(process.env.TLS_CERT) } : {}, (q, r) => (q.url === '/sw.js' ? r.end('"client_revision":1030000000') : r.writeHead(404).end()));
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
  if (url.pathname === '/got') return r.end(JSON.stringify(got.get(number) || []));
  if (url.pathname === '/send') {
    let body = '';
    for await (const part of q) body += part;
    online.get(number)?.wire.hand(withBytes(JSON.parse(body)));
  }
  r.end(JSON.stringify([...online].map(([n, o]) => ({ number: n, link: o.link, device: o.device, logins: times.get(n) })).sort((a, b) => (a.number < b.number ? -1 : 1))));
}).listen(Number(process.env.PORT_SEEN || 8081), () => console.log('the made-up WhatsApp is up'));
