// Kleegr: two things about messages from a number's own phone, on Baileys rc.9.
// 1. Four kinds of notes (old messages, keys, moved numbers, "here is that message again") count only
//    when the number's own phone sends them, as in Baileys since rc12. There the check goes by
//    key.fromMe, which rc.9 doesn't set for a note the phone sends to its own linked device (put right
//    in 7.0.0), so the real ones would be thrown away too. So this looks at who sent it, and leaves
//    key.fromMe as it was.
// 2. What a person sends from the phone reaches us as a copy with the message's secret beside it,
//    and rc.9 kept only the copy. Without the secret an edit made on that phone can't be read.
//    Kept now, as Baileys does itself since 7.x (unwrapDeviceSentMessage).
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2] || '/evolution/node_modules/baileys';
if (JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version !== '7.0.0-rc.9') throw Error('Unsupported Baileys version');

function patch(name, mark, from, to) {
  const file = path.join(root, name);
  const source = fs.readFileSync(file, 'utf8');
  if (source.includes(mark)) throw Error(name + ' is patched already; review instead of double patching');
  if (source.split(from).length !== 2) throw Error('Unexpected patch anchor: ' + from);
  fs.writeFileSync(file, source.replace(from, () => to));
}

patch('lib/Utils/process-message.js', 'ownPhoneOnly', `    if (protocolMsg) {
        switch (protocolMsg.type) {`,
`    if (protocolMsg) {
        const { Type } = proto.Message.ProtocolMessage;
        const ownPhoneOnly = [Type.HISTORY_SYNC_NOTIFICATION, Type.APP_STATE_SYNC_KEY_SHARE, Type.LID_MIGRATION_MAPPING_SYNC, Type.PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE];
        const sentBy = message.key.participant || message.key.remoteJid;
        const isOwn = message.key.fromMe || areJidsSameUser(sentBy, creds.me.id) || (!!creds.me.lid && areJidsSameUser(sentBy, creds.me.lid));
        if (ownPhoneOnly.includes(protocolMsg.type) && !isOwn) {
            logger?.warn({ msgId: message.key.id, type: protocolMsg.type, from: sentBy }, 'left out: only our own phone may send this');
            return;
        }
        switch (protocolMsg.type) {`);

patch('lib/Utils/decode-wa-message.js', 'besideIt', `                        msg = msg.deviceSentMessage?.message || msg;`,
`                        const besideIt = msg.deviceSentMessage?.message && msg.messageContextInfo;
                        msg = msg.deviceSentMessage?.message || msg;
                        if (besideIt?.messageSecret?.length && !msg.messageContextInfo?.messageSecret?.length) {
                            msg.messageContextInfo = proto.MessageContextInfo.fromObject({ ...msg.messageContextInfo, messageSecret: besideIt.messageSecret });
                        }`);
console.log("Patched: only the own phone's notes count, and its messages keep their secret");
