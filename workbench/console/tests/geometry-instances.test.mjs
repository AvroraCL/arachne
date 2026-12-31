import test from 'node:test';
import assert from 'node:assert/strict';
import {readGeometryInstances} from '../public/geometry-instance-wire.mjs';
import {geometryNodes,geometryGraph} from '../public/uv-selection-geometry.mjs';

test('packed geometry replies validate the header and complete payload before allocating rows',()=>{
  const reply=Buffer.alloc(1+16+8*(6+10)).subarray(1);
  reply.write('INST0001');
  reply.writeUInt32LE(1,8);
  reply.writeUInt16LE(6,12);
  reply.writeUInt16LE(1,14);
  for(let i=0;i<16;i++)reply.writeDoubleLE(i/8,16+8*i);
  const result=readGeometryInstances(reply,6);
  assert.deepEqual(result,{rows:[[0,.125,.25,.375,.5,.625]],samples:[
    [[.75,.875,1,1.125,1.25,1.375,1.5,1.625,1.75],1.875]
  ]});
  const rejects=(bytes,width=6)=>assert.throws(()=>readGeometryInstances(bytes,width),/长度或格式无效/);
  for(const length of [0,7,15,16,reply.length-1])rejects(reply.subarray(0,length));
  rejects(Buffer.concat([reply,Buffer.alloc(1)]));
  rejects(reply,5);
  reply.writeUInt32LE(0xffffffff,8);rejects(reply);
  reply.writeUInt32LE(1,8);reply.writeUInt16LE(9,14);rejects(reply);
  reply.fill(0);
  assert.equal(result.rows[0][5],.625);
});

test('geometry bridge keeps instance, empty scatter and error reply shapes',()=>{
  assert.deepEqual(geometryNodes({nodes:[{type:'line',count:2,x:250,y:0,z:500}],budget:2}),
    [[0,0,0,0,1],[.25,.5,0,0,1]]);
  const request={op:'scatter',triangles:[[[0,0,0,0,0],[0,0,1,0,1],[1,0,0,1,0]]],
    count:12,seed:4,minDistance:0,field:[{type:'value',value:0}]};
  const {rows,samples}=geometryGraph(request);
  assert.deepEqual(rows,[]);
  assert.equal(samples.length,8);
  assert.ok(samples.every(([row,density])=>row.length===9&&density===0));
  assert.throws(()=>geometryGraph({...request,count:0}),/散布数量/);
  assert.throws(()=>geometryNodes({nodes:[],budget:1}),/几何节点/);
});

test('scatter surfaces reject broken triangles and non-finite UV values',()=>{
  const request={op:'scatter',count:2,seed:4,minDistance:0};
  const a=[0,0,0,0,0],b=[1,0,0,1,0];
  assert.throws(()=>geometryGraph({...request,triangles:[[a,b]]}),/散布/);
  assert.throws(()=>geometryGraph({...request,triangles:[[a,b,[0,0,1,0,Infinity]]]}),/散布/);
  assert.throws(()=>geometryNodes({nodes:[{type:'scatter',seed:4,count:2}],budget:2,triangles:[[a,b,a]]}),
    /散布|几何节点/);
});

test('scatter retains triangle IDs beyond 16 bits and respects instance limits',()=>{
  const a=[0,0,0,0,0],b=[1,0,0,1,0],c=[0,0,1,0,1];
  const triangles=Array(65536).fill([a,b,a]);
  triangles.push([a,b,c]); // Only the final triangle has non-zero area.
  const result=geometryGraph({op:'scatter',triangles,count:4,seed:5,minDistance:0});
  assert.equal(result.rows.length,4);
  assert.deepEqual(result.samples.map(([sample])=>sample[8]),[65536,65536,65536,65536]);
  assert.throws(()=>geometryNodes({nodes:[{type:'line',count:3,x:20,y:0,z:0}],budget:2}),/预算/);
});
