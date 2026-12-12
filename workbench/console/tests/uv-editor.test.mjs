import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {uvMeshTopology} from '../public/uv-selection-geometry.mjs';
import {uvTopology,pickUV,uvTransform,uvBounds} from '../public/uv-topology.mjs';
import {readUVLayout} from '../mesh-uv.mjs';
import {unpack,writer} from '../mesh-glb.mjs';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';

const cube=()=>execFileSync(paintToolsExecutable(),['primitive-glb','cube','盒子']);
function fixture(){
  const uv=[[0,0],[1,0],[1,1],[0,0],[1,1],[0,1],[1,1],[.5,.25],[.5,.5]];
  const data=uvMeshTopology({positions:uv.map(p=>[...p,0]),uv,indices:uv.map((_,i)=>i)});
  return {...data,node:0,primitive:0,faces:[0,0,1]};
}
test('UV islands span duplicated rows, stay separate at point contacts and preserve authored quads',()=>{
  const part=fixture(),mesh=uvTopology([part]);
  assert.deepEqual(part.rows,[0,1,2,0,2,3,2,4,5]);
  assert.deepEqual(mesh.groups.map(g=>g.length),[6,7,2,2]);
  assert.equal(pickUV(mesh,3,[.3,.7],.01),0);
  assert.equal(pickUV(mesh,2,[.6,.55],.01),1);
  assert.equal(pickUV(mesh,1,[.3,.3],.01),-1);
  assert.equal(pickUV(mesh,0,[0,0],.01),0);
  assert.equal(pickUV(mesh,3,[-1,-1],.01),-1);
});
test('transforms preview from the starting state, restore on cancel and reject out-of-range UVs',()=>{
  const mesh=uvTopology([fixture()]),original=structuredClone(mesh.points);
  const tx=uvTransform(mesh,[0,1,2,3]);
  assert.equal(tx.preview([1,0]),false);
  assert.equal(tx.preview([0,0],Math.PI/2,.5),true);
  assert.deepEqual(uvBounds(mesh.points,[0,1,2,3]),{center:[.5,.5],width:.5,height:.5});
  assert.equal(tx.changes()[0].points.length,4);
  tx.restore();assert.deepEqual(mesh.points,original);assert.deepEqual(tx.changes(),[]);
});
function operation(file){
  const material=file.doc.materials[0].name;
  return {type:'uvEdit',material,changes:[{node:0,primitive:0,points:[[0,.315,.465]]}]};
}
test('write changes only on the selected instance, keeping position, normal and index data',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes.push({mesh:0,name:'副本'});doc.scenes[0].nodes.push(1);
  const bytes=writer(doc,bin).finish(),before=unpack(bytes),op=operation(before);
  const after=unpack((await evaluateMesh(bytes,{operation:op})).bytes);
  const [a,b]=after.doc.nodes.map(n=>after.doc.meshes[n.mesh].primitives[0]);
  assert.deepEqual(b,before.doc.meshes[0].primitives[0]);
  assert.equal(a.attributes.POSITION,b.attributes.POSITION);
  assert.equal(a.attributes.NORMAL,b.attributes.NORMAL);
  assert.equal(a.indices,b.indices);
  assert.notEqual(a.attributes.TEXCOORD_0,b.attributes.TEXCOORD_0);
  assert.deepEqual(after.bin.subarray(0,bin.length),bin);
  const {layout}=readUVLayout(after,op.material);
  assert.deepEqual(layout[0].vertices[0],[Math.fround(.315),Math.fround(.465)]);
  assert.deepEqual(layout[1].vertices,readUVLayout(before,op.material).layout[1].vertices);
  op.changes[0].points[0][1]=2;
  await assert.rejects(evaluateMesh(bytes,{operation:op}),/贴图范围/);
});
test('UV changes on a model with inset history survive a subsequent stack replay',async()=>{
  const inset={node:0,type:'inset',mm:150,triangles:[0]};
  const {bytes}=await evaluateMesh(cube(),{operation:inset});
  const op=operation(unpack(bytes));
  const changed=await evaluateMesh(bytes,{operation:op});
  assert.deepEqual(meshHistory(changed.bytes),meshHistory(bytes));
  const again=await evaluateMesh(changed.bytes,{operation:inset,index:0});
  assert.deepEqual(readUVLayout(unpack(again.bytes),op.material).layout[0].vertices[0],[Math.fround(.315),Math.fround(.465)]);
});
