import assert from 'node:assert/strict';
import test from 'node:test';
import {storageReply} from '../project-storage-frame.mjs';
import {startDraftWrite,stopProjectStorageWorker} from '../project-storage-worker.mjs';
import {createTestRun} from './test-run-directory.mjs';

test('unserializable drafts notify the waiter without waiting for a storage timeout',async()=>{
  await using tmp=await createTestRun('invalid-draft-');
  const cycle={};
  cycle.self=cycle;
  try{
    for(const request of [cycle,{bad:1n}]){
      const job=startDraftWrite(tmp.path,request,5000);
      const result=await job.ready;
      assert.notEqual(result,'timed-out');
      assert.throws(()=>job.finish(false),/后台写入中断/);
    }
  }finally{stopProjectStorageWorker();}
});

test('a stopped draft wakes synchronously and stale completions cannot consume a newer reply',async()=>{
  await using tmp=await createTestRun('draft-worker-');
  const start=()=>startDraftWrite(tmp.path,['recover',null],5000);
  try{
    const stopped=start();
    stopProjectStorageWorker();
    assert.throws(()=>stopped.finish(false),/后台写入中断/);
    assert.notEqual(await stopped.ready,'timed-out');
    const first=start();
    assert.deepEqual(JSON.parse(first.finish(false)),[false]);
    const next=start();
    assert.throws(()=>first.finish(false),/已处理/);
    assert.equal(start(),null);
    await next.ready;
    assert.deepEqual(JSON.parse(next.finish(false)),[false]);
  }finally{stopProjectStorageWorker();}
});

function frame(data) {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(data.length);
  return Buffer.concat([header,data]);
}

test('storage replies survive every header and UTF-8 split, without exposing pooled bytes',()=>{
  const data=Buffer.from('[{"name":"企业号 🚢"}]'), wire=frame(data);
  for(let split=0;split<wire.length;split++){
    const read=storageReply();
    assert.equal(read(wire.subarray(0,split)),undefined);
    const output=read(wire.subarray(split));
    assert.equal(output.byteLength,data.length);
    assert.deepEqual(Buffer.from(structuredClone(output,{transfer:[output]})),data);
    assert.equal(output.byteLength,0);
  }
});

test('a large frame is not exposed early and invalid lengths are rejected',()=>{
  const data=Buffer.alloc(4*1024**2+17,0xbb),wire=frame(data);
  const read=storageReply();
  for(let offset=0;offset<wire.length;offset+=4093){
    const part=read(wire.subarray(offset,offset+4093));
    if(offset+4093<wire.length)assert.equal(part,undefined);
    else assert.deepEqual(Buffer.from(part),data);
  }
  assert.throws(()=>storageReply()(Buffer.alloc(4)),/为空/);
  assert.throws(()=>storageReply()(Buffer.from([0,0,0,1,1,2])),/超出/);
});
