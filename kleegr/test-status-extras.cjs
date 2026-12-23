// Kleegr: a text status keeps its colour, the heart under a status goes to its poster only, and a new
// photo or privacy setting doesn't connect the number again. Run from repo root: node kleegr/test-status-extras.cjs
const fs = require('fs'), vm = require('vm'), assert = require('assert/strict');
const ts = require((process.argv[2] || process.cwd()) + '/node_modules/typescript');
const src = fs.readFileSync('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts', 'utf8');
const cut = (from, to) => { const a = src.indexOf(from), b = src.indexOf(to, a); assert.ok(a > 0 && b > a, from + ' not found'); return src.slice(a, b); };
const cls = 'class T { [k: string]: any;\n' + cut('  private async sendMessage(', '  private async sendMessageWithTyping') + cut('  public async updatePrivacySettings', '  public async fetchBusinessProfile') + cut('  public async updateProfilePicture', '  public async blockUser') + cut('  private prepareMessage(', '  private async syncChatwootLostMessages') + '}\n;T';
class Refused extends Error {}
const T = vm.runInNewContext(ts.transpileModule(cls, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, {
  getContentType: (m) => Object.keys(m).find((k) => k === 'conversation' || k.includes('Message')), status: {}, Long: { isLong: () => false }, getDevice: () => 'ios',
  isArray: Array.isArray, isURL: () => false, isBase64: () => true, isJidGroup: () => false, isPnUser: () => true, Buffer, BadRequestException: Refused, InternalServerErrorException: Error, Object, Array, Promise,
});
const make = () => { const t = new T(), did = []; t.instanceId = 'i'; t.instance = { wuid: 'me' }; t.deserializeMessageBuffers = (x) => x; t.reloadConnection = () => did.push('connected again'); t.client = new Proxy({}, { get: (_, name) => async (...a) => { did.push([name, ...a]); return { key: { id: 'sent' } }; } }); return { t, did }; };
const plain = (x) => JSON.parse(JSON.stringify(x));
(async () => {
  const text = () => ({ extendedTextMessage: { text: 'Good week', backgroundArgb: 4278881656, font: 2 } });
  const { t } = make();
  const s = t.prepareMessage({ key: { id: 'a', remoteJid: 'status@broadcast', fromMe: false }, message: text() });
  assert.deepEqual(plain([s.messageType, s.message]), ['conversation', { ...text(), conversation: 'Good week' }]);
  const m = t.prepareMessage({ key: { id: 'a', remoteJid: '1@s.whatsapp.net', fromMe: false }, message: text() });
  assert.deepEqual(plain([m.messageType, m.message]), ['conversation', { conversation: 'Good week' }], 'ordinary messages as before');

  const key = { id: '3A00', remoteJid: 'status@broadcast', fromMe: false, participant: '777@lid' };
  { const { t, did } = make(); await t.sendMessage('status@broadcast', { reactionMessage: { key, text: '💚' } }); assert.deepEqual(plain(did), [['sendMessage', 'status@broadcast', { react: { text: '💚', key } }, { statusJidList: ['777@lid'] }]]); }
  { const { t, did } = make(); await assert.rejects(t.sendMessage('status@broadcast', { reactionMessage: { key: { ...key, participant: undefined }, text: '💚' } }), Refused); assert.equal(did.length, 0); }
  { const { t, did } = make(); await t.sendMessage('1@s.whatsapp.net', { reactionMessage: { key, text: '👍' } }); assert.equal(did[0][1], '1@s.whatsapp.net'); assert.equal(did[0][3].statusJidList, undefined); }
  { const { t, did } = make(); await t.sendMessage('status@broadcast', { status: { content: { text: 'x' }, option: { statusJidList: ['1@s.whatsapp.net'] } } }); assert.deepEqual(plain(did[0][3].statusJidList), ['1@s.whatsapp.net'], 'posting as before'); }

  const { t: p, did } = make();
  await p.updatePrivacySettings({ readreceipts: 'all', profile: 'all', status: 'contacts', online: 'all', last: 'none', groupadd: 'all' });
  await p.updateProfilePicture('AAAA'); await p.removeProfilePicture();
  assert.ok(!did.includes('connected again'), 'the number stays connected');
  assert.deepEqual(plain(did.slice(-3).map((d) => d.slice(0, 2))), [['fetchPrivacySettings', true], ['updateProfilePicture', 'me'], ['removeProfilePicture', 'me']]);
  console.log('PASS: a status keeps its colour, a heart goes to its poster only, photo and privacy leave the number connected');
})().catch((e) => { console.error(e); process.exit(1); });
