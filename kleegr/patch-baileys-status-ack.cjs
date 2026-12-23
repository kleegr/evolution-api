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
        try {
            await handleMessage(node);
        } catch (error) {
            onUnexpectedError(error, 'handling status stanza');
            await sendMessageAck(node).catch(error => onUnexpectedError(error, 'acking status stanza'));
        }
    };
    const makeOfflineNodeProcessor = () => {`);
replaceOnce(`        if (!!errorCode) {
            stanza.attrs.error = errorCode.toString();`,
`        if (!!errorCode && tag !== 'status') {
            stanza.attrs.error = errorCode.toString();`);
replaceOnce(`            logger.error({ error, node: binaryNodeToString(node) }, 'error in handling message');`,
`            logger.error({ error, node: binaryNodeToString(node) }, 'error in handling message');
            if (node.tag === 'status') await sendMessageAck(node);`);
replaceOnce("['notification', handleNotification]", "['notification', handleNotification],\n            ['status', handleStatus]");
replaceOnce("    ws.on('CB:ack,class:message', (node) => {",
`    ws.on('CB:status', async (node) => {
        await processNode('status', node, 'handling status stanza', handleStatus)
            .catch(error => onUnexpectedError(error, 'handling status stanza'));
    });
    ws.on('CB:ack,class:message', (node) => {`);
fs.writeFileSync(file,source);
console.log('Patched: statuses come in, live and offline, and are always answered');
