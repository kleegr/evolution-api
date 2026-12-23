// Kleegr: a contact's status, really encrypted, goes from the made-up WhatsApp (rehearsal/) through
// the patched Baileys to messages.upsert, live and from the backlog; a number that doesn't take
// statuses only answers; and WhatsApp never gets an error back for one (it would cut the line).
//   node kleegr/test-statuses-come-in.mjs [folder with node_modules]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] || '.');
const require = createRequire(root + '/x.js');
process.env.MODULES = root; process.env.PORT = '18443'; process.env.PORT_SEEN = '18081';
const B = await import(pathToFileURL(require.resolve('baileys')).href);
await import(new URL('./rehearsal/fake-whatsapp.mjs', import.meta.url).href);
const { default: makeWASocket, initAuthCreds, proto, encodeWAMessage, isJidBroadcast, generateSignalPubKey, Curve } = B;
const { makeLibSignalRepository } = await import(pathToFileURL(path.join(path.dirname(require.resolve('baileys')), 'Signal/libsignal.js')).href);

const quiet = { level: 'silent', child: () => quiet, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const memory = () => {
  const data = {};
  const keys = {
    get: async (type, ids) => Object.fromEntries(ids.map((id) => [id, data[`${type}-${id}`]]).filter(([, v]) => v != null)),
    set: async (all) => { for (const type in all) for (const id in all[type]) { const v = all[type][id]; if (v == null) delete data[`${type}-${id}`]; else data[`${type}-${id}`] = v; } },
    isInTransaction: () => false,
    transaction: (work) => work(),
  };
  return keys;
};

async function connect(number, takesStatuses) {
  const creds = { ...initAuthCreds(), registered: true, me: { id: `${number}:5@s.whatsapp.net`, lid: `9${number}:5@lid`, name: 'Test' }, account: { details: Buffer.from('x'), accountSignatureKey: Buffer.alloc(32), accountSignature: Buffer.alloc(64), deviceSignature: Buffer.alloc(64) } };
  const pre = Curve.generateKeyPair(), keys = memory();
  await keys.set({ 'pre-key': { 900: pre } }); // far from the ones Baileys makes itself
  const sock = makeWASocket({ auth: { creds, keys }, logger: quiet, waWebSocketUrl: 'ws://localhost:18443', version: [2, 3000, 1030000000], fireInitQueries: false, shouldIgnoreJid: (jid) => !takesStatuses && isJidBroadcast(jid) });
  const came = [];
  sock.ev.on('messages.upsert', ({ messages, type }) => came.push(...messages.map((m) => ({ ...m, how: type }))));
  await new Promise((done, no) => { sock.ev.on('connection.update', ({ connection, lastDisconnect }) => (connection === 'open' ? done() : connection === 'close' && no(lastDisconnect?.error))); });
  return { number, creds, pre, sock, came };
}

/** Somebody's phone, posting one status to that number's linked device. */
async function phone(pn, lid, to) {
  const creds = { ...initAuthCreds(), me: { id: `${pn}@s.whatsapp.net` } };
  const signal = makeLibSignalRepository({ creds, keys: memory() }, quiet);
  const device = `${to.number}:5@s.whatsapp.net`;
  await signal.injectE2ESession({ jid: device, session: { registrationId: to.creds.registrationId, identityKey: generateSignalPubKey(to.creds.signedIdentityKey.public), signedPreKey: { keyId: to.creds.signedPreKey.keyId, publicKey: generateSignalPubKey(to.creds.signedPreKey.keyPair.public), signature: to.creds.signedPreKey.signature }, preKey: { keyId: 900, publicKey: generateSignalPubKey(to.pre.public) } } });
  return async (id, message, { offline, break: broken } = {}) => {
    const { ciphertext, senderKeyDistributionMessage } = await signal.encryptGroupMessage({ group: 'status@broadcast', data: encodeWAMessage(message), meId: `${lid}@lid` });
    const own = await signal.encryptMessage({ jid: device, data: encodeWAMessage({ senderKeyDistributionMessage: { groupId: 'status@broadcast', axolotlSenderKeyDistributionMessage: senderKeyDistributionMessage } }) });
    const b64 = (b) => ({ b64: Buffer.from(b).toString('base64') });
    const bytes = Buffer.from(ciphertext);
    if (broken) bytes[bytes.length - 1] ^= 1;
    const node = { tag: 'status', attrs: { from: 'status@broadcast', type: message.imageMessage ? 'media' : 'text', id, participant: `${lid}@lid`, participant_pn: `${pn}@s.whatsapp.net`, t: String(Math.floor(Date.now() / 1000)), notify: 'Moshe', ...(offline && { offline: '1' }) }, content: [{ tag: 'enc', attrs: { v: '2', type: own.type }, content: b64(own.ciphertext) }, { tag: 'enc', attrs: { v: '2', type: 'skmsg' }, content: b64(bytes) }] };
    await fetch(`http://localhost:18081/send?number=${to.number}`, { method: 'POST', body: JSON.stringify(node) });
    await wait(700);
  };
}
const answers = async (n) => (await fetch(`http://localhost:18081/got?number=${n.number}`)).json();
const forOne = async (n, id) => (await answers(n)).filter((a) => a.attrs.id === id);

const taking = await connect('15550000001', true);
const post = await phone('15550000009', '77700000009', taking);
await post('3A00TEXT', { extendedTextMessage: { text: 'Good week' } });
await post('3A00PHOTO', { imageMessage: { caption: 'Hi', mimetype: 'image/jpeg' } }, { offline: true });
assert.deepEqual(taking.came.map((m) => [m.key.id, m.key.remoteJid, m.key.participant, m.key.remoteJidAlt, m.key.fromMe, m.how, m.pushName]), [
  ['3A00TEXT', 'status@broadcast', '77700000009@lid', '15550000009@s.whatsapp.net', false, 'notify', 'Moshe'],
  ['3A00PHOTO', 'status@broadcast', '77700000009@lid', '15550000009@s.whatsapp.net', false, 'append', 'Moshe'],
]);
assert.equal(taking.came[0].message.extendedTextMessage.text, 'Good week');
assert.equal(taking.came[1].message.imageMessage.caption, 'Hi');
for (const id of ['3A00TEXT', '3A00PHOTO']) {
  const a = await forOne(taking, id);
  assert.equal(a.length, 1, `${id} answered once: ${JSON.stringify(a)}`);
  assert.equal(a[0].tag, 'receipt');
  assert.ok(!['read', 'read-self', 'played'].includes(a[0].attrs.type), 'nobody is told that we looked');
}
// One that can't be opened: asked for again, answered without an error, and the next one comes in.
await post('3A00BROKEN', { extendedTextMessage: { text: 'x' } }, { break: true });
await wait(600);
const broken = await forOne(taking, '3A00BROKEN');
assert.ok(broken.some((a) => a.tag === 'receipt' && a.attrs.type === 'retry'), JSON.stringify(broken));
assert.ok(broken.some((a) => a.tag === 'ack' && a.attrs.class === 'status'), JSON.stringify(broken));
await post('3A00AFTER', { extendedTextMessage: { text: 'Next' } });
assert.equal(taking.came.at(-1).message?.extendedTextMessage?.text, 'Next');
// Nothing in it at all.
await fetch('http://localhost:18081/send?number=15550000001', { method: 'POST', body: JSON.stringify({ tag: 'status', attrs: { from: 'status@broadcast', type: 'text', id: '3A00EMPTY', participant: '77700000009@lid', t: '1' }, content: [] }) });
await wait(400);
assert.deepEqual((await forOne(taking, '3A00EMPTY')).map((a) => [a.tag, a.attrs.class]), [['ack', 'status']]);

const without = await connect('15550000002', false);
const other = await phone('15550000009', '77700000009', without);
await other('3A00LEFT', { extendedTextMessage: { text: 'not for this number' } });
await other('3A00LEFT2', { extendedTextMessage: { text: 'not for this number' } }, { offline: true });
assert.deepEqual(without.came, []);
assert.deepEqual((await answers(without)).map((a) => [a.tag, a.attrs.class, a.attrs.id]), [['ack', 'status', '3A00LEFT'], ['ack', 'status', '3A00LEFT2']]);
for (const n of [taking, without]) for (const a of await answers(n)) if (a.tag === 'ack') assert.equal(a.attrs.error, undefined, 'never an error back for a status');
console.log('PASS: statuses come in live and from the backlog, are always answered, and only where the number takes them');
process.exit(0);
