// Kleegr: copied from kleegr/Whatsapp b230c37 (scripts/test-baileys-status-ack.cjs).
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
const context = {ws, sendMessageAck: async n => {if(n.attrs.id==='fail')throw Error('test failure');sent.push(n);},
 onUnexpectedError: e=>errors.push(e.message),
 handleMessage: async n=>handled.push(n.attrs.id),
 handleCall: async()=>{},handleReceipt:async()=>{},handleNotification:async()=>{},
 processNodeWithBuffer: async(n,label,fn)=>fn(n)};
vm.runInNewContext(source.slice(start,end),context);
const drain = async()=>{for(let i=0;i<5;i++)await new Promise(setImmediate);};
(async()=>{
 const live={tag:'status',attrs:{id:'live',type:'media',from:'status@broadcast'}};
 ws.emit('CB:status',live);await drain();assert.equal(sent[0],live);
 const offline={tag:'status',attrs:{id:'offline',offline:'true',type:'text'}};
 ws.emit('CB:status',offline);await drain();assert.equal(sent[1],offline);
 ws.emit('CB:status',{tag:'status',attrs:{id:'fail',offline:'true'}});
 ws.emit('CB:message',{tag:'message',attrs:{id:'after-failure',offline:'true'}});
 ws.emit('CB:status',{tag:'status',attrs:{id:'after',offline:'true'}});
 await drain();assert.deepEqual(errors,['test failure']);assert.deepEqual(handled,['after-failure']);assert.equal(sent[2].attrs.id,'after');
 assert.equal(sent.length,3);console.log('PASS: live ack, offline ack, failure isolation, subsequent message delivery');
})().catch(e=>{console.error(e);process.exitCode=1});
