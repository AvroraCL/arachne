import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {boundary,unpack,loadPart,writer,triangles} from '../mesh-glb.mjs';
import {booleanMesh} from '../mesh-boolean.mjs';
import {Matrix4} from 'three';

const cube=()=>execFileSync(paintToolsExecutable(),['primitive-glb','cube','工具测试']);
const edit=(b,op,extra={})=>evaluateMesh(b,{operation:{node:0,primitive:0,...op},...extra});
const read=(b,i=0)=>loadPart(unpack(b),i);
function solids(){
  const {doc,bin}=unpack(cube());
  for(const x of [-1.5,1.5]){
    doc.scenes[0].nodes.push(doc.nodes.length);
    doc.nodes.push({mesh:0,translation:[x,0,0]});
  }
  return writer(doc,bin).finish();
}
function volume(m){
  let v=0;
  for(const f of m.faces.values())for(const [a,b,c] of triangles(f))v+=f[a].p.dot(f[b].p.clone().cross(f[c].p))/6;
  return v;
}
test('collection applies a union of tools once, undoing the modifier restores both tools',async()=>{
  const b=solids();
  for(const [type,want] of [['difference',4],['union',20],['intersection',4]]){
    const op={type,cutter:1,cutters:[1,2]},result=await edit(b,op);
    assert.ok(Math.abs(volume(read(result.bytes))-want)<1e-5);
    assert.deepEqual(unpack(result.bytes).doc.scenes[0].nodes,[0]);
    const reset=await edit(result.bytes,{...op,disabled:true},{index:0});
    assert.deepEqual(unpack(reset.bytes).doc.scenes[0].nodes,[0,1,2]);
  }
  await assert.rejects(edit(b,{type:'difference',cutter:1,cutters:[1,1]}));
});
test('damaged cutter needs explicit approximate repair',async()=>{
  const source=cube(),tool=read(source),matrix=new Matrix4().makeTranslation(1.5,0,0);
  tool.faces.delete(0);
  const run=tolerant=>booleanMesh(read(source),tool,matrix,0,'difference',false,[],tolerant);
  await assert.rejects(run(false));
  await run(true);
});

test('bisect preserves volume and both cut sides, projected silhouette preserves its source',async()=>{
  const {doc,bin}=unpack(cube());
  doc.nodes.push({mesh:0,translation:[0,0,4],scale:[.4,.5,.4]});doc.scenes[0].nodes.push(1);
  const bytes=writer(doc,bin).finish();
  for(const operation of [{type:'bisect',mm:100,axis:'Y'},{type:'knifeProject',axis:'Z',cutter:1}]){
    const result=await edit(bytes,operation),m=read(result.bytes);
    assert.ok(m.faces.size>read(bytes).faces.size);
    assert.equal(boundary([...m.faces.values()]).length,0);
    assert.ok(Math.abs(volume(m)-8)<1e-6);
    assert.equal(read(result.bytes,1).faces.size,read(bytes,1).faces.size);
    assert.ok([...m.faces.values()].flat().every(c=>Number.isFinite(c.uv.x+c.uv.y)));
  }
  await assert.rejects(edit(bytes,{type:'bisect',axis:'X',mm:4000}),/未穿过/);
});

test('adaptive strips add complete rings and symmetric topology to a separate mesh',async()=>{
  const b=cube();
  for(const symmetry of [false,true]){
    const result=await edit(b,{type:'autoQuad',targetFaces:100,curvature:6,symmetry,protect:true});
    const m=read(result.bytes,1);
    assert.ok(Math.abs(m.faces.size-100)<=20,'count '+m.faces.size);
    assert.ok([...m.faces.values()].every(f=>f.length===4));
    assert.equal(boundary([...m.faces.values()]).length,0);
    assert.ok(Math.abs(volume(m)-8)<1e-5);
    assert.equal(read(result.bytes).faces.size,read(b).faces.size);
  }
});
