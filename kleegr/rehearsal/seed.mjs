// Gives the rehearsal's server five linked numbers, as if five phones had scanned a code.
// The last one was removed on its phone long ago, so it is down before anything starts.
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import { writeFileSync } from 'fs';
import { pathToFileURL } from 'url';
const require = createRequire(process.env.MODULES + '/x.js');
const { initAuthCreds, BufferJSON, Curve } = await import(pathToFileURL(require.resolve('baileys')).href);
const api = (path, body) => fetch('http://localhost:8080' + path, { method: body ? 'POST' : 'GET', headers: { apikey: 'rehearsal', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j; });
const inside = (service, args, input) => execFileSync('docker', ['compose', 'exec', '-T', service, ...args], { input, encoding: 'utf8' });
const names = ['one', 'loc-two with space', 'three', 'four', 'gone long ago'];
let sql = 'SET search_path TO evolution_api;\n';
const kept = {}; // what the made-up phones in talk.mjs need to write to a number
for (const [i, name] of names.entries()) {
  const made = await api('/instance/create', { instanceName: name, integration: 'WHATSAPP-BAILEYS', qrcode: false });
  const id = made.instance.instanceId, number = `1555000000${i + 1}`;
  const creds = { ...initAuthCreds(), me: { id: `${number}:${i + 3}@s.whatsapp.net`, lid: `9${number}@lid`, name }, registered: true, platform: i === 1 ? 'smba' : 'android' };
  // The server writes its rows twice encoded, so this does too.
  const row = JSON.stringify(JSON.stringify(creds, BufferJSON.replacer)).replaceAll("'", "''");
  sql += `DELETE FROM "Session" WHERE "sessionId"='${id}'; INSERT INTO "Session"(id,"sessionId",creds) VALUES ('s${i}','${id}','${row}');\n`;
  sql += `UPDATE "Instance" SET "connectionStatus"='${i === 4 ? 'close' : 'open'}' WHERE id='${id}';\n`;
  // One-time keys (twice encoded as well), so that somebody can write to it; and only the first number takes statuses.
  const pre = [900, 901, 902, 903, 904, 905].map((id) => ({ id, pair: Curve.generateKeyPair() }));
  for (const { id: k, pair } of pre) inside('redis', ['redis-cli', '-n', '6', '-x', 'HSET', `evolution:instance:${id}`, `pre-key-${k}`], JSON.stringify(JSON.stringify(pair, BufferJSON.replacer)));
  kept[name] = { number, creds, pre };
  if (i === 0) await api(`/settings/set/${name}`, { rejectCall: false, groupsIgnore: false, alwaysOnline: false, readMessages: false, readStatus: true, syncFullHistory: false });
  // A few keys of chats, where the live server keeps them.
  for (let k = 0; k < 3; k++) inside('redis', ['redis-cli', '-n', '6', 'HSET', `evolution:instance:${id}`, `session-91234500${k}.0`, JSON.stringify({ made: Curve.generateKeyPair().public.toString('base64') })]);
}
inside('postgres', ['psql', '-U', 'evolution', '-d', 'evolution', '-v', 'ON_ERROR_STOP=1', '-q'], sql);
writeFileSync(process.env.KEPT, JSON.stringify(kept, BufferJSON.replacer));
console.log('five numbers, one of them down');
