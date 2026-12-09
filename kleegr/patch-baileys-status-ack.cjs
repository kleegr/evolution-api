// Kleegr: copied from kleegr/Whatsapp b230c37 (scripts/patch-baileys-status-ack.cjs).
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
            await sendMessageAck(node);
        } catch (error) {
            onUnexpectedError(error, 'acking status stanza');
        }
    };
    const makeOfflineNodeProcessor = () => {`);
replaceOnce("['notification', handleNotification]", "['notification', handleNotification],\n            ['status', handleStatus]");
replaceOnce("    ws.on('CB:ack,class:message', (node) => {",
`    ws.on('CB:status', async (node) => {
        await processNode('status', node, 'acking status stanza', handleStatus)
            .catch(error => onUnexpectedError(error, 'acking status stanza'));
    });
    ws.on('CB:ack,class:message', (node) => {`);
fs.writeFileSync(file,source);
console.log('Patched live and offline status acknowledgements');
