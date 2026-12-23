// Kleegr: patch-baileys-own-phone.cjs, with real encryption and the made-up WhatsApp: the phone's own
// notes count (with and without "recipient") and nobody else's, what everybody may send still comes in,
// and the phone's messages keep their secret.
//   node kleegr/test-own-phone.mjs [folder with node_modules]
import assert from 'node:assert/strict';
import { B, connect, writer } from './test-phones.mjs';

const { proto, WAMessageStubType } = B;
const { Type } = proto.Message.ProtocolMessage;
const me = await connect('15550000001', false);
const changes = [], history = [], mappings = [];
me.sock.ev.on('messages.update', (all) => changes.push(...all));
me.sock.ev.on('messaging-history.set', (h) => history.push(h));
const store = me.sock.signalRepository.lidMapping.storeLIDPNMappings;
me.sock.signalRepository.lidMapping.storeLIDPNMappings = async (pairs) => { mappings.push(...pairs); return store.call(me.sock.signalRepository.lidMapping, pairs); };
const texts = () => me.came.map((m) => m.message?.conversation).filter(Boolean);
const key = () => me.creds.myAppStateKeyId;

const made = (id, text) => ({ protocolMessage: { type: Type.PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE, peerDataOperationRequestResponseMessage: { stanzaId: 'x', peerDataOperationResult: [{ placeholderMessageResendResponse: { webMessageInfoBytes: proto.WebMessageInfo.encode({ key: { remoteJid: '15550000007@s.whatsapp.net', id, fromMe: false }, message: { conversation: text }, messageTimestamp: 1 }).finish() } }] } } });
const share = (id) => ({ protocolMessage: { type: Type.APP_STATE_SYNC_KEY_SHARE, appStateSyncKeyShare: { keys: [{ keyId: { keyId: Buffer.from(id) }, keyData: { keyData: Buffer.alloc(32, 1), fingerprint: { rawId: 1, currentIndex: 0, deviceIndexes: [0] }, timestamp: 1 } }] } } });
const moved = (pn, lid) => ({ protocolMessage: { type: Type.LID_MIGRATION_MAPPING_SYNC, lidMigrationMappingSyncMessage: { encodedMappingPayload: proto.LIDMigrationMappingSyncPayload.encode({ pnToLidMappings: [{ pn, assignedLid: lid }], chatDbMigrationTimestamp: 1 }).finish() } } });
const b64 = (id) => Buffer.from(id).toString('base64');

// A stranger: none of it counts, and what anybody may send still does.
const stranger = await writer('15550000009@s.whatsapp.net', me);
await stranger('3A10', { conversation: 'hello' });
assert.deepEqual(texts(), ['hello']);
await stranger('3A11', made('FAKE', 'made up by a stranger'));
await stranger('3A12', share('stranger'));
await stranger('3A13', moved(15550000007, 66600000007));
await stranger('3A14', { protocolMessage: { type: Type.HISTORY_SYNC_NOTIFICATION, historySyncNotification: { syncType: proto.HistorySync.HistorySyncType.ON_DEMAND, directPath: '/x', mediaKey: Buffer.alloc(32) } } });
assert.ok(!texts().includes('made up by a stranger'), 'a made-up message came in');
assert.ok(key() !== b64('stranger'), "a stranger's key was taken");
assert.ok(!mappings.some((p) => p.lid.startsWith('66600000007')), "a stranger's number change was taken");
assert.ok(history.length === 0, "a stranger's history was taken");
await stranger('3A15', { protocolMessage: { type: Type.REVOKE, key: { remoteJid: '15550000001@s.whatsapp.net', id: '3A10', fromMe: true } } });
assert.ok(changes.some((c) => c.key.id === '3A10' && c.update.messageStubType === WAMessageStubType.REVOKE), 'a message taken back by its sender');
await stranger('3A16', { protocolMessage: { type: Type.MESSAGE_EDIT, key: { remoteJid: '15550000001@s.whatsapp.net', id: '3A10', fromMe: true }, editedMessage: { conversation: 'hello again' }, timestampMs: Date.now() } });
assert.ok(changes.some((c) => c.key.id === '3A10' && c.update.message?.editedMessage?.message?.conversation === 'hello again'), 'an edit by its sender');

// The number's own phone, to its own linked device: no "recipient" (as WhatsApp sends them), by number
// and by hidden id, and once with it.
const phone = await writer('15550000001@s.whatsapp.net', me);
const hidden = await writer('915550000001@lid', me);
await phone('3A20', made('REAL', 'the phone sends it again'), { category: 'peer' });
assert.ok(texts().includes('the phone sends it again'), "the own phone's answer still comes in");
await phone('3A21', share('own-one'), { category: 'peer' });
assert.equal(key(), b64('own-one'));
await hidden('3A22', share('own-two'), { category: 'peer' });
assert.equal(key(), b64('own-two'), 'also by its hidden id');
await phone('3A23', share('own-three'), { category: 'peer', recipient: '15550000001@s.whatsapp.net' });
assert.equal(key(), b64('own-three'));
await phone('3A24', moved(15550000007, 66600000007), { category: 'peer' });
assert.ok(mappings.some((p) => p.lid === '66600000007@lid' && p.pn === '15550000007@s.whatsapp.net'));

// What a person writes on that phone comes with its secret; everything else about it stays as it was.
const secret = Buffer.alloc(32, 7), to = { recipient: '15550000009@s.whatsapp.net' };
const last = () => me.came.at(-1);
const copy = (message, beside) => ({ deviceSentMessage: { destinationJid: to.recipient, message }, ...(beside && { messageContextInfo: beside }) });
await phone('3A30', copy({ conversation: 'from my phone' }, { messageSecret: secret, deviceListMetadataVersion: 2 }), to);
assert.deepEqual([last().key.id, last().key.fromMe, last().key.remoteJid, last().message.conversation], ['3A30', true, to.recipient, 'from my phone']);
assert.deepEqual(Buffer.from(last().message.messageContextInfo.messageSecret), secret);
assert.deepEqual(Object.keys(last().message.toJSON()).sort(), ['conversation', 'messageContextInfo']);
await phone('3A31', copy({ conversation: 'no secret' }), to);
assert.deepEqual(Object.keys(last().message.toJSON()), ['conversation'], 'nothing is made up where there is none');
await phone('3A32', copy({ conversation: 'both', messageContextInfo: { messageSecret: Buffer.alloc(32, 9) } }, { messageSecret: secret }), to);
assert.deepEqual(Buffer.from(last().message.messageContextInfo.messageSecret), Buffer.alloc(32, 9), "the message's own comes first");
await stranger('3A33', { conversation: 'theirs', messageContextInfo: { messageSecret: secret } });
assert.deepEqual(Buffer.from(last().message.messageContextInfo.messageSecret), secret, 'incoming ones as before');
console.log("PASS: only the own phone's notes count, with and without a recipient, and its messages keep their secret");
process.exit(0);
