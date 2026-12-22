// Kleegr: the real calls module (voiceCalls/kleegrCalls.ts) with a stand-in for WhatsApp behind it, so the
// call service (kleegr/whatsapp, calls-service) can be tested against it. Listens on this computer only.
// node kleegr/calls-stand-in.cjs 48300   then there: CALLS_TEST_EVOLUTION=http://127.0.0.1:48300 go test -run 'Messages|Refused|NotOn' .
const fs = require('fs'), { EventEmitter } = require('events');
const from = (name) => require(require.resolve(name, { paths: [process.cwd(), process.env.KLEEGR_TEST_MODULES || process.cwd()] }));
const ts = from('typescript'), express = from('express');
const source = fs.readFileSync('src/api/integrations/channel/whatsapp/voiceCalls/kleegrCalls.ts', 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { target: 'ES2022', module: 'CommonJS', esModuleInterop: true } }).outputText;
const mod = { exports: {} };
// The tests' key is fixed, so the key made from the API key is replaced by it here.
new Function('require', 'module', 'exports', js)((n) => (n === 'express' ? express : n === 'crypto' ? { ...require('crypto'), createHmac: () => ({ update: () => ({ digest: () => '0123456789abcdef0123456789abcdef' }) }) } : require(n)), mod, mod.exports);
const { attachKleegrCalls, kleegrCallsRouter, unpackNode, packNode } = mod.exports;

const LID = '900100200300@lid', OPEN = '15550001111@s.whatsapp.net';
let sock, sent = [];
const fresh = () => {
  sent = [];
  const s = sock = {
    ws: new EventEmitter(), ev: new EventEmitter(),
    authState: { creds: { me: { id: '15559990000:7@s.whatsapp.net', lid: '800@lid' }, account: {}, platform: 'smba' }, keys: { get: async () => ({}) } },
    sendNode: async (n) => { sent.push(packNode(n)); },
    getUSyncDevices: async ([jid]) => (jid === LID ? [{ user: '900100200300', device: 0, jid: LID }, { user: '900100200300', device: 3, jid: '900100200300:3@lid' }] : []),
    assertSessions: async () => true,
    createParticipantNodes: async (jids) => ({ shouldIncludeDeviceIdentity: true, nodes: jids.map((jid) => ({ tag: 'to', attrs: { jid }, content: [{ tag: 'enc', attrs: { v: '2', type: 'pkmsg' }, content: Buffer.from('sealed ' + jid) }] })) }),
    signalRepository: { lidMapping: { getLIDForPN: async (pn) => (pn === OPEN ? '900100200300:0@lid' : null) }, decryptMessage: async ({ ciphertext }) => Buffer.concat([ciphertext, Buffer.from([3, 3, 3])]) },
  };
  attachKleegrCalls('loc one', s, { version: '2.3000.1', identity: () => Buffer.from('who we are') });
  s.ev.emit('connection.update', { connection: 'open' });
};
fresh();
const app = express();
app.use(express.json());
app.use('/kleegr-calls', kleegrCallsRouter(() => 'x'));
app.post('/test/reset', (_q, r) => { fresh(); r.json({}); });
app.post('/test/sent', (_q, r) => r.json(sent));
app.post('/test/open', (q, r) => { sock.ev.emit('connection.update', { connection: q.body.open ? 'open' : 'close' }); r.json({}); });
app.post('/test/emit', (q, r) => { sock.ws.emit(q.body.event === 'ack' ? 'CB:ack,class:call' : 'CB:call', unpackNode(q.body.node)); r.json({}); });
app.listen(Number(process.argv[2] || 48300), '127.0.0.1', () => console.log('ready'));
