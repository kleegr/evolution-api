// Kleegr: a contact's status, really encrypted, goes from the made-up WhatsApp (rehearsal/) through
// the patched Baileys to messages.upsert, live and from the backlog; a number that doesn't take
// statuses only answers; and WhatsApp never gets an error back for one (it would cut the line).
//   node kleegr/test-statuses-come-in.mjs [folder with node_modules]
import assert from 'node:assert/strict';
import { answers, connect, forOne, poster, send, wait } from './test-phones.mjs';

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
await send(taking, { tag: 'status', attrs: { from: 'status@broadcast', type: 'text', id: '3A00EMPTY', participant: '77700000009@lid', t: '1' }, content: [] });
await wait(400);
assert.deepEqual((await forOne(taking, '3A00EMPTY')).map((a) => [a.tag, a.attrs.class]), [['ack', 'status']]);

const without = await connect('15550000002', false);
const other = await poster('15550000009', '77700000009', without);
await other('3A00LEFT', { extendedTextMessage: { text: 'not for this number' } });
await other('3A00LEFT2', { extendedTextMessage: { text: 'not for this number' } }, { offline: true });
assert.deepEqual(without.came, []);
assert.deepEqual((await answers(without)).map((a) => [a.tag, a.attrs.class, a.attrs.id]), [['ack', 'status', '3A00LEFT'], ['ack', 'status', '3A00LEFT2']]);
for (const n of [taking, without]) for (const a of await answers(n)) if (a.tag === 'ack') assert.equal(a.attrs.error, undefined, 'never an error back for a status');
console.log('PASS: statuses come in live and from the backlog, are always answered, and only where the number takes them');
process.exit(0);
