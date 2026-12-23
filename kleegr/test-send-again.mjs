// Kleegr: patch-baileys-send-again.cjs, with real encryption and the made-up WhatsApp: a device that asks
// again for an edit or a delete gets it with the mark it had the first time, in a chat and in a group;
// one we don't have isn't sent at all.
//   node kleegr/test-send-again.mjs [folder with node_modules]
import assert from 'node:assert/strict';
import { B, connect, reader } from './test-phones.mjs';
const { Type } = B.proto.Message.ProtocolMessage;
const store = {};
const me = await connect('15550000001', false, { enableRecentMessageCache: false, getMessage: async ({ id }) => store[id] });
const web = await reader('15550000009', '77700000009', 7, me);
const CHAT = '15550000009@s.whatsapp.net', GROUP = '120363000000000001@g.us';
const say = async (jid, content) => { const m = await me.sock.sendMessage(jid, content); store[m.key.id] = m.message; return m.key; };

for (const [chat, as] of [[CHAT, 'pn'], [CHAT, 'lid'], [GROUP, 'lid']]) {
  const first = await say(chat, { text: 'Come at 3' }), edit = await say(chat, { text: 'Come at 4', edit: first }), gone = await say(chat, { delete: first });
  const went = (await web.sent()).filter((n) => [edit.id, gone.id].includes(n.attrs.id)).map((n) => n.attrs.edit);
  assert.deepEqual(went, ['1', '7'], 'what they had the first time');

  const words = await web.askAgain(first.id, chat, as);
  assert.equal(words.message.extendedTextMessage.text, 'Come at 3');
  assert.equal(words.attrs.edit, undefined);
  const changed = await web.askAgain(edit.id, chat, as);
  assert.equal(changed.message.protocolMessage.editedMessage.extendedTextMessage.text, 'Come at 4');
  assert.deepEqual([changed.message.protocolMessage.type, changed.message.protocolMessage.key.id, changed.attrs.edit], [Type.MESSAGE_EDIT, first.id, '1']);
  const deleted = await web.askAgain(gone.id, chat, as);
  assert.deepEqual([deleted.message.protocolMessage.type, deleted.message.protocolMessage.key.id, deleted.attrs.edit], [Type.REVOKE, first.id, '7']);
}
assert.equal(await web.askAgain('NEVERSENT'), null);
console.log('PASS: an edit and a delete are sent again as what they are, and what we do not have is not sent');
process.exit(0);
