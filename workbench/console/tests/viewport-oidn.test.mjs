import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import {createViewportDenoiser} from '../public/viewport-oidn.mjs';

test('a late result never replaces a newer camera even at the same size and sample count',async()=>{
  const frames=[],target={width:2,height:1};
  let refresh=0,disposed=0;
  const renderer={readRenderTargetPixelsAsync(target,x,y,w,h,data){data.set([0,0,0,1,0,0,1,.25]);}};
  const ai=createViewportDenoiser(renderer,()=>refresh++,async()=>({
    denoise(input,{signal}){
      const result=Promise.withResolvers();
      frames.push({signal,resolve:value=>result.resolve({output:{data:new Float32Array([value,0,0,1,1,0,0,1])}})});
      return result.promise;
    },
    dispose(){disposed++;}
  }));
  ai.update(target,8,false);
  ai.update(target,8,false);
  await tick();
  assert.equal(frames.length,1);
  ai.clear();
  assert.ok(frames[0].signal.aborted);
  ai.update(target,8,false);
  await tick();
  frames[1].resolve(2);
  await tick();
  frames[0].resolve(1);
  await tick();
  assert.equal(refresh,1);
  assert.deepEqual([...ai.texture(target,8).image.data],[2,0,0,1,0,0,1,.25]);
  assert.ok(ai.texture(target,9));
  assert.equal(ai.texture(target,0),undefined);
  ai.dispose();
  await tick();
  assert.equal(disposed,1);
});

test('the threshold frame is captured immediately and a busy filter catches up at completion',async()=>{
  const target={width:1,height:1},weights=Promise.withResolvers(),jobs=[];
  let reads=0,refresh=0;
  const renderer={readRenderTargetPixelsAsync(target,x,y,w,h,data){
    data.set([++reads,0,0,1]);
  }};
  const ai=createViewportDenoiser(renderer,()=>refresh++,()=>weights.promise);
  assert.match(ai.update(target,4,false),/OIDN 降噪中/);
  assert.equal(reads,1);
  ai.update(target,5,false);
  ai.update(target,6,true);
  assert.equal(reads,1);
  weights.resolve({denoise({color}){
    const job=Promise.withResolvers();
    jobs.push(()=>job.resolve({output:color}));
    return job.promise;
  },dispose(){}});
  await tick();
  jobs[0]();
  await tick();
  assert.equal(refresh,1);
  const first=ai.texture({...target},6);
  assert.equal(first.image.data[0],1);
  assert.match(ai.update(target,6,true),/降噪中/);
  assert.equal(ai.texture(target,6),first);
  await tick();
  jobs[1]();
  await tick();
  assert.equal(ai.texture(target,6).image.data[0],2);
  assert.match(ai.update(target,6,true),/WebGPU/);
  assert.equal(reads,2);
  assert.equal(refresh,2);
  ai.dispose();
});

test('skip intermediate tiles but finish if the limit is lowered mid-pass',async()=>{
  const target={width:1,height:1};
  let reads=0;
  const ai=createViewportDenoiser({readRenderTargetPixelsAsync(){reads++;}},()=>{},
    async()=>({denoise:({color})=>({output:color}),dispose(){}}));
  ai.update(target,10.25,false);
  assert.equal(reads,0);
  ai.update(target,10.25,true);
  await tick();
  assert.ok(ai.texture(target,10.25));
  assert.equal(reads,1);
  ai.dispose();
});

test('steady samples reuse both input and texture, cancellation keeps buffers isolated',async()=>{
  const reads=[],jobs=[],target={width:3,height:2};
  const ai=createViewportDenoiser({readRenderTargetPixelsAsync(t,x,y,w,h,data){
    reads.push(data);data.fill(reads.length);
  }},()=>{},async()=>({denoise({color}){
    const job=Promise.withResolvers();
    jobs.push(()=>job.resolve({output:{data:color.data.slice()}}));
    return job.promise;
  },dispose(){}}));
  ai.update(target,1,true);
  await tick();jobs[0]();await tick();
  const first=ai.texture(target,1);
  let disposed=0;
  first.addEventListener('dispose',()=>disposed++);
  ai.update(target,2,true);
  assert.equal(reads[0],reads[1]);
  assert.equal(first.image.data[0],1);
  await tick();jobs[1]();await tick();
  assert.equal(ai.texture(target,2),first);
  assert.equal(first.image.data[0],2);
  assert.equal(disposed,0);
  ai.update(target,3,true);await tick();
  ai.clear();
  assert.equal(disposed,1);
  ai.update(target,1,true);await tick();
  assert.notEqual(reads[2],reads[3]);
  jobs[3]();await tick();jobs[2]();await tick();
  assert.equal(ai.texture(target,1).image.data[0],4);
  ai.dispose();
});
