// Kleegr: calls on a number's own link (voiceCalls/kleegrCalls.ts), against a stand-in for WhatsApp.
// Run from repo root: node kleegr/test-calls.cjs
const fs = require('fs'), http = require('http'), assert = require('assert/strict'), { EventEmitter } = require('events');
const from = (name) => require(require.resolve(name, { paths: [process.cwd(), process.env.KLEEGR_TEST_MODULES || process.cwd()] }));
const ts = from('typescript'), express = from('express'), compression = from('compression');
const file = 'src/api/integrations/channel/whatsapp/voiceCalls/kleegrCalls.ts';
const js = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { target: 'ES2022', module: 'CommonJS', esModuleInterop: true } }).outputText;
const mod = { exports: {} };
new Function('require', 'module', 'exports', js)((n) => (n === 'express' ? express : require(n)), mod, mod.exports);
const { attachKleegrCalls, detachKleegrCalls, kleegrCallsRouter, kleegrCallsKey } = mod.exports;

const API = 'the-servers-own-key', KEY = kleegrCallsKey(API), PN = '15550001111@s.whatsapp.net', LID = '900100200300@lid';
const pad = (b, n = 5) => Buffer.concat([b, Buffer.alloc(n, n)]);
function socket(over = {}) {
  const s = {
    ws: new EventEmitter(), ev: new EventEmitter(), sent: [], asked: [], lids: {}, bad: new Set(), fresh: true,
    authState: { creds: { me: { id: '15559990000:7@s.whatsapp.net', lid: '800@lid' }, account: { a: 1 }, platform: 'smba' }, keys: { get: async (_t, ids) => ({ [ids[0]]: s.token && ids[0] === LID ? { token: s.token } : undefined }) } },
    sendNode: async (n) => { s.sent.push(n); },
    getUSyncDevices: async (jids) => { s.asked.push(jids[0]); if (jids[0] === PN) s.lids[PN] = '900100200300:0@lid'; return jids[0] === LID ? [{ user: '900100200300', device: 0, jid: LID }, { user: '900100200300', device: 3, jid: '900100200300:3@lid' }] : []; },
    assertSessions: async () => true,
    createParticipantNodes: async (jids, message, extra) => {
      if (jids.some((j) => s.bad.has(j))) throw new Error('no session for ' + jids);
      assert.equal(extra.count, '0'); s.key = message.call.callKey;
      return { shouldIncludeDeviceIdentity: s.fresh, nodes: jids.map((jid) => ({ tag: 'to', attrs: { jid }, content: [{ tag: 'enc', attrs: { v: '2', type: s.fresh ? 'pkmsg' : 'msg' }, content: Buffer.from('sealed ' + jid) }] })) };
    },
    signalRepository: { lidMapping: { getLIDForPN: async (pn) => s.lids[pn] || null }, decryptMessage: async (o) => { s.opened = o; return pad(Buffer.from('the key')); } },
    ...over,
  };
  return s;
}
const about = { version: '2.3000.1', identity: (a) => Buffer.from(JSON.stringify(a)) };
const app = express();
app.use(express.json(), compression());
app.use('/kleegr-calls', kleegrCallsRouter(() => API));
const server = http.createServer(app).listen(0, '127.0.0.1');
const url = (p) => `http://127.0.0.1:${server.address().port}/kleegr-calls/${p}`;
const post = async (p, body, key = KEY) => { const r = await fetch(url(p), { method: 'POST', headers: { 'content-type': 'application/json', 'x-kleegr-calls-key': key }, body: JSON.stringify(body || {}) }); return [r.status, await r.json()]; };
async function listen(name) {
  const stop = new AbortController(), got = [], waiting = [];
  const r = await fetch(url(`${name}/events`), { headers: { 'x-kleegr-calls-key': KEY, 'accept-encoding': 'gzip' }, signal: stop.signal });
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-encoding'), null, 'the stream must not be held back by compression');
  (async () => { let text = ''; const d = new TextDecoder(); for await (const c of r.body) { text += d.decode(c, { stream: true }); let i; while ((i = text.indexOf('\n\n')) >= 0) { const m = /^event: (\w+)\ndata: (.*)$/s.exec(text.slice(0, i)); text = text.slice(i + 2); if (m) { const e = [m[1], JSON.parse(m[2])]; waiting.length ? waiting.shift()(e) : got.push(e); } } } })().catch(() => {});
  return { next: () => (got.length ? Promise.resolve(got.shift()) : new Promise((ok, no) => { const t = setTimeout(() => no(new Error('no event')), 2000); waiting.push((e) => { clearTimeout(t); ok(e); }); })), left: () => got.length, stop: () => stop.abort() };
}
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
(async () => {
  await tick();
  const s = socket();
  attachKleegrCalls('n1', s, about);
  // Nothing without the key, and nothing before the call service listens.
  assert.equal((await post('n1/peer', { number: '15550001111' }, 'wrong'))[0], 401);
  assert.equal((await post('n1/peer', { number: '15550001111' }, API))[0], 401, "the server's own key must not work here");
  assert.equal((await fetch(url('n1/events'))).status, 401);
  assert.deepEqual(await post('n1/peer', { number: '15550001111' }), [409, { error: 'off' }]);
  assert.equal((await fetch(url('nobody/events'), { headers: { 'x-kleegr-calls-key': KEY } })).status, 404);
  process.env.KLEEGR_CALLS = 'off'; assert.equal((await post('n1/peer'))[0], 404); delete process.env.KLEEGR_CALLS;

  const l = await listen('n1');
  assert.deepEqual(await l.next(), ['line', { open: false, id: '15559990000:7@s.whatsapp.net', lid: '800@lid', platform: 'smba', version: '2.3000.1' }]);
  assert.deepEqual(await post('n1/peer', { number: '15550001111' }), [409, { error: 'offline' }]);
  s.ev.emit('connection.update', { connection: 'connecting' }); s.ev.emit('connection.update', { connection: 'open' });
  assert.equal((await l.next())[1].open, true);

  // Who to ring: the hidden id is looked up, learned when unknown, and its token goes along.
  assert.deepEqual(await post('n1/peer', { number: '15550001111' }), [200, { lid: LID, devices: [LID, '900100200300:3@lid'], token: '' }]);
  assert.deepEqual(s.asked, [PN, LID]);
  s.token = Buffer.from('tok'); s.asked.length = 0;
  assert.equal((await post('n1/peer', { number: '15550001111' }))[1].token, Buffer.from('tok').toString('base64'));
  assert.deepEqual(s.asked, [LID]);
  assert.equal((await post('n1/peer', { lid: LID }))[0], 200);
  assert.deepEqual(await post('n1/peer', { number: '15552223333' }), [422, { error: 'not_on_whatsapp' }]);
  assert.equal((await post('n1/peer', { number: 'x' }))[0], 422);

  // The call's key per device; one broken device doesn't stop the others.
  const key = Buffer.alloc(32, 9).toString('base64');
  let [code, r] = await post('n1/encrypt', { key, devices: [LID, '900100200300:3@lid'] });
  assert.equal(code, 200); assert.equal(r.keys.length, 2); assert.equal(r.keys[1].device, '900100200300:3@lid'); assert.equal(r.keys[0].type, 'pkmsg');
  assert.equal(Buffer.from(r.keys[0].ciphertext, 'base64').toString(), 'sealed ' + LID); assert.equal(Buffer.from(r.identity, 'base64').toString(), '{"a":1}');
  assert.equal(Buffer.compare(s.key, Buffer.alloc(32, 9)), 0);
  s.fresh = false; s.bad.add('900100200300:3@lid');
  [code, r] = await post('n1/encrypt', { key, devices: [LID, '900100200300:3@lid'] });
  assert.deepEqual([code, r.keys.map((k) => k.device), r.identity], [200, [LID], '']);
  s.bad.add(LID); assert.deepEqual(await post('n1/encrypt', { key, devices: [LID] }), [422, { error: 'no_session' }]);
  assert.equal((await post('n1/encrypt', { key: 'AAAA', devices: [LID] }))[0], 422);

  // Stanzas keep their binary parts both ways; only call stanzas may go out.
  const wire = { tag: 'call', attrs: { from: LID, id: 'A1', t: '1' }, content: [{ tag: 'offer', attrs: { 'call-id': 'C' }, content: [{ tag: 'enc', attrs: { type: 'msg' }, content: Buffer.from([0, 255, 7]) }, { tag: 'te', attrs: {}, content: 'text' }, { tag: 'empty', attrs: {} }] }] };
  s.ws.emit('CB:call', wire);
  const [kind, seen] = await l.next();
  assert.equal(kind, 'call'); assert.deepEqual(seen.content[0].content[0].content, { b: 'AP8H' });
  s.ws.emit('CB:ack,class:call', { tag: 'ack', attrs: { class: 'call', id: 'A1' } }); assert.equal((await l.next())[0], 'ack');
  assert.equal((await post('n1/send', { node: { ...seen, attrs: { id: 'A1', to: LID } } }))[0], 200);
  assert.deepEqual(s.sent[0], { ...wire, attrs: { id: 'A1', to: LID } }); assert.ok(Buffer.isBuffer(s.sent[0].content[0].content[0].content));
  for (const node of [{ tag: 'message', attrs: { id: '1', to: LID } }, { tag: 'iq', attrs: { id: '1', to: 's.whatsapp.net' } }, { tag: 'ack', attrs: { id: '1', to: LID, class: 'message' } }, { tag: 'call', attrs: { to: LID } }]) assert.deepEqual(await post('n1/send', { node }), [422, { error: 'stanza' }]);
  assert.equal(s.sent.length, 1);

  // An incoming key, with its padding taken off, under the caller's hidden id.
  assert.deepEqual(await post('n1/decrypt', { from: PN, type: 'pkmsg', ciphertext: 'AAEC' }), [200, { message: Buffer.from('the key').toString('base64') }]);
  assert.equal(s.opened.jid, '900100200300:0@lid'); assert.deepEqual([...s.opened.ciphertext], [0, 1, 2]);
  s.signalRepository.decryptMessage = async () => { throw new Error('secret text ' + PN); };
  assert.deepEqual(await post('n1/decrypt', { from: LID, type: 'msg', ciphertext: 'AA' }), [502, { error: 'failed' }]);

  // The number reconnects: only the new connection counts.
  const s2 = socket(); attachKleegrCalls('n1', s2, about);
  s.ws.emit('CB:call', wire); s.ev.emit('connection.update', { connection: 'open' }); await tick(); assert.equal(l.left(), 0);
  assert.equal((await post('n1/peer', { lid: LID }))[1].error, 'offline');
  s2.ev.emit('connection.update', { connection: 'open' }); assert.equal((await l.next())[1].open, true);
  assert.equal((await post('n1/peer', { lid: LID }))[0], 200);
  // A closed connection is told of once, then let go of: also when the phone logged it out itself.
  s2.ev.emit('connection.update', { connection: 'close' });
  const [, closed] = await l.next(); assert.deepEqual([closed.open, closed.lid], [false, '800@lid']);
  const later = await listen('n1'); assert.deepEqual((await later.next())[1].id, ''); later.stop();
  assert.equal((await post('n1/peer', { lid: LID }))[1].error, 'offline');
  const s3 = socket(); attachKleegrCalls('n1', s3, about); s3.ev.emit('connection.update', { connection: 'open' });
  assert.equal((await l.next())[1].open, true); assert.equal((await post('n1/peer', { lid: LID }))[0], 200);
  detachKleegrCalls('n1'); assert.equal((await l.next())[1].open, false);
  // Closing the stream switches the number off again.
  l.stop(); await tick(60); assert.deepEqual(await post('n1/peer', { lid: LID }), [409, { error: 'off' }]);
  console.log('PASS: calls on the number\'s own link (key, off by default, who to ring, keys per device, stanzas both ways, reconnect)');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
