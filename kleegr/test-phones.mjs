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

export async function connect(number, takesStatuses, more = {}) {
  const creds = { ...initAuthCreds(), registered: true, me: { id: `${number}:5@s.whatsapp.net`, lid: `9${number}:5@lid`, name: 'Test' }, account: { details: Buffer.from('x'), accountSignatureKey: Buffer.alloc(32), accountSignature: Buffer.alloc(64), deviceSignature: Buffer.alloc(64) } };
  const keys = memory(), pre = [900, 901, 902, 903].map((id) => ({ id, pair: Curve.generateKeyPair() })); // far from the ones Baileys makes itself; each phone uses one up
  await keys.set({ 'pre-key': Object.fromEntries(pre.map(({ id, pair }) => [id, pair])) });
  const sock = makeWASocket({ auth: { creds, keys }, logger: quiet, waWebSocketUrl: 'ws://localhost:18443', version: [2, 3000, 1030000000], fireInitQueries: false, shouldSyncHistoryMessage: () => false, shouldIgnoreJid: (jid) => !takesStatuses && isJidBroadcast(jid), ...more });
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

/** Somebody's WhatsApp (one of their devices) that a number can write to: it gets what was sent to it, and asks again. */
export async function reader(pn, lid, device, to) {
  const creds = { ...initAuthCreds(), me: { id: `${pn}:${device}@s.whatsapp.net`, lid: `${lid}:${device}@lid` } };
  const keys = memory(), pre = Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, pair: Curve.generateKeyPair() }));
  await keys.set({ 'pre-key': Object.fromEntries(pre.map(({ id, pair }) => [id, pair])) });
  const signal = makeLibSignalRepository({ creds, keys }, quiet), text = (b) => Buffer.from(b).toString('base64');
  const { signedIdentityKey: identity, signedPreKey: signed, registrationId } = creds;
  await fetch(`${WHATSAPP}/phone?number=${pn}`, { method: 'POST', body: JSON.stringify({ lid: `${lid}@lid`, device, registrationId, identity: text(identity.public), signed: { id: signed.keyId, key: text(signed.keyPair.public), signature: text(signed.signature) }, pre: pre.map(({ id, pair }) => ({ id, key: text(pair.public) })) }) });
  const from = to.creds.me.id, mine = [creds.me.id, creds.me.lid];
  const sent = async () => (await fetch(`${WHATSAPP}/sent?number=${to.number}`)).json();
  /** Opens one that came for this device alone, as every first one in a chat and everything sent again does. */
  const open = async (node) => {
    const enc = node.content.find((c) => c.tag === 'enc' && c.attrs.type !== 'skmsg') || node.content.find((c) => c.tag === 'participants')?.content.find((c) => mine.includes(c.attrs.jid))?.content.find((c) => c.tag === 'enc');
    return B.proto.Message.decode(B.unpadRandomMax16(await signal.decryptMessage({ jid: from, type: enc.attrs.type, ciphertext: Buffer.from(enc.content.b64, 'base64') })));
  };
  let asked = 0;
  return {
    sent, open,
    /** "I can't read this one": what came for it, opened, with the marks on the outside. Null when nothing came. */
    askAgain: async (id, chat = `${pn}@s.whatsapp.net`, wasIn = 'pn') => {
      const before = (await sent()).length, me = wasIn === 'lid' ? creds.me.lid : creds.me.id, group = chat.endsWith('@g.us');
      await send(to, { tag: 'receipt', attrs: { from: group ? chat : me, ...(group && { participant: me }), type: 'retry', id, t: now() }, content: [{ tag: 'retry', attrs: { count: '1', id, t: now(), v: '1' } }, { tag: 'registration', attrs: {}, content: b64(Buffer.from([0, 0, 0, ++asked])) }] });
      await wait(1500);
      const again = (await sent()).slice(before).find((n) => n.attrs.id === id);
      return again ? { attrs: again.attrs, message: await open(again) } : null;
    },
  };
}
export const answers = async (n) => (await fetch(`${WHATSAPP}/got?number=${n.number}`)).json();
export const forOne = async (n, id) => (await answers(n)).filter((a) => a.attrs.id === id);
