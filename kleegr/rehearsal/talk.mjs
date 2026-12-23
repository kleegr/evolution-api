// Made-up people write to the rehearsal's numbers, before and after the switch: a contact says hello and
// posts a status, and the number's own phone sends something and answers with a message we missed.
//   node talk.mjs <folder with node_modules> OLD|NEW      needs SEEN and KEPT
//   node talk.mjs <folder with node_modules> EACH         a contact says hello to every connected number
import { readFileSync } from 'fs';
import { B, forOne, poster, wait, writer } from '../test-phones.mjs';
const { proto, BufferJSON } = B;
const when = process.argv[3], all = JSON.parse(readFileSync(process.env.KEPT, 'utf8'), BufferJSON.reviver);
const part = when === 'OLD' ? [0, 3] : [3, 6]; // each phone uses up one of the number's one-time keys
const to = (name) => ({ ...all[name], pre: all[name].pre.slice(...part) });
if (when === 'EACH') {
  for (const [i, name] of ['one', 'loc-two with space', 'three', 'four'].entries()) await (await writer('15550000009@s.whatsapp.net', { ...all[name], pre: all[name].pre.slice(0, 1) }))('EACH' + (i + 1), { conversation: 'hello' });
  process.exit(0);
}
const one = to('one'), three = to('three');
const status = { extendedTextMessage: { text: 'Good week', backgroundArgb: 4278881656 } };

const contact = await writer('15550000009@s.whatsapp.net', one);
await contact('HELLO' + when, { conversation: 'hello' });
const missed = { protocolMessage: { type: proto.Message.ProtocolMessage.Type.PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE, peerDataOperationRequestResponseMessage: { stanzaId: 'x', peerDataOperationResult: [{ placeholderMessageResendResponse: { webMessageInfoBytes: proto.WebMessageInfo.encode({ key: { remoteJid: '15550000007@s.whatsapp.net', id: 'AGAIN' + when, fromMe: false }, message: { conversation: 'you missed this one' }, messageTimestamp: 1766000000 }).finish() } }] } } };
const phone = await writer(`${one.number}@s.whatsapp.net`, one);
await phone('NOTE' + when, missed, { category: 'peer' });
await phone('PHONE' + when, { deviceSentMessage: { destinationJid: '15550000009@s.whatsapp.net', message: { conversation: 'from my phone' } }, messageContextInfo: { messageSecret: Buffer.alloc(32, 7) } }, { recipient: '15550000009@s.whatsapp.net' });
await (await poster('15550000009', '77700000009', one))('STATUS' + when, status);
await (await poster('15550000009', '77700000009', three))('LEFTOUT' + when, status);
await wait(1500);
const answered = [...(await forOne(one, 'STATUS' + when)), ...(await forOne(three, 'LEFTOUT' + when))];
console.log('answers to the statuses:', JSON.stringify(answered));
if (answered.length < 2 || answered.some((a) => a.attrs.error)) throw new Error('a status must be answered, without an error');
process.exit(0);
