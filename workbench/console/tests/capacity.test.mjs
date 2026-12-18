import test from 'node:test';
import assert from 'node:assert/strict';
import {capacity,capacityFor,modelUploadLimit,applyCapacity,recommendedCapacity} from '../public/uv-selection-geometry.mjs';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {rows} from '../mesh-glb.mjs';

test('Rust 容量策略按物理内存扩展，网格另受进程堆约束，查询不改变当前配置',()=>{
  const low=capacityFor(4096),high=capacityFor(32768,8192);
  assert.equal(low.faces,250000);
  assert.equal(low.modelBytes,128*1024**2);
  assert.equal(high.modelBytes,1024**3);
  assert.equal(high.faces,2000000);
  assert.equal(capacityFor(32768,1024).faces,low.faces);
  assert.equal(high.archiveMiB,low.archiveMiB);
  assert.equal(modelUploadLimit(),capacity.modelBytes);
});

test('物理烘焙容量随内存和堆预算增长，保留手动上限',()=>{
  const normal=capacityFor(24576,4096);
  assert.ok(normal.keys>=216265);
  assert.ok(capacityFor(8192,4096).keys<normal.keys);
  assert.equal(capacityFor(24576,1024).keys,65536);
  const before=capacity;
  try{
    applyCapacity({limitKeys:23456});
    assert.equal(capacity.keys,23456);
  }finally{applyCapacity({});}
  assert.equal(capacity.keys,before.keys);
});

test('三角索引可超过 200 万条，仍检查缓冲区边界',()=>{
  const bin=Buffer.alloc(2000001);
  bin[2000000]=7;
  const doc={accessors:[{bufferView:0,componentType:5121,count:bin.length,type:'SCALAR'}],bufferViews:[{buffer:0}]};
  assert.equal(rows({doc,bin},0,'SCALAR',true).at(-1),7);
  assert.throws(()=>rows({doc,bin:bin.subarray(1)},0,'SCALAR',true),/缓冲区/);
});

test('第 101 步仍保留可编辑操作栈',async()=>{
  let bytes=await primitiveGlb('cube');
  for(let i=1;i<=101;i++)({bytes}=await evaluateMesh(bytes,{operation:{type:'addPrimitive',shape:'plane',position:[i,0,0]}}));
  const steps=meshHistory(bytes);
  assert.equal(steps.length,101);
  assert.deepEqual(steps[0].position,[1,0,0]);
  assert.deepEqual(steps.at(-1).position,[101,0,0]);
});

import {checkProjectGrowth} from '../public/project-capacity.mjs';
import {applyProjectRender} from '../public/paint-delivery-options.mjs';
import {checkRenderLighting,presetRenderLights,renderLightingDefaults} from '../public/render-lighting.mjs';
import {compileMaterialGraph,defaultMaterialGraph} from '../public/material-graph.mjs';

test('容量限制只阻止继续增加，较小设备仍可读取、修改和精简原工程',()=>{
  const low=capacityFor(4096),high=capacityFor(24576);
  const paint={layers:Array(129),imageDocuments:{pic:{layers:Array(65)}}};
  assert.doesNotThrow(()=>checkProjectGrowth({},paint,high));
  assert.throws(()=>checkProjectGrowth({},paint,low),/材质图层/);
  assert.throws(()=>checkProjectGrowth({layers:paint.layers},paint,low),/图像图层/);
  assert.doesNotThrow(()=>checkProjectGrowth(paint,{...paint,layers:Array(128)},low));
  assert.throws(()=>checkProjectGrowth(paint,{...paint,layers:Array(130)},low),/130/);
});

test('能读回超过旧上限的灯光、材质节点、骨骼与关键帧',()=>{
  const graph=defaultMaterialGraph();
  for(let i=0;i<50;i++)graph.nodes.push({...graph.nodes[0],id:'extra'+i});
  assert.ok(compileMaterialGraph(graph));
  const [key]=presetRenderLights('studio');
  const lights=Array.from({length:9},(_,i)=>({...key,id:'light'+i}));
  assert.equal(checkRenderLighting({...renderLightingDefaults,preset:'custom',lights}).lights.length,9);
  const bones=Array.from({length:257},(_,i)=>({id:'B'+i,name:'Arm'+i,object:'obj'+i,head:[0,0,0],tail:[1,0,0],weight:1}));
  const keys=Array.from({length:8193},(_,i)=>({frame:i+1,values:[0,0,0,0,0,0],interpolation:'linear'}));
  const paint={};
  applyProjectRender(paint,{op:'animation',clip:{bones,start:1,end:8200,fps:24,tracks:[{kind:'bone',target:'B0',keys}]}});
  const saved=JSON.parse(JSON.stringify(paint));
  assert.equal(saved.animation.bones.length,257);
  assert.equal(saved.animation.tracks[0].keys.length,8193);
  assert.throws(()=>checkProjectGrowth({},saved,capacityFor(4096)),/骨骼/);
  assert.doesNotThrow(()=>checkProjectGrowth({},saved,capacityFor(16384)));
});

import {renderWatchdog} from '../path-trace-render.mjs';
test('渲染有进展时可持续超过 30 分钟，重复计数不续期',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const minute=60000;
  let expired=false;
  const guard=renderWatchdog(()=>expired=true);
  for(let i=1;i<=5;i++){
    t.mock.timers.tick(20*minute);
    guard.sample(i);
    assert.equal(expired,false);
  }
  t.mock.timers.tick(20*minute);
  guard.sample(5);
  t.mock.timers.tick(10*minute);
  assert.equal(expired,true);
  guard.stop();
});

test('逐项覆盖与自动推荐独立，超出解析范围不能绕过检查',()=>{
  try {
    applyCapacity({limitTriangles:32000000,limitModelMiB:1600,limitFaces:3100000,limitSteps:9999,limitKeys:250000});
    assert.equal(capacity.steps,9999);
    assert.equal(capacity.keys,250000);
    assert.equal(capacity.faces,3100000);
    assert.equal(capacity.triangles,32000000);
    assert.equal(capacity.lights,recommendedCapacity.lights);
    assert.equal(capacityFor(4096).triangles,1000000);
    assert.equal(modelUploadLimit(),1600*1024**2);
    applyCapacity({limitModelMiB:2147483647,limitTriangles:-1,limitSteps:2.5});
    assert.deepEqual(capacity,recommendedCapacity);
  } finally { applyCapacity(); }
});
