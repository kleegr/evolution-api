// Kleegr: what the tests with the made-up WhatsApp (rehearsal/) share: a linked number on the patched
// Baileys, and a phone that sends it really encrypted things.
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(process.argv[2] || '.');
const require = createRequire(root + '/x.js');
process.env.MODULES = root; process.env.PORT = '18443'; process.env.PORT_SEEN = '18081';
export const B = await import(pathToFileURL(require.resolve('baileys')).href);
const WHATSAPP = process.env.SEEN || 'http://localhost:18081';
if (!process.env.SEEN) await import(new URL('./rehearsal/fake-whatsapp.mjs', import.meta.url).href);
const { default: makeWASocket, initAuthCreds, encodeWAMessage, isJidBroadcast, generateSignalPubKey, Curve } = B;
const { makeLibSignalRepository } = await import(pathToFileURL(path.join(path.dirname(require.resolve('baileys')), 'Signal/libsignal.js')).href);

const quiet = { level: 'silent', child: () => quiet, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };
export const wait = (ms) => new Promise((done) => setTimeout(done, ms));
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

export async function connect(number, takesStatuses) {
  const creds = { ...initAuthCreds(), registered: true, me: { id: `${number}:5@s.whatsapp.net`, lid: `9${number}:5@lid`, name: 'Test' }, account: { details: Buffer.from('x'), accountSignatureKey: Buffer.alloc(32), accountSignature: Buffer.alloc(64), deviceSignature: Buffer.alloc(64) } };
  const keys = memory(), pre = [900, 901, 902, 903].map((id) => ({ id, pair: Curve.generateKeyPair() })); // far from the ones Baileys makes itself; each phone uses one up
  await keys.set({ 'pre-key': Object.fromEntries(pre.map(({ id, pair }) => [id, pair])) });
  const sock = makeWASocket({ auth: { creds, keys }, logger: quiet, waWebSocketUrl: 'ws://localhost:18443', version: [2, 3000, 1030000000], fireInitQueries: false, shouldSyncHistoryMessage: () => false, shouldIgnoreJid: (jid) => !takesStatuses && isJidBroadcast(jid) });
  const came = [];
  sock.ev.on('messages.upsert', ({ messages, type }) => came.push(...messages.map((m) => ({ ...m, how: type }))));
  await new Promise((done, no) => { sock.ev.on('connection.update', ({ connection, lastDisconnect }) => (connection === 'open' ? done() : connection === 'close' && no(lastDisconnect?.error))); });
  return { number, creds, keys, pre, sock, came };
}

/** A phone (its number, its hidden id, which of its devices) that knows that number's linked device. */
async function sender(jid, to) {
  const creds = { ...initAuthCreds(), me: { id: jid } };
  const signal = makeLibSignalRepository({ creds, keys: memory() }, quiet);
  const device = to.creds.me.id, one = to.pre.shift();
  await signal.injectE2ESession({ jid: device, session: { registrationId: to.creds.registrationId, identityKey: generateSignalPubKey(to.creds.signedIdentityKey.public), signedPreKey: { keyId: to.creds.signedPreKey.keyId, publicKey: generateSignalPubKey(to.creds.signedPreKey.keyPair.public), signature: to.creds.signedPreKey.signature }, preKey: { keyId: one.id, publicKey: generateSignalPubKey(one.pair.public) } } });
  return { signal, seal: async (message) => { const own = await signal.encryptMessage({ jid: device, data: encodeWAMessage(message) }); return { tag: 'enc', attrs: { v: '2', type: own.type }, content: b64(own.ciphertext) }; } };
}
const b64 = (b) => ({ b64: Buffer.from(b).toString('base64') });
export const send = (to, node) => fetch(`${WHATSAPP}/send?number=${to.number}`, { method: 'POST', body: JSON.stringify(node) });
const now = () => String(Math.floor(Date.now() / 1000));

/** Somebody's phone, posting statuses to that number's linked device. */
export async function poster(pn, lid, to) {
  const { signal, seal } = await sender(`${pn}@s.whatsapp.net`, to);
  return async (id, message, { offline, break: broken } = {}) => {
    const { ciphertext, senderKeyDistributionMessage } = await signal.encryptGroupMessage({ group: 'status@broadcast', data: encodeWAMessage(message), meId: `${lid}@lid` });
    const own = await seal({ senderKeyDistributionMessage: { groupId: 'status@broadcast', axolotlSenderKeyDistributionMessage: senderKeyDistributionMessage } });
    const bytes = Buffer.from(ciphertext);
    if (broken) bytes[bytes.length - 1] ^= 1;
    await send(to, { tag: 'status', attrs: { from: 'status@broadcast', type: message.imageMessage ? 'media' : 'text', id, participant: `${lid}@lid`, participant_pn: `${pn}@s.whatsapp.net`, t: now(), notify: 'Moshe', ...(offline && { offline: '1' }) }, content: [own, { tag: 'enc', attrs: { v: '2', type: 'skmsg' }, content: b64(bytes) }] });
    await wait(700);
  };
}

/** A phone sending ordinary messages: a contact's, or the number's own (then `recipient` is the chat). */
export async function writer(jid, to) {
  const { seal } = await sender(jid, to);
  return async (id, message, attrs = {}) => {
    await send(to, { tag: 'message', attrs: { from: jid, type: 'text', id, t: now(), ...attrs }, content: [await seal(message)] });
    await wait(900);
  };
}
export const answers = async (n) => (await fetch(`${WHATSAPP}/got?number=${n.number}`)).json();
export const forOne = async (n, id) => (await answers(n)).filter((a) => a.attrs.id === id);
