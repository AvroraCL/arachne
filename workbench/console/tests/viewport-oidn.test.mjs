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
  ai.finish(target,8);
  ai.finish(target,8);
  await tick();
  assert.equal(frames.length,1);
  ai.clear();
  assert.ok(frames[0].signal.aborted);
  ai.finish(target,8);
  await tick();
  frames[1].resolve(2);
  await tick();
  frames[0].resolve(1);
  await tick();
  assert.equal(refresh,1);
  assert.deepEqual([...ai.texture(target,8).image.data],[2,0,0,1,0,0,1,.25]);
  assert.equal(ai.texture(target,9),undefined);
  ai.dispose();
  await tick();
  assert.equal(disposed,1);
});
