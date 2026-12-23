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
const context = {ws, sendMessageAck: async n => {if(n.attrs.id==='both')throw Error('no ack');sent.push(n.attrs.id);},
 onUnexpectedError: e=>errors.push(e.message),
 handleMessage: async n=>{if(['broken','both'].includes(n.attrs.id))throw Error('test failure');handled.push(n.attrs.id);},
 handleCall: async()=>{},handleReceipt:async()=>{},handleNotification:async()=>{},
 processNodeWithBuffer: async(n,label,fn)=>fn(n)};
vm.runInNewContext(source.slice(start,end),context);
const drain = async()=>{for(let i=0;i<5;i++)await new Promise(setImmediate);};
(async()=>{
 const status=(id,offline)=>ws.emit('CB:status',{tag:'status',attrs:{id,type:'media',from:'status@broadcast',...(offline&&{offline:'true'})}});
 status('live');await drain();assert.deepEqual(handled,['live']);assert.deepEqual(sent,[]);
 status('offline',true);await drain();assert.deepEqual(handled,['live','offline']);
 // One that breaks is answered, one that can't even be answered is noted, and what comes after them still comes.
 status('broken',true);status('both',true);ws.emit('CB:message',{tag:'message',attrs:{id:'a-message',offline:'true'}});status('after',true);
 await drain();assert.deepEqual(errors,['test failure','test failure','no ack']);assert.deepEqual(sent,['broken']);assert.deepEqual(handled,['live','offline','a-message','after']);
 console.log('PASS: statuses are handled live and offline, a broken one is answered, the next ones still come');
})().catch(e=>{console.error(e);process.exitCode=1});
