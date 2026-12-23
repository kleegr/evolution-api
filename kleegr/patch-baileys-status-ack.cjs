// Kleegr: WhatsApp sends contacts' statuses as a <status> stanza of its own instead of a
// <message> from status@broadcast. Baileys rc.9 doesn't know it: unanswered, WhatsApp cuts the
// line every 50 minutes. We used to answer it and throw it away (kleegr/Whatsapp b230c37); now it
// goes through handleMessage like any message, as Baileys does itself since its #2958, so a number
// that takes statuses (readStatus on) gets them. A number that doesn't only answers, as before.
// A status is never refused with an error code: WhatsApp would keep it and cut the line again.
const fs = require('node:fs');
const path = require('node:path');
const root = process.argv[2] || '/evolution/node_modules/baileys';
if (JSON.parse(fs.readFileSync(path.join(root,'package.json'))).version !== '7.0.0-rc.9') throw Error('Unsupported Baileys version');
const file = path.join(root,'lib/Socket/messages-recv.js');
let source = fs.readFileSync(file,'utf8');
if(source.includes('CB:status')) throw Error('Status handler already exists; review instead of double patching');
function replaceOnce(from,to) {
 if(source.split(from).length !== 2) throw Error('Unexpected patch anchor: '+from);
 source = source.replace(from,to);
}
replaceOnce('    const makeOfflineNodeProcessor = () => {',
`    const handleStatus = async (node) => {
        // First the answer, exactly the one of kleegr/Whatsapp b230c37: until WhatsApp has it, it holds back
        // everything behind this status for the number. What we do with the status can't change that any more.
        try {
            await sendMessageAck(node, 'status');
        } catch (error) {
            onUnexpectedError(error, 'acking status stanza');
        }
        // Groups and channels post statuses in the same stanza: they would land in the group's chat as a message.
        // With session_scope="status" it is locked with keys of its own; rc.9 would mix them with the chat's keys.
        if (node.attrs.from !== 'status@broadcast' || getBinaryNodeChild(node, 'meta')?.attrs.session_scope === 'status') return;
        try {
            await handleMessage(node);
        } catch (error) {
            onUnexpectedError(error, 'handling status stanza');
        }
    };
    const makeOfflineNodeProcessor = () => {`);
replaceOnce(`    const sendMessageAck = async ({ tag, attrs, content }, errorCode) => {
`,
`    const sendMessageAck = async ({ tag, attrs, content }, errorCode) => {
        if (tag === 'status') { // answered once, by handleStatus, and never with an error
            if (errorCode !== 'status') return;
            errorCode = undefined;
        }
`);
// Its answer is the ack; WhatsApp's own apps send a receipt of another class ("status") here, rc.9 can't.
replaceOnce(`                        await sendReceipt(msg.key.remoteJid, participant, [msg.key.id], type);
                        // send ack for history message`,
`                        if (node.tag !== 'status') await sendReceipt(msg.key.remoteJid, participant, [msg.key.id], type);
                        // send ack for history message`);
// A status that can't be opened is asked for again. For most contacts that is the first one, because until
// now their keys were thrown away with their statuses. Marked as Baileys does since 7.2.0.
replaceOnce(`            if (node.attrs.recipient) {
                receipt.attrs.recipient = node.attrs.recipient;`,
`            if (node.tag === 'status') receipt.attrs.class = 'status';
            if (node.attrs.recipient) {
                receipt.attrs.recipient = node.attrs.recipient;`);
replaceOnce("['notification', handleNotification]", "['notification', handleNotification],\n            ['status', handleStatus]");
replaceOnce("    ws.on('CB:ack,class:message', (node) => {",
`    ws.on('CB:status', async (node) => {
        await processNode('status', node, 'handling status stanza', handleStatus)
            .catch(error => onUnexpectedError(error, 'handling status stanza'));
    });
    ws.on('CB:ack,class:message', (node) => {`);
fs.writeFileSync(file,source);
console.log('Patched: statuses come in, live and offline, and are always answered');
