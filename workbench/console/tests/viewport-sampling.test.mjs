import test from 'node:test';
import assert from 'node:assert/strict';
import {readViewportSampling,updateViewportSampling,viewportConvergence,viewportSamplingDefaults,viewportSamplingKey,viewportSamplingOptions} from '../public/viewport-sampling.mjs';
import {viewportSampleTile,viewportTraceFrame,viewportTracePause,viewportTraceScale} from '../public/uv-selection-geometry.mjs';

test('legacy sampling limits migrate and zero keeps the viewport sample budget open',()=>{
  assert.deepEqual(viewportSamplingOptions({detailSamples:8,adaptive:true}),{...viewportSamplingDefaults,maxSamples:8});
  const options=updateViewportSampling(viewportSamplingDefaults,{maxSamples:0,adaptive:true,noiseThreshold:0,minSamples:0});
  assert.deepEqual(viewportConvergence(options),{threshold:.0625,minimum:8});
  assert.equal(viewportTracePause(4096,0,false),false);
  assert.equal(viewportTracePause(0,0,true),true);
  assert.equal(viewportTracePause(7.75,8,false),false);
  assert.equal(viewportTracePause(8,8,false),true);
  for(const patch of [{minSamples:undefined},{denoiseStart:0},{maxSamples:1.5},{noiseThreshold:Infinity},{other:true},[]]){
    assert.throws(()=>updateViewportSampling(options,patch),/视口采样设置无效/);
  }
});

test('viewport sampling reads an old preference until native renderer settings are saved',()=>{
  const legacyKey='arachne-cycles-viewport-v1';
  const entries=new Map([[legacyKey,JSON.stringify({detailSamples:8})]]);
  const storage={getItem:key=>entries.get(key)??null};
  assert.equal(readViewportSampling(storage).maxSamples,8);
  entries.set(viewportSamplingKey,JSON.stringify({maxSamples:32,denoise:false}));
  assert.equal(readViewportSampling(storage).maxSamples,32);
  assert.equal(readViewportSampling(storage).denoise,false);
  assert.equal(entries.get(legacyKey),JSON.stringify({detailSamples:8}));
});

test('moving, compiling, accumulating and converged images keep their previous dimensions and phases',()=>{
  const frame=(samples,compiling=false,moving=false,converged=false,budget=8)=>
    viewportTraceFrame(samples,compiling,moving,converged,budget,4,960,387,.25);
  assert.equal(viewportTraceScale(.8,2400,1000),.4);
  assert.deepEqual(frame(.75,true),{phase:'loading'});
  assert.deepEqual(frame(.5,false,true),{phase:'navigating',samples:0,resolution:'240 × 96',draft:true,denoised:false});
  assert.deepEqual(frame(4.25),{phase:'sampling',samples:4,resolution:'960 × 387',draft:false,denoised:true});
  assert.equal(frame(8).phase,'ready');
  assert.equal(frame(5,false,false,true,0).phase,'ready');
});

test('adaptive sampling partitions odd and single pixel extents without overlaps',()=>{
  const tiles=Array.from({length:4},(_,i)=>viewportSampleTile(i,7,3,2,2));
  assert.deepEqual(tiles.map(result=>result.rect),[[0,0,3,1],[3,0,4,1],[0,1,3,2],[3,1,4,2]]);
  assert.deepEqual(tiles.map(result=>result.complete),[false,false,false,true]);
  assert.deepEqual(viewportSampleTile(0,1,1,2,2),{rect:[0,0,1,1],complete:true});
  assert.equal(viewportSampleTile(0,0,1,2,2),null);
});
