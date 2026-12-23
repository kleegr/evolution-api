// Kleegr: the order of things around a <status> stanza (patch-baileys-status-ack.cjs), without a socket.
// test-statuses-come-in.mjs has the whole way, with real encryption.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const source = fs.readFileSync(process.argv[2], 'utf8');
const start = source.indexOf('    const handleStatus = async (node) => {');
const end = source.indexOf("    ws.on('CB:ack,class:message', (node) => {", start);
assert(start >= 0 && end > start);
const ws = new EventEmitter(); ws.isOpen = true;
const sent = [], errors = [], handled = [];
const context = {ws, getBinaryNodeChild: (n,tag)=>(n.content||[]).find(c=>c.tag===tag), sendMessageAck: async n => {if(n.attrs.id==='both')throw Error('no ack');sent.push(n.attrs.id);},
 onUnexpectedError: e=>errors.push(e.message),
 handleMessage: async n=>{if(['broken','both'].includes(n.attrs.id))throw Error('test failure');handled.push(n.attrs.id);},
 handleCall: async()=>{},handleReceipt:async()=>{},handleNotification:async()=>{},
 processNodeWithBuffer: async(n,label,fn)=>fn(n)};
vm.runInNewContext(source.slice(start,end),context);
const drain = async()=>{for(let i=0;i<5;i++)await new Promise(setImmediate);};
(async()=>{
 const status=(id,offline,more)=>ws.emit('CB:status',{tag:'status',attrs:{id,type:'media',from:'status@broadcast',...(offline&&{offline:'true'}),...more?.attrs},content:more?.content});
 status('live');await drain();assert.deepEqual(handled,['live']);assert.deepEqual(sent,['live']);
 status('offline',true);await drain();assert.deepEqual(handled,['live','offline']);assert.deepEqual(sent,['live','offline']);
 // A group's, a channel's, and one with keys of its own: answered, and that's all.
 status('group',true,{attrs:{from:'1@g.us'}});status('channel',false,{attrs:{from:'1@newsletter'}});status('own-keys',false,{content:[{tag:'meta',attrs:{session_scope:'status'}}]});
 await drain();assert.deepEqual(handled,['live','offline']);assert.deepEqual(sent.splice(0).sort(),['channel','group','live','offline','own-keys']);
 // One that breaks is answered, one that can't even be answered is noted, and what comes after them still comes.
 status('broken',true);status('both',true);ws.emit('CB:message',{tag:'message',attrs:{id:'a-message',offline:'true'}});status('after',true);
 await drain();assert.deepEqual(errors,['test failure','no ack','test failure']);assert.deepEqual(sent,['broken','after']);assert.deepEqual(handled,['live','offline','a-message','after']);
 console.log('PASS: statuses are handled live and offline, answered first, only personal ones go in, the next ones still come');
})().catch(e=>{console.error(e);process.exitCode=1});
