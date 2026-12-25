import test from 'node:test';
import assert from 'node:assert/strict';
import {applyResourceBudget,selectDevice,resolveBudget} from '../public/resource-budget.mjs';
import {normalizePreferences} from '../public/paint-preferences.mjs';
import {planRenderTextures} from '../public/uv-selection-geometry.mjs';
import {proxyBudget} from '../public/texture-resources.mjs';
import {resourceDevice,previewBudget} from '../resource-device.mjs';

test('defaults scale to device allowance and keep old manual preferences',()=>{
  const prefs=normalizePreferences().studio;
  assert.equal(prefs.budgetMode,'percent');
  const card={vram:12288,budget:10240,ram:16384,free:8000,cores:8};
  const b=resolveBudget(prefs,card);
  assert.deepEqual([b.gpuMiB,b.traceMiB,b.ramMiB,b.threads],[3072,2048,2457,6]);
  const legacy=normalizePreferences({studio:{gpuMiB:768,threads:2}}).studio;
  assert.equal(legacy.budgetMode,'fixed');
  assert.equal(resolveBudget(legacy,card).gpuMiB,768);
  assert.equal(resolveBudget({...legacy,budgetMode:'percent',gpuPercent:40},card).gpuMiB,4096);
  assert.throws(()=>normalizePreferences({studio:{gpuPercent:90}}));
  assert.equal(resolveBudget(prefs,{...card,free:500}).ramMiB,0);
  assert.equal(resolveBudget(prefs,{...card,free:1200}).ramMiB,327);
});
test('multiple adapters use renderer match or conservative fallback',()=>{
  const host={ram:16384,adapters:[{name:'Integrated',vram:128,shared:8192},{name:'Fast',vram:8192}]};
  const budget=name=>resolveBudget({},selectDevice(host,name));
  assert.equal(budget('ANGLE (Fast)').gpuMiB,2457);
  assert.equal(budget('Integrated').gpuMiB,1228);
  assert.equal(budget('').gpuMiB,256);
  assert.equal(budget('SwiftShader').traceMiB,0);
});
test('changing the active policy resizes an existing texture allocator',()=>{
  const size=proxyBudget();
  try{
    applyResourceBudget({budgetMode:'fixed',gpuMiB:32});
    assert.equal(size(4096),1024);
    applyResourceBudget({budgetMode:'fixed',gpuMiB:1024});
    assert.equal(size(4096),4096);
  }finally{applyResourceBudget({});}
});
test('path tracer only uses explicit GPU allowances on hardware',()=>{
  const plan=(budgetMiB,software=false)=>planRenderTextures([[4096,4096],[4096,4096]],
    {width:480,height:480,maxEdge:8192,maxLayers:8,budgetMiB,software});
  assert.ok(plan(256).atlas[0]<plan(2048).atlas[0]);
  assert.deepEqual(plan(256,true),plan(2048,true));
});
test('local memory policy and UI share the Rust resolver',async()=>{
  const device=await resourceDevice();
  assert.ok(device.ram>0&&device.cores>=1&&Array.isArray(device.adapters));
  const studio={threadPercent:50};
  assert.equal(previewBudget(studio).threads,resolveBudget(studio,device).threads);
});
