import test from 'node:test';
import assert from 'node:assert/strict';
import {createPaintLiveQueue} from '../paint-live-queue.mjs';
import {previewReplyLimit,readPreviewReplies} from '../paint-live-reply.mjs';

test('warm preview frame reader preserves binary pixels, errors and empty replies across pipe chunks',()=>{
  const parts=[[1,0,Buffer.from([10,255,0,13,10])],[2,1,Buffer.from('预览失败')],
    [2**32,2,Buffer.from([120,1,0,255])],[2**32+1,0,Buffer.alloc(0)]];
  const wire=Buffer.concat(parts.flatMap(([id,kind,bytes])=>{
    const header=Buffer.alloc(12);
    header.writeBigUInt64LE(BigInt(id));
    header.writeUInt32LE(kind*0x40000000+bytes.length,8);
    return [header,bytes];
  }));
  for(const batches of [[wire],[...wire].map(byte=>Buffer.from([byte])),[wire.subarray(0,7),wire.subarray(7,19),wire.subarray(19)]]){
    const replies=[];
    const read=readPreviewReplies((id,kind,bytes)=>replies.push([id,kind,bytes]));
    for(const batch of batches)read(batch);
    assert.deepEqual(replies,parts);
    read.close();
  }
});

test('warm preview frame reader rejects unknown tags and oversized payloads before allocating them',()=>{
  for(const value of [0xc0000000,previewReplyLimit+1]){
    const read=readPreviewReplies(()=>assert.fail('invalid reply was delivered'));
    const header=Buffer.alloc(12);
    header.writeBigUInt64LE(1n);
    header.writeUInt32LE(value,8);
    assert.throws(()=>read(header),/无效数据帧/);
    read.close();
  }
});

test('wrong request IDs fail on the header and standalone pixel chunks can be reused',t=>{
  const header=(id,size)=>{
    const bytes=Buffer.alloc(12);
    bytes.writeBigUInt64LE(id);
    bytes.writeUInt32LE(size,8);
    return bytes;
  };
  const packets=[];
  const read=readPreviewReplies((id,kind,bytes)=>packets.push({id,kind,bytes}),{matchRequests:true});
  t.after(read.close);
  read.expect(Number.MAX_SAFE_INTEGER);
  assert.throws(()=>read.expect(2),/请求发生冲突/);
  read(header(BigInt(Number.MAX_SAFE_INTEGER),3));
  const body=Buffer.from([5,6,7]);
  read(body);
  assert.equal(packets[0].id,Number.MAX_SAFE_INTEGER);
  assert.equal(packets[0].bytes.buffer,body.buffer);
  assert.equal(packets[0].bytes.byteOffset,body.byteOffset);
  assert.throws(()=>read(header(2n,previewReplyLimit)),/未请求的数据/);
  const invalid=readPreviewReplies(()=>assert.fail('invalid id was delivered'));
  t.after(invalid.close);
  assert.throws(()=>invalid(header(1n<<53n,0)),/无效数据帧/);
});

function fixture(options){
  const workers=[];
  const queue=createPaintLiveQueue(callbacks=>{
    const worker={...callbacks,requests:[],stopped:false,request(id,config){this.requests.push({id,config});},stop(){this.stopped=true;}};
    workers.push(worker);return worker;
  },options);
  return {queue,workers,result(value,error=null){const w=workers.at(-1),request=w.requests.at(-1);w.result(request.id,value,error);}};
}

test('waiting previews cancel before entering the persistent compositor',async()=>{
  const f=fixture(),controller=new AbortController();
  const first=f.queue.submit('first'),stale=f.queue.submit('stale',{signal:controller.signal}),last=f.queue.submit('latest');
  const cancellation=assert.rejects(stale,e=>e.name==='AbortError');controller.abort();await cancellation;
  assert.equal(f.workers.length,1);assert.deepEqual(f.workers[0].requests.map(r=>r.config),['first']);
  f.result('one');assert.equal(await first,'one');assert.deepEqual(f.workers[0].requests.map(r=>r.config),['first','latest']);
  f.result('three');assert.equal(await last,'three');assert.equal(f.queue.pending,0);f.queue.stop();
});

test('active cancellation detaches immediately, keeps the cache warm and releases the next request on reply',async()=>{
  const f=fixture(),controller=new AbortController();
  const first=f.queue.submit('first',{signal:controller.signal}),cancelled=assert.rejects(first,e=>e.name==='AbortError');
  controller.abort();await cancelled;assert.equal(f.queue.pending,0);assert.equal(f.workers[0].stopped,false);
  const last=f.queue.submit('latest');assert.equal(f.workers[0].requests.length,1);
  f.result('discarded');assert.equal(f.workers[0].requests.length,2);f.result('current');assert.equal(await last,'current');assert.equal(f.workers.length,1);f.queue.stop();
});

test('capacity errors do not disturb accepted requests, and cancelled queue slots are reusable',async()=>{
  const f=fixture({limit:2}),controller=new AbortController();
  const first=f.queue.submit('first'),second=f.queue.submit('second',{signal:controller.signal});
  await assert.rejects(f.queue.submit('too-many'),e=>e.status===503);
  const cancelled=assert.rejects(second,e=>e.name==='AbortError');controller.abort();await cancelled;
  const replacement=f.queue.submit('replacement');f.result('1');await first;f.result('2');assert.equal(await replacement,'2');f.queue.stop();
});

test('worker failure releases all requests and old-generation replies cannot complete a retry',async()=>{
  const f=fixture();const first=f.queue.submit('first'),second=f.queue.submit('second');
  const a=assert.rejects(first,/crashed/),b=assert.rejects(second,/crashed/),old=f.workers[0];old.fail(Error('crashed'));await Promise.all([a,b]);
  assert.equal(old.stopped,true);assert.equal(f.queue.pending,0);
  const retry=f.queue.submit('retry');old.result(old.requests[0].id,'stale');assert.equal(f.queue.pending,1);f.result('fresh');assert.equal(await retry,'fresh');f.queue.stop();
});

test('the watchdog still terminates a stuck compositor after its caller cancels',async()=>{
  const f=fixture({timeout:35}),controller=new AbortController(),first=f.queue.submit('first',{signal:controller.signal});
  const cancelled=assert.rejects(first,e=>e.name==='AbortError');controller.abort();await cancelled;
  const next=f.queue.submit('next');await assert.rejects(next,/超时/);assert.equal(f.workers[0].stopped,true);assert.equal(f.queue.pending,0);
  const retry=f.queue.submit('retry');f.result('recovered');assert.equal(await retry,'recovered');f.queue.stop();
});

test('already aborted submissions never create workers and stop releases active/queued promises',async()=>{
  const f=fixture(),controller=new AbortController();controller.abort();await assert.rejects(f.queue.submit('cancelled',{signal:controller.signal}),e=>e.name==='AbortError');assert.equal(f.workers.length,0);
  const first=f.queue.submit('first'),second=f.queue.submit('second');const a=assert.rejects(first,e=>e.name==='AbortError'),b=assert.rejects(second,e=>e.name==='AbortError');f.queue.stop();await Promise.all([a,b]);assert.equal(f.queue.pending,0);
});
