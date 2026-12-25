import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {paintToolsPath} from '../paint-tools.mjs';
import {createDetailCache} from '../paint-detail-cache.mjs';
import {readDetailPixels,detailProgressText} from '../public/paint-live-view.mjs';

const native={skip:!existsSync(paintToolsPath())&&'build the Rust workbench tools'};
test('lowering the RAM limit trims old frames immediately and recovers from zero',native,async()=>{
  const cache=createDetailCache({maxBytes:8});
  const read=key=>cache.read({key},{},async()=>Buffer.alloc(4));
  await read('x');
  const y=await read('y');
  cache.setLimit(4);
  assert.equal(cache.stats().ram,4);
  assert.equal(await read('y'),y);
  cache.setLimit(0);
  await read('x');
  assert.equal(cache.stats().ram,0);
  cache.setLimit(8);
  await read('x');
  assert.equal(cache.stats().ram,4);
});

test('4K frames recheck files and never reuse changed, aborted or invalid inputs',native,async()=>{
  const cache=createDetailCache(),events=[];
  let renders=0,checks=0;
  const compose=async()=>Buffer.from([++renders]);
  const options={onCache:state=>events.push(state),verifyInputs:async()=>{checks++;}};
  const read=(revision,extra)=>cache.read({revision},{...options,...extra},compose);
  const frame=await read(1);
  assert.equal(await read(1),frame);
  assert.equal(checks,1);
  await assert.rejects(read(1,{verifyInputs:async()=>{throw Error('changed');}}),/changed/);
  await assert.rejects(read(1,{signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.notEqual(await read(2),frame);
  assert.equal(renders,2);
  assert.deepEqual(events,['miss','hit','miss']);
});

test('4K cache evicts least recently used frames and bypasses oversized results',native,async()=>{
  const cache=createDetailCache({maxFrames:2,maxBytes:5}),events=[];
  const read=(key,length=2)=>cache.read({key},{onCache:value=>events.push(value)},async()=>Buffer.alloc(length));
  const a=await read('a'),b=await read('b');
  assert.equal(await read('a'),a);
  await read('c');
  assert.notEqual(await read('b'),b);
  await read('d',4);
  await read('b');
  await read('e',6);
  await read('e',6);
  await read('b');
  cache.clear();
  await read('b');
  assert.deepEqual(events,['miss','miss','hit','miss','miss','miss','miss','miss','miss','hit','miss']);
});

test('identical 4K requests share one job, recheck inputs and cancel independently',native,async()=>{
  const cache=createDetailCache(),start=Promise.withResolvers(),events=[];
  let renders=0,worker,checks=0;
  const compose=(_,options)=>{renders++;worker=options.signal;return start.promise;};
  const read=(signal,verifyInputs)=>cache.read({slot:'Signal'},{
    signal,verifyInputs,onCache:value=>events.push(value)
  },compose);
  const first=new AbortController(),other=new AbortController();
  const a=read(first.signal),b=read(other.signal);
  const c=read(undefined,()=>{checks++;});
  const changed=read(undefined,()=>{throw Error('asset replaced');});
  first.abort();other.abort();
  start.resolve(Buffer.from([7]));
  await Promise.all([assert.rejects(a,{name:'AbortError'}),assert.rejects(b,{name:'AbortError'}),
    assert.rejects(changed,/asset replaced/),assert.doesNotReject(c)]);
  assert.equal(worker.aborted,false);
  assert.equal(renders,1);
  assert.equal(checks,1);
  assert.deepEqual(await read(),Buffer.from([7]));
  assert.deepEqual(events,['hit','hit']);
});

test('cancelled or failed detail jobs cannot replace a later successful frame',native,async()=>{
  const cache=createDetailCache(),old=Promise.withResolvers(),controller=new AbortController();
  let signal;
  const request=cache.read({}, {signal:controller.signal},(_,options)=>{
    signal=options.signal;return old.promise;
  });
  controller.abort();
  assert.ok(signal.aborted);
  const failure=cache.read({}, {},async()=>{throw Error('retry');});
  const joined=cache.read({}, {},async()=>assert.fail('duplicate job'));
  await Promise.all([assert.rejects(failure,/retry/),assert.rejects(joined,/retry/)]);
  const fresh=await cache.read({}, {},async()=>Buffer.from([2]));
  old.resolve(Buffer.from([1]));
  await assert.rejects(request,{name:'AbortError'});
  assert.equal(await cache.read({}, {},async()=>assert.fail('lost frame')),fresh);
  const stale=cache.read({slot:2},{},async()=>Buffer.from([3]));
  cache.clear();
  await stale;
  assert.deepEqual(await cache.read({slot:2},{},async()=>Buffer.from([4])),Buffer.from([4]));
});

test('4K progress counts decoded bytes and rejects truncated or extra data',async()=>{
  const stream=()=>new ReadableStream({start(out){
    out.enqueue(Uint8Array.of(1,2));out.enqueue(Uint8Array.of(3,4));out.close();
  }});
  const steps=[];
  assert.deepEqual(await readDetailPixels(stream(),4,p=>steps.push(p)),Uint8Array.of(1,2,3,4));
  assert.deepEqual(steps,[50,100]);
  await assert.rejects(readDetailPixels(stream(),5,()=>{}),/不完整/);
  await assert.rejects(readDetailPixels(stream(),3,()=>{}),/尺寸无效/);
  assert.match(detailProgressText({cached:true,progress:50}),/缓存 50%/);
  assert.match(detailProgressText({progress:100}),/显示/);
});

test('a verified blur difference works in both directions and legacy clients receive full frames',native,async()=>{
  const cache=createDetailCache(),events=[];
  let token,renders=0;
  const layer={kind:'fill',mask:'mask.png',maskEnabled:true,maskEffects:[{kind:'blur',radius:11}]};
  const full=Buffer.alloc(4),delta=Buffer.alloc(4);
  full.writeUInt32LE(4096**2*15);delta.writeUInt32LE(27);
  const read=(revision,visible,extra={})=>cache.read({revision,paint:{layers:[{...layer,visible}]}},
    {detailBase:token,sparseMaterial:true,xorMaterial:true,onDetail:d=>{token=d.token;},
      onCache:c=>events.push(c),...extra},async(_,options)=>{
      renders++;
      if(options.deltaBase){assert.equal(options.deltaBase,full);return delta;}
      return full;
    });
  assert.equal(await read(1,false),full);
  assert.equal(await read(2,true),delta);
  assert.equal(await read(3,false),delta);
  assert.equal(await read(4,true),delta);
  assert.equal(await read(5,false,{xorMaterial:false}),full);
  assert.deepEqual(events,['miss','patch','hit','hit','hit']);
  assert.equal(renders,2);
  await assert.rejects(read(6,true,{verifyInputs:async()=>{throw Error('stale');}}),/stale/);
});

test('a retained frame is eligible only after matching content and verifying inputs',native,async()=>{
  const cache=createDetailCache();
  let detail,checks=0;
  const layer={kind:'fill',mask:'stamp',maskEnabled:true};
  const read=(radius,retainedDetail,extra={})=>cache.read({paint:{layers:[{...layer,
    maskEffects:[{kind:'blur',radius}]}]}},{detailBase:detail?.token,sparseMaterial:true,xorMaterial:true,
      retainedDetail,onDetail:d=>{detail=d;},verifyInputs:async()=>{checks++;},...extra},
    async(_,options)=>Buffer.from(options.deltaBase?'diff':'full'));
  await read(1);
  const saved=detail.token;
  assert.equal(String(await read(3,saved)),'diff');
  await assert.rejects(read(1,saved,{verifyInputs:async()=>{throw Error('changed');}}),/changed/);
  assert.equal(await read(1,saved),null);
  assert.deepEqual(detail,{token:saved,reuse:true});
  assert.equal(checks,1);
});
