import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {createHash} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {existsSync,mkdtempSync,renameSync,rmSync,statSync,utimesSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {gzipSync} from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import {livePaint,stopLivePaint} from '../paint-live.mjs';
import {livePaintDetail,stopLivePaintDetails} from '../paint-live-detail.mjs';
import {paintToolsPath} from '../paint-tools.mjs';
import {createPaintLiveQueue} from '../paint-live-queue.mjs';
import {previewReplyLimit,readPreviewReplies} from '../paint-live-reply.mjs';
import {livePreviewRoute} from '../project-transaction.mjs';

test('backend preview routes preserve pick and inspection priority over 4K',()=>{
  const image={imageDocumentId:'doc'};
  assert.equal(livePreviewRoute({...image,liveResolution:4096,pickUv:[0,0]}),'pick');
  assert.equal(livePreviewRoute({...image,liveResolution:4096,selectionPreview:{},imageEdgeView:{}}),'selection');
  assert.equal(livePreviewRoute({...image,liveResolution:4096,imageEdgeView:{}}),'edge');
  assert.equal(livePreviewRoute({...image,liveResolution:4096}),'detail');
  assert.equal(livePreviewRoute({liveResolution:256}),'material');
  assert.equal(livePreviewRoute(image),'image');
  assert.equal(livePreviewRoute({...image,imageLayoutProbe:true}),'layout');
  assert.equal(livePreviewRoute({...image,imageMoveTiles:true}),'tiles');
  assert.equal(livePreviewRoute({...image,imageLayoutProbe:true,imageMoveTiles:true}),'layout-tiles');
});

test('drawing previews recheck replaced inputs and recover missing assets', {
  skip:existsSync(paintToolsPath())?false:'build the Rust preview worker'
},async t=>{
  const folder=mkdtempSync(path.join(os.tmpdir(),'arachne-live-inputs-'));
  t.after(()=>{stopLivePaint();rmSync(folder,{recursive:true,force:true});});
  const file=path.join(folder,'画布素材.png'),replacement=path.join(folder,'替换.png');
  const pixels=Buffer.from('verified drawing asset');
  const id=createHash('sha256').update(pixels).digest('hex');
  writeFileSync(file,pixels);
  const input={imageDocumentId:'doc',imageViewSize:[16,16],liveResolution:256,liveFormat:'rgba',
    paint:{imageDocuments:{doc:{width:16,height:16,colorSpace:'srgb',layers:[]}}},assets:{[id]:file}};
  const frame=await livePaint(input);
  assert.deepEqual(frame,Buffer.alloc(16*16*4));
  assert.deepEqual(await livePaint(input),frame);
  const {atime,mtime}=statSync(file);
  const changed=Buffer.alloc(pixels.length,0xff);
  writeFileSync(file,changed);
  utimesSync(file,atime,mtime);
  await assert.rejects(()=>livePaint(input),/实时制作输入指纹变化.*画布素材/);
  writeFileSync(file,pixels);
  assert.deepEqual(await livePaint(input),frame);
  writeFileSync(replacement,changed);
  utimesSync(replacement,atime,mtime);
  renameSync(replacement,file);
  await assert.rejects(()=>livePaint(input),/实时制作输入指纹变化.*画布素材/);
  rmSync(file);
  await assert.rejects(()=>livePaint(input),{code:'ENOENT',message:/缺少实时制作输入.*画布素材/});
  writeFileSync(file,pixels);
  assert.deepEqual(await livePaint(input),frame);
  const detail={...input,liveResolution:4096},outputFile=path.join(folder,'预览.bin');
  assert.deepEqual(await livePaint(detail),frame);
  rmSync(file);
  await assert.rejects(()=>livePaint(detail,{outputFile}),{code:'ENOENT'});
  assert.equal(existsSync(outputFile),false);
  writeFileSync(file,pixels);
  assert.equal(await livePaint(detail,{outputFile}),frame.length);
});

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

test('a worker reporting failure during creation cannot receive the next preview',async t=>{
  const workers=[];
  const queue=createPaintLiveQueue(callbacks=>{
    const worker={requests:[],stopped:false,request(id,config){this.requests.push(config);callbacks.result(id,config);},
      stop(){this.stopped=true;}};
    workers.push(worker);
    if(workers.length===1)callbacks.fail(Error('startup failed'));
    return worker;
  });
  t.after(()=>queue.stop());
  await assert.rejects(queue.submit('first'),/startup failed/);
  assert.equal(queue.pending,0);
  assert.equal(workers[0].stopped,true);
  assert.deepEqual(workers[0].requests,[]);
  assert.equal(await queue.submit('next'),'next');
  assert.deepEqual(workers[1].requests,['next']);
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

test('full previews release cancelled input checks and keep child slots until exit',async t=>{
  const children=[];
  const spawn=t.mock.method(childProcess,'spawn',()=>{
    const child=new EventEmitter();
    child.stdin=new EventEmitter();
    child.stdin.end=json=>{child.marker=JSON.parse(json).marker;};
    child.stdout=new EventEmitter();
    child.stderr=new EventEmitter();
    child.kill=()=>{child.killed=true;};
    children.push(child);
    return child;
  });
  syncBuiltinESMExports();
  t.after(()=>{
    stopLivePaintDetails();
    for(const child of children)child.emit('close',1);
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  const submit=(marker,signal,outputChunks)=>livePaintDetail(
    {marker,imageDocumentId:'doc',imageViewSize:[1,1],liveFormat:'rgba'},{signal,outputChunks});
  const verifying=new AbortController(),verificationStarted=Promise.withResolvers();
  const blocked=livePaintDetail({imageDocumentId:'doc',imageViewSize:[1,1],liveFormat:'rgba'},{
    signal:verifying.signal,
    verifyInputs:signal=>new Promise((_,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      verificationStarted.resolve();
    })
  });
  const stopped=assert.rejects(blocked,{name:'AbortError'});
  await verificationStarted.promise;
  verifying.abort();
  await stopped;
  assert.deepEqual(children,[]);
  const firstController=new AbortController(),waitingController=new AbortController();
  const first=assert.rejects(submit('first',firstController.signal),{name:'AbortError'});
  const cancelled=assert.rejects(submit('skip',waitingController.signal),{name:'AbortError'});
  const second=submit('second'),third=submit('third');
  await assert.rejects(submit('busy'),{status:503});
  waitingController.abort();
  await cancelled;
  const fourth=submit('fourth');
  firstController.abort();
  assert.equal(children[0].killed,true);
  assert.deepEqual(children.map(child=>child.marker),['first']);
  await assert.rejects(submit('still busy'),{status:503});
  children[0].emit('close',null);
  await first;
  for(const [index,expected] of [[1,'second'],[2,'third'],[3,'fourth']]){
    assert.equal(children.length,index+1);
    assert.equal(children[index].marker,expected);
    children[index].stdout.emit('data',Buffer.from([index,2]));
    children[index].stdout.emit('data',Buffer.from([3,255]));
    children[index].emit('close',0);
  }
  assert.deepEqual(await Promise.all([second,third,fourth]),
    [Buffer.from([1,2,3,255]),Buffer.from([2,2,3,255]),Buffer.from([3,2,3,255])]);

  const overflow=assert.rejects(submit('long',undefined,true),/4K 实时贴图尺寸无效/);
  children[4].stdout.emit('data',Buffer.alloc(3));
  children[4].stdout.emit('data',Buffer.alloc(2));
  assert.equal(children[4].killed,true);
  children[4].emit('close',1);
  await overflow;
  const truncated=assert.rejects(submit('short',undefined,true),/4K 实时合成失败/);
  children[5].stdout.emit('data',Buffer.alloc(3));
  children[5].emit('close',0);
  await truncated;

  const wrongSize=assert.rejects(livePaintDetail({liveFormat:'pbr8'},{gzip:true}),/4K 实时贴图尺寸无效/);
  children[6].stdout.emit('data',gzipSync(Buffer.alloc(4)));
  children[6].emit('close',0);
  await wrongSize;

  const segmented=submit('segmented',undefined,true);
  const chunks=[Buffer.from([13]),Buffer.from([71,107,255])];
  for(const chunk of chunks)children[7].stdout.emit('data',chunk);
  children[7].emit('close',0);
  const frame=await segmented;
  assert.equal(frame.length,4);
  assert.equal(frame.chunks.length,2);
  assert.equal(frame.chunks[0],chunks[0]);
  assert.equal(frame.chunks[1],chunks[1]);
});
