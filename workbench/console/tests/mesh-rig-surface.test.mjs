import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {evaluateMesh} from '../hard-surface.mjs';
import {unpack,rows,writer} from '../mesh-glb.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {rigBindings,applyRigBindings} from '../mesh-rig-bindings.mjs';

function fixture(robot){
  const path='registration/model.glb';
  const bytes=robot?Buffer.from(unzipSync(readFileSync(new URL('../../../examples/m01/M-01.arcd',import.meta.url)),
    {filter:f=>f.name===path})[path]):execFileSync(paintToolsExecutable(),['primitive-glb','cube','主体']);
  const {doc,bin}=unpack(bytes),out=writer(doc,bin);
  const node=robot?doc.nodes.findIndex(n=>n.name==='Dorsal'):0,obj=doc.nodes[node];
  const add=value=>{doc.scenes[doc.scene??0].nodes.push(doc.nodes.length);return doc.nodes.push(value)-1;};
  const cutter=add({mesh:obj.mesh,name:'刀具',translation:[1.5,0,0]});
  obj.skin=0;doc.skins=[{joints:[add({name:'A'}),add({name:'B'})]}];
  const mesh=structuredClone(doc.meshes[obj.mesh]);
  obj.mesh=doc.meshes.push(mesh)-1;mesh.weights=[.3];
  const p=mesh.primitives[0],n=doc.accessors[p.attributes.POSITION].count;
  const stream=(v,t)=>out.attribute(Array(n).fill(v).flat(),'VEC'+v.length,t);
  p.attributes.JOINTS_0=stream([0,1,0,0],5123);
  p.attributes.WEIGHTS_0=stream([.75,.25,0,0],5126);
  p.targets=[{POSITION:stream([.1,0,0],5126)}];
  return {bytes:out.finish(),node,cutter,name:obj.name,n};
}
for(const type of ['difference','intersection','union','mirror','voxel','dynamic'])test('绑定与形态键 '+type,async()=>{
  const {bytes,node,cutter,name,n}=fixture(['mirror','voxel','dynamic'].includes(type));
  const operation={node,primitive:0,type,...(type==='mirror'?{axis:'X',mm:0}:type==='voxel'?{count:12}:
    type==='dynamic'?{vertices:[0],positions:[0,0,0],mm:1}:{cutter})};
  const result=await evaluateMesh(bytes,{operation}),file=unpack(result.bytes),{doc}=file;
  const target=doc.nodes[type==='voxel'?result.selection.node:node];
  assert.equal(target.skin,0);
  const mesh=doc.meshes[target.mesh],p=mesh.primitives[0];
  assert.deepEqual(mesh.weights,[.3]);
  const w=rows(file,p.attributes.WEIGHTS_0,'VEC4'),d=rows(file,p.targets[0].POSITION,'VEC3');
  assert.ok(w.length>0&&w.length===d.length);
  assert.ok(w.every(v=>Math.abs(v.reduce((x,y)=>x+y)-1)<1e-5&&v[0]===.75));
  assert.ok(d.every(v=>Math.abs(Math.abs(v[0])-.1)<1e-6));
  if(type==='mirror')return assert.ok(d.some(v=>v[0]<0));
  const values=v=>Object.fromEntries(Array.from({length:n},(_,i)=>[i,v]));
  const bone={object:name,weight:0,weights:values(.4)};
  const clip={bones:[bone],shapes:[{id:'up',object:name,deltas:values([0,.3,0])}]};
  const [plan]=rigBindings(bytes,result.bytes,{operation},result.steps,[name]);
  applyRigBindings(clip,plan);
  const weights=type==='voxel'?bone.bindings[target.name].weights:bone.weights;
  assert.equal(Object.keys(weights).length,w.length);
  assert.ok(Object.values(weights).every(v=>Math.abs(v-.4)<1e-6));
  assert.equal(clip.shapes.at(-1).object,target.name);
  assert.equal(Object.keys(clip.shapes.at(-1).deltas).length,w.length);
  if(type==='voxel')assert.deepEqual(bone.weights,values(.4));
});
