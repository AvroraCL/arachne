import test from 'node:test';
import assert from 'node:assert/strict';
import {capacity,capacityFor,modelUploadLimit} from '../public/uv-selection-geometry.mjs';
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
