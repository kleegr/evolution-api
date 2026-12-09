// Kleegr: same cases as kleegr/Whatsapp scripts/evolution-group-backoff.test.cjs (cffe52d), run against the source method. Run from repo root: node kleegr/test-group-backoff.cjs
const fs=require('fs'),vm=require('vm'),assert=require('assert/strict'),ts=require(process.cwd()+'/node_modules/typescript');
const src=fs.readFileSync('src/api/integrations/channel/whatsapp/whatsapp.baileys.service.ts','utf8');
const a=src.indexOf('  private __kleegrGroupBackoff');const b=src.indexOf('  private getGroupMetadataCache');
const cls='class T { configService:any; logger:any; client:any;\n'+src.slice(a,b)+'}\n;T';
const js=ts.transpileModule(cls,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(handler){let time=1000000,calls=0;const values=new Map();
 const T=vm.runInNewContext(js,{Date:{now:()=>time},Map,Math,Promise,groupMetadataCache:{get:async k=>values.get(k),set:async(k,v)=>values.set(k,v)}});
 const t=new T();t.client={groupMetadata:async k=>{calls++;return handler(k)}};t.configService={get:()=>({LOCAL:{ENABLED:true}})};t.logger={warn(){},verbose(){}};
 return {run:k=>t.updateGroupMetadataCache(k),values,advance:ms=>time+=ms,calls:()=>calls};}
(async()=>{
 {let r;const f=fixture(()=>new Promise(x=>r=x));const a=f.run('g'),b=f.run('g');assert.equal(f.calls(),1);r({subject:'group'});assert.deepEqual(await a,await b);assert.equal(f.values.get('g').timestamp,1000000);}
 {const f=fixture(()=>{throw new Error('rate-overlimit')});f.values.set('g',{timestamp:0,data:{subject:'old'}});assert.equal((await f.run('g')).subject,'old');
  for(let n=0;n<100;n++)await f.run(n%2?'g':'other');assert.equal(f.calls(),1);
  f.advance(60001);await f.run('g');assert.equal(f.calls(),2);f.advance(60001);await f.run('g');assert.equal(f.calls(),2);f.advance(60000);await f.run('g');assert.equal(f.calls(),3);}
 {const f=fixture(()=>{throw new Error('temporary')});await f.run('a');await f.run('a');await f.run('b');assert.equal(f.calls(),2);f.advance(30001);await f.run('a');assert.equal(f.calls(),3);}
 {const a=fixture(()=>{throw new Error('rate-overlimit')});const b=fixture(()=>({ok:true}));await a.run('g');assert.equal((await b.run('g')).ok,true);assert.equal(b.calls(),1);}
 console.log('PASS: single-flight, rate-limit backoff with cached data, 30s retry, per-connection');
})().catch(e=>{console.error(e);process.exit(1)});
