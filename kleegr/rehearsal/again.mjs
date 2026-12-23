// A number writes to somebody through the server's own API: words, a photo, a reply, an edit with a tag, a
// delete for everyone. Then the server restarts (or five minutes go by: the library forgets what it sent),
// and that person's WhatsApp Web asks for each of them again. Prints what it gets.
//   node again.mjs <folder with node_modules> <their number>      needs SEEN and KEPT, run from this folder
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { B, reader, wait } from '../test-phones.mjs';
const one = JSON.parse(readFileSync(process.env.KEPT, 'utf8'), B.BufferJSON.reviver).one;
const api = async (path, body, method = 'POST') => { const r = await fetch('http://localhost:8080' + path, { method, headers: { apikey: 'rehearsal', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), j = await r.json(); if (!r.ok) throw new Error(path + ' ' + JSON.stringify(j)); return j; };
const number = process.argv[3], web = await reader(number, number.replace('1555', '777'), 7, one);
const dot = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const words = (await api('/message/sendText/one', { number, text: 'Come at 3' })).key;
const photo = (await api('/message/sendMedia/one', { number, mediatype: 'image', mimetype: 'image/png', fileName: 'us.png', caption: 'us', media: dot })).key;
const reply = (await api('/message/sendText/one', { number, text: 'All of us', quoted: { key: words, message: { conversation: 'Come at 3' } } })).key;
const wrong = (await api('/message/sendText/one', { number, text: 'Wrong chat' })).key;
const edit = (await api('/chat/updateMessage/one', { number, key: words, text: 'Moshe at 4', tagged: { text: `@${number} at 4`, mentioned: [number + '@s.whatsapp.net'] } })).key;
const gone = (await api('/chat/deleteMessageForEveryone/one', wrong, 'DELETE')).key;
await wait(1500);
const first = {}; // as they came the first time, for this device alone
for (const n of await web.sent()) if (n.attrs.to?.startsWith(number) && !first[n.attrs.id]) first[n.attrs.id] = { mark: n.attrs.edit, message: await web.open(n) };

const seen = async () => (await (await fetch(process.env.SEEN + '/seen')).json()).find((n) => n.number === one.number);
const logins = (await seen()).logins;
execFileSync('docker', ['compose', 'restart', 'evolution-api'], { stdio: 'ignore' });
for (let i = 0; i < 90 && !((await seen())?.logins > logins); i++) await wait(1000);
await wait(3000);

const show = (r) => {
  if (!r) return 'nothing came';
  const m = r.message, x = m.extendedTextMessage, p = m.protocolMessage, e = p?.editedMessage?.extendedTextMessage, i = m.imageMessage;
  const said = i ? `photo "${i.caption}" key of ${i.mediaKey?.length || 0} bytes` : p?.type === 14 ? `edit of ${p.key.id === words.id ? 'the words' : '?'}: ${e?.text}${e?.contextInfo?.mentionedJid?.length ? ' with a tag' : ''}` : p ? `delete of ${p.key.id === wrong.id ? 'the wrong one' : '?'}` : x ? `"${x.text}"${x.contextInfo?.quotedMessage ? ' quoting "' + (x.contextInfo.quotedMessage.conversation || x.contextInfo.quotedMessage.extendedTextMessage?.text) + '"' : ''}` : m.conversation != null ? `"${m.conversation}"` : JSON.stringify(m);
  return said + (r.mark ?? r.attrs?.edit ? ` mark ${r.mark ?? r.attrs.edit}` : '');
};
for (const [name, key] of Object.entries({ words, photo, reply, edit, gone, wrong })) {
  const again = await web.askAgain(key.id), a = first[key.id]?.message.imageMessage, b = again?.message.imageMessage;
  console.log(`${name} | first: ${show(first[key.id])} | again: ${show(again)}${a ? (b && Buffer.compare(Buffer.from(a.mediaKey), Buffer.from(b.mediaKey || [])) === 0 ? ', the same photo' : ', NOT the same photo') : ''}`);
}
process.exit(0);
