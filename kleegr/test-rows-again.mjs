// Kleegr: kleegrSendAgain.ts, what a device gets that asks for a message again: the row put back together,
// an edit and a delete exactly as they went out, and nothing for one that was deleted.
//   node kleegr/test-rows-again.mjs [folder with node_modules] [folder with typescript in its node_modules]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const root = path.resolve(process.argv[2] || '.');
const lib = pathToFileURL(createRequire(root + '/x.js').resolve('baileys')).href, { proto } = await import(lib);
const ts = createRequire(path.resolve(process.argv[3] || root) + '/x.js')('typescript');
const code = ts.transpileModule(readFileSync(new URL('../src/api/integrations/channel/whatsapp/kleegrSendAgain.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
const { fromRow, keep, kept, sendAgain } = await import('data:text/javascript,' + encodeURIComponent(code.replace("'baileys'", `'${lib}'`)));
const { Type } = proto.Message.ProtocolMessage;
const wire = (m) => proto.Message.decode(proto.Message.encode(m).finish()); // as the other side opens it
const written = (x) => JSON.parse(JSON.stringify(x)); // as a row keeps it

// A photo's keys, in each way they can be written down.
const secret = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
const photo = { imageMessage: { url: 'https://x/y', mimetype: 'image/jpeg', caption: 'us', fileLength: { low: 70000, high: 0, unsigned: true }, mediaKey: secret, fileSha256: secret, jpegThumbnail: secret } };
for (const as of [(b) => b, (b) => Buffer.from(b), (b) => Buffer.from(b).toString('base64')]) {
  const row = written({ message: { imageMessage: { ...photo.imageMessage, mediaKey: as(secret), fileSha256: as(secret), jpegThumbnail: as(secret) } } });
  const got = wire(fromRow(row)).imageMessage;
  assert.deepEqual([Buffer.from(got.mediaKey), Buffer.from(got.jpegThumbnail), Number(got.fileLength), got.caption], [Buffer.from(secret), Buffer.from(secret), 70000, 'us']);
}

// Words: with the quote and the tag that stand beside them in the row, and without.
const beside = { mentionedJid: ['15550000002@s.whatsapp.net'], stanzaId: 'Q', participant: '15550000003@s.whatsapp.net', quotedMessage: { conversation: 'when?' }, ephemeralSettingTimestamp: { low: 1766000000, high: 0, unsigned: false } };
const words = wire(fromRow(written({ message: { conversation: '@15550000002 at 3' }, contextInfo: beside })));
assert.deepEqual([words.conversation || '', words.extendedTextMessage.text, words.extendedTextMessage.contextInfo.quotedMessage.conversation, words.extendedTextMessage.contextInfo.mentionedJid], ['', '@15550000002 at 3', 'when?', ['15550000002@s.whatsapp.net']]);
for (const contextInfo of [null, undefined, {}]) assert.equal(wire(fromRow({ message: { conversation: 'hi' }, contextInfo })).conversation, 'hi');
// One text, never two; and something unreadable beside the words doesn't cost the words.
const two = wire(fromRow({ message: { conversation: 'new', extendedTextMessage: { text: 'old', backgroundArgb: 5 } } }));
assert.deepEqual([two.conversation || '', two.extendedTextMessage.text, two.extendedTextMessage.backgroundArgb], ['', 'new', 5]);
assert.equal(wire(fromRow({ message: { conversation: 'hi' }, contextInfo: { quotedMessage: 'broken' } })).conversation, 'hi');
// A poll keeps its secret, and the server's own notes in a row aren't sent.
const poll = wire(fromRow(written({ message: { pollCreationMessageV3: { name: 'When?', options: [{ optionName: '3' }] }, messageContextInfo: { messageSecret: secret }, mediaUrl: 'x', base64: 'y' } })));
assert.deepEqual([poll.pollCreationMessageV3.options[0].optionName, Buffer.from(poll.messageContextInfo.messageSecret)], ['3', Buffer.from(secret)]);
// Deleted for everyone: not sent again.
assert.equal(fromRow({ key: { id: 'a', deleted: true }, message: { conversation: 'gone' } }), undefined);
assert.equal(fromRow(undefined), undefined);

// Kept apart: only an edit and a delete, and they come back exactly as they were.
const key = { remoteJid: '1@s.whatsapp.net', fromMe: true, id: 'A' };
const edit = { protocolMessage: { key, type: Type.MESSAGE_EDIT, timestampMs: 1766000000000, editedMessage: { extendedTextMessage: { text: 'at 4', contextInfo: { mentionedJid: ['1@lid'] } } } }, messageContextInfo: { messageSecret: secret } };
for (const m of [edit, { protocolMessage: { key, type: Type.REVOKE } }]) {
  const back = kept(written(keep(m)));
  assert.deepEqual(Buffer.from(proto.Message.encode(back).finish()), Buffer.from(proto.Message.encode(m).finish()));
}
for (const m of [undefined, null, {}, { conversation: 'hi' }, photo, { protocolMessage: { type: Type.EPHEMERAL_SETTING, key } }]) assert.equal(keep(m), null);
for (const nothing of [null, undefined, '', 5]) assert.equal(kept(nothing), undefined);

// Who asks, and for what. Rows and sealed ones by id; one hidden id we know the number of, one we don't.
const A = '15550000009@s.whatsapp.net', B = '15550000008@s.whatsapp.net', GROUP = '1203@g.us';
const ours = (id, remoteJid, more) => ({ key: { id, remoteJid, fromMe: true, ...more }, message: { conversation: id } });
const rows = { WORDS: ours('WORDS', A), HIDDEN: ours('HIDDEN', '777@lid', { remoteJidAlt: A }), GROUP: ours('GROUP', GROUP), STATUS: ours('STATUS', 'status@broadcast'), THEIRS: { key: { id: 'THEIRS', remoteJid: A, fromMe: false }, message: { conversation: 'not ours' } }, THEIRSG: { key: { id: 'THEIRSG', remoteJid: GROUP, participant: A, fromMe: false }, message: { conversation: 'not ours' } }, MARKED: ours('MARKED', A, { deleted: true }) };
const change = (type, id, remoteJid) => keep({ protocolMessage: { key: { id, remoteJid, fromMe: true }, type, ...(type === Type.MESSAGE_EDIT && { editedMessage: { conversation: 'new' } }) } });
const sealedOnes = { EDIT: change(Type.MESSAGE_EDIT, 'WORDS', A), EDITGONE: change(Type.MESSAGE_EDIT, 'NOROW', A), EDITMARKED: change(Type.MESSAGE_EDIT, 'MARKED', A), GONE: change(Type.REVOKE, 'NOROW', A), GONEG: change(Type.REVOKE, 'NOROW', GROUP) };
const known = { row: async (id) => rows[id], sealed: async (id) => sealedOnes[id], numberOf: async (lid) => (lid.startsWith('777') ? '15550000009:0@s.whatsapp.net' : lid.startsWith('888') ? B : null) };
const answered = async (id, remoteJid) => !!(await sendAgain({ id, remoteJid }, known));
for (const id of ['WORDS', 'HIDDEN', 'EDIT', 'GONE']) {
  for (const who of [A, '777@lid', '999@lid']) assert.equal(await answered(id, who), true, `${id} for ${who}`); // 999: we can't tell, so as before
  for (const who of [B, '888@lid', GROUP, 'status@broadcast', undefined]) assert.equal(await answered(id, who), false, `${id} not for ${who}`);
}
for (const id of ['GROUP', 'GONEG']) for (const [who, yes] of [[GROUP, true], ['1204@g.us', false], [A, false]]) assert.equal(await answered(id, who), yes, `${id} ${who}`);
assert.equal(await answered('STATUS', 'status@broadcast'), true);
for (const [id, who] of [['THEIRS', A], ['THEIRSG', GROUP], ['MARKED', A], ['EDITGONE', A], ['EDITMARKED', A], ['NEVER', A]]) assert.equal(await answered(id, who), false, id);
console.log('PASS: a message that is asked for again goes out as it was, to the chat it was for, and nothing else does');
