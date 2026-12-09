// Kleegr: status views read from raw receipts. Run from repo root: node kleegr/test-status-receipt.cjs
const fs=require('fs'),vm=require('vm'),assert=require('assert/strict'),ts=require(process.cwd()+'/node_modules/typescript');
const src=fs.readFileSync('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts','utf8');
assert.ok(src.includes("this.client.ws.on('CB:receipt'"),'raw receipt listener missing');
const a=src.indexOf('  private async onStatusReceiptNode');const b=src.indexOf('  public async deleteMessage');
assert.ok(a>0&&b>a,'methods not found');
const cls='class T { localSettings:any; logger:any; client:any; instanceId:any; sent:any[]=[]; sendDataWebhook(e:any,d:any){this.sent.push([e,d])}\n'+src.slice(a,b)+'}\n;T';
const js=ts.transpileModule(cls,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const T=vm.runInNewContext(js,{Events:{MESSAGES_UPDATE:'messages.update'},jidNormalizedUser:j=>j.replace(/:\d+@/,'@'),Date,Math,Number,String,Set,Array});
function mk(readStatus,lidMap){const t=new T();t.localSettings={readStatus};t.logger={error(){}};t.instanceId='i1';
 t.client={signalRepository:{lidMapping:{getPNForLID:async l=>lidMap?.[l]}}};return t;}
const rec=(attrs,items)=>({tag:'receipt',attrs:{from:'status@broadcast',type:'read',t:'1765300000',...attrs},content:items?[{tag:'list',attrs:{},content:items.map(id=>({tag:'item',attrs:{id}}))}]:undefined});
(async()=>{
 {const t=mk(false);await t.onStatusReceiptNode(rec({id:'S1',participant:'18455550123@s.whatsapp.net'}));
  assert.equal(t.sent.length,1);const d=t.sent[0][1];assert.equal(t.sent[0][0],'messages.update');assert.equal(d.statusView,true);assert.equal(d.keyId,'S1');assert.equal(d.participant,'18455550123@s.whatsapp.net');assert.equal(d.viewedAt,1765300000);assert.equal(d.remoteJid,'status@broadcast');}
 {const t=mk(false,{'999@lid':'18455550123@s.whatsapp.net'});await t.onStatusReceiptNode(rec({id:'S1',participant:'999@lid'},['S2','S1']));
  assert.equal(t.sent.map(x=>x[1].keyId).join(','),'S1,S2');assert.equal(t.sent[0][1].participant,'18455550123@s.whatsapp.net');assert.equal(t.sent[0][1].participantLid,'999@lid');}
 {const t=mk(false);await t.onStatusReceiptNode(rec({id:'S1',participant:'777@lid'}));assert.equal(t.sent[0][1].participant,'777@lid');}
 {const t=mk(true);await t.onStatusReceiptNode(rec({id:'S1',participant:'18455550123@s.whatsapp.net'}));assert.equal(t.sent.length,0,'readStatus on: Baileys event covers it');}
 {const t=mk(false);
  await t.onStatusReceiptNode(rec({id:'S1',participant:'1@s.whatsapp.net',type:'read-self'}));
  await t.onStatusReceiptNode(rec({id:'S1',participant:'1@s.whatsapp.net',type:undefined}));
  await t.onStatusReceiptNode(rec({id:'S1'}));
  await t.onStatusReceiptNode({tag:'receipt',attrs:{from:'18455550123@s.whatsapp.net',id:'M1',type:'read'}});
  await t.onStatusReceiptNode(null);
  assert.equal(t.sent.length,0);}
 console.log('PASS: status views from raw receipts (number, lid mapped, lid kept, list items, readStatus on skipped, others ignored)');
})().catch(e=>{console.error(e);process.exit(1)});
