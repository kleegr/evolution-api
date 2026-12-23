// Kleegr: a contact's status, really encrypted, goes from the made-up WhatsApp (rehearsal/) through
// the patched Baileys to messages.upsert, live and from the backlog; a number that doesn't take
// statuses only answers; and WhatsApp never gets an error back for one (it would cut the line).
//   node kleegr/test-statuses-come-in.mjs [folder with node_modules]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { B, answers, connect, forOne, poster, send, wait, writer } from './test-phones.mjs';

const taking = await connect('15550000001', true);
const post = await poster('15550000009', '77700000009', taking);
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
  assert.deepEqual([a[0].tag, a[0].attrs.class, a[0].attrs.error], ['ack', 'status', undefined], 'the answer WhatsApp has always got from us, and nobody is told that we looked');
}
// One that can't be opened: asked for again, answered without an error, and the next one comes in.
await post('3A00BROKEN', { extendedTextMessage: { text: 'x' } }, { break: true });
await wait(600);
const broken = await forOne(taking, '3A00BROKEN');
assert.ok(broken.some((a) => a.tag === 'receipt' && a.attrs.type === 'retry' && a.attrs.class === 'status'), JSON.stringify(broken));
assert.equal(broken.filter((a) => a.tag === 'ack' && a.attrs.class === 'status').length, 1, JSON.stringify(broken));
await post('3A00AFTER', { extendedTextMessage: { text: 'Next' } });
assert.equal(taking.came.at(-1).message?.extendedTextMessage?.text, 'Next');
// Nothing in it at all.
await send(taking, { tag: 'status', attrs: { from: 'status@broadcast', type: 'text', id: '3A00EMPTY', participant: '77700000009@lid', t: '1' }, content: [] });
await wait(400);
assert.deepEqual((await forOne(taking, '3A00EMPTY')).map((a) => [a.tag, a.attrs.class]), [['ack', 'status']]);

// A group's status comes in the same kind of stanza. It is no message in that group, for no number.
const { makeLibSignalRepository } = await import(new URL('Signal/libsignal.js', pathToFileURL(createRequire(path.resolve(process.argv[2] || '.') + '/x.js').resolve('baileys'))).href);
const groupStatus = async (n) => {
  const kept = {}, keys = { get: async (t, ids) => Object.fromEntries(ids.map((i) => [i, kept[t + i]]).filter(([, v]) => v != null)), set: async (all) => { for (const t in all) for (const i in all[t]) kept[t + i] = all[t][i]; }, isInTransaction: () => false, transaction: (work) => work() };
  const quiet = { level: 'silent', child: () => quiet, trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} };
  const group = '120363000000000001@g.us', from = '15550000008@s.whatsapp.net', phone = await writer(from, n);
  const sealed = await makeLibSignalRepository({ creds: { ...B.initAuthCreds(), me: { id: from } }, keys }, quiet).encryptGroupMessage({ group, data: B.encodeWAMessage({ extendedTextMessage: { text: 'of the group' } }), meId: from });
  await phone('3A00KEY', { conversation: 'the key', senderKeyDistributionMessage: { groupId: group, axolotlSenderKeyDistributionMessage: sealed.senderKeyDistributionMessage } });
  const post = (tag, id) => send(n, { tag, attrs: { from: group, type: 'text', id, participant: from, t: '1766000000' }, content: [{ tag: 'enc', attrs: { v: '2', type: 'skmsg' }, content: { b64: Buffer.from(sealed.ciphertext).toString('base64') } }] });
  await post('status', '3A00GROUP');
  await wait(500);
  assert.ok(!n.came.some((m) => m.key.id === '3A00GROUP'), 'a status of a group came in as a message');
  assert.deepEqual((await forOne(n, '3A00GROUP')).map((a) => [a.tag, a.attrs.class, a.attrs.error]), [['ack', 'status', undefined]]);
  await post('message', '3A00REAL');
  await wait(500);
  assert.equal(n.came.at(-1).message?.extendedTextMessage?.text, 'of the group', 'the same thing as a message does come in, so the check above means something');
  n.came.length = 0;
};
await groupStatus(taking);

const without = await connect('15550000002', false);
const other = await poster('15550000009', '77700000009', without);
await other('3A00LEFT', { extendedTextMessage: { text: 'not for this number' } });
await other('3A00LEFT2', { extendedTextMessage: { text: 'not for this number' } }, { offline: true });
assert.deepEqual(without.came, []);
assert.deepEqual((await answers(without)).map((a) => [a.tag, a.attrs.class, a.attrs.id]), [['ack', 'status', '3A00LEFT'], ['ack', 'status', '3A00LEFT2']]);
await groupStatus(without);
for (const n of [taking, without]) for (const a of await answers(n)) if (a.tag === 'ack') assert.equal(a.attrs.error, undefined, 'never an error back for a status');
console.log("PASS: statuses come in live and from the backlog, are always answered, only where the number takes them, and a group's never shows up as a message");
process.exit(0);
