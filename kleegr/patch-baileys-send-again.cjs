// Kleegr: a device that couldn't read an edit or a delete for everyone asks for it again. rc.9 sends it
// again without the mark ("edit") that says what it is and that it had the first time, so the device can't
// tell which message it changes. Other libraries send the mark again too. The numbers are the ones that
// sendMessage in messages-send.js gives.
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2] || '/evolution/node_modules/baileys';
if (JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version !== '7.0.0-rc.9') throw Error('Unsupported Baileys version');
const file = path.join(root, 'lib/Socket/messages-recv.js');
let source = fs.readFileSync(file, 'utf8');
if (source.includes('editMark')) throw Error('Patched already; review instead of double patching');
function replaceOnce(from, to) {
  if (source.split(from).length !== 2) throw Error('Unexpected patch anchor: ' + from);
  source = source.replace(from, () => to);
}
replaceOnce(`    const sendMessagesAgain = async (key, ids, retryNode) => {`,
`    const editMark = (message) => {
        const { Type } = proto.Message.ProtocolMessage;
        if (message.pinInChatMessage) return '2';
        const change = message.protocolMessage || message.editedMessage?.message?.protocolMessage;
        if (!change?.key) return undefined;
        if (change.type === Type.MESSAGE_EDIT) return '1';
        if (change.type === Type.REVOKE) return isJidGroup(change.key.remoteJid) && !change.key.fromMe ? '8' : '7';
        return undefined;
    };
    const sendMessagesAgain = async (key, ids, retryNode) => {`);
replaceOnce(`                const msgRelayOpts = { messageId: ids[i] };`,
`                const msgRelayOpts = { messageId: ids[i] };
                const mark = editMark(msg);
                if (mark) {
                    msgRelayOpts.additionalAttributes = { edit: mark };
                }`);
fs.writeFileSync(file, source);
console.log('Patched: an edit and a delete are sent again as what they are');
