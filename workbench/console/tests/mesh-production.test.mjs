import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {evaluateMesh,meshHistory,modelRecipe} from '../hard-surface.mjs';
import {readUVLayout} from '../mesh-uv.mjs';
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

const stack=async(b,action,index,to,baked)=> (await evaluateMesh(b,{stack:{node:0,index,action,to}},baked)).bytes;
const arrayOp={type:'array',axis:'X',mm:3000,count:2};
test('dragging and stepping over a foreign row reorder only the local slots',async()=>{
  const a=(await edit(solids(),arrayOp)).bytes;
  const b=(await edit(a,{node:1,type:'weightedNormals'})).bytes;
  const c=(await edit(b,{type:'weightedNormals'})).bytes;
  for(const moved of [await stack(c,'move',2,0),(await edit(c,{type:'weightedNormals'},{index:2,move:-1})).bytes]){
    assert.deepEqual(meshHistory(moved).map(s=>[s.node,s.type]),[[0,'weightedNormals'],[1,'weightedNormals'],[0,'array']]);
    assert.deepEqual(meshHistory(moved)[1],meshHistory(b)[1]);
    assert.deepEqual(meshHistory(await stack(moved,'move',0,2)).map(s=>s.type),meshHistory(c).map(s=>s.type));
  }
  await assert.rejects(stack(c,'move',0,1),/跨越/);
  const dependent=(await edit(a,{node:1,type:'difference',cutter:0})).bytes;
  for(const action of ['apply','duplicate'])await assert.rejects(stack(dependent,action,0),/依赖/);
});
test('foreign transforms and UV edits remain attached to their own history boundaries',async()=>{
  const a=(await edit(solids(),arrayOp)).bytes;
  const matrix=new Matrix4().makeTranslation(5,2,0).toArray();
  function translated(node){
    const {doc,bin}=unpack(a);
    delete doc.nodes[node].translation;
    doc.nodes[node].matrix=matrix;
    return writer(doc,bin).finish();
  }
  const live=translated(1);
  const b=(await evaluateMesh(a,{operation:{node:1,primitive:0,type:'weightedNormals'}},live)).bytes;
  const material=unpack(a).doc.materials[0].name;
  const uv=(await evaluateMesh(a,{operation:{type:'uvEdit',material,changes:[{node:1,primitive:0,points:[[0,.25,.25]]}]}})).bytes;
  for(const [action,at] of [['duplicate',2],['apply',0]]){
    const changed=unpack(await stack(b,action,0));
    assert.equal(modelRecipe(changed).frames[0].at,at);
    assert.deepEqual(changed.doc.nodes[1].matrix,matrix);
    assert.deepEqual(unpack(await stack(a,action,0,undefined,live)).doc.nodes[1].matrix,matrix);
    const result=readUVLayout(unpack(await stack(uv,action,0)),material);
    assert.deepEqual(result.layout.find(v=>v.node===1).vertices[0],[.25,.25]);
    assert.deepEqual(unpack(await stack(a,action,0,undefined,translated(0))).doc.nodes[0].matrix,matrix);
    await assert.rejects(evaluateMesh(uv,{stack:{node:1,index:0,action}}),/记录/);
  }
  const changed=await evaluateMesh(a,{operation:{...arrayOp,node:0,count:3},index:0},live);
  assert.deepEqual(unpack(changed.bytes).doc.nodes[1].matrix,matrix);
  assert.equal(meshHistory(changed.bytes)[0].count,3);
});
test('applying a stack retains scale-dependent spacing and protects indexed UV edits',async()=>{
  const a=(await edit(solids(),{type:'weightedNormals'})).bytes;
  const {doc,bin}=unpack(a);
  const matrix=new Matrix4().makeScale(2,1,1).setPosition(3,2,1).toArray();
  doc.nodes[0].matrix=matrix;
  const b=(await evaluateMesh(a,{operation:{node:0,primitive:0,...arrayOp}},writer(doc,bin).finish())).bytes;
  const baked=await stack(b,'apply',1);
  assert.deepEqual(unpack(baked).doc.nodes[0].matrix,matrix);
  const coords=bytes=>Array.from(read(bytes).faces.values(),face=>face.map(c=>c.p.toArray()));
  assert.deepEqual(coords(baked),coords(b));
  const material=unpack(a).doc.materials[0].name;
  const uv=(await evaluateMesh(a,{operation:{type:'uvEdit',material,changes:[{node:0,primitive:0,points:[[0,.2,.3]]}]}})).bytes;
  for(const action of ['duplicate','apply']){
    const result=readUVLayout(unpack(await stack(uv,action,0)),material);
    const [u,v]=result.layout.find(p=>p.node===0).vertices[0];
    assert.ok(Math.abs(u-.2)<1e-6&&Math.abs(v-.3)<1e-6);
  }
});
test('linked stacks propagate parameters, detach, reorder and bake actual mesh prefixes',async()=>{
  const array={type:'array',axis:'X',mm:3000,count:2};
  const first=(await edit(solids(),array)).bytes;
  const shared=await stack(first,'link',0,1);
  const changed=(await edit(shared,{...array,count:3},{index:0})).bytes;
  assert.deepEqual(meshHistory(changed).map(s=>s.count),[3,3]);
  assert.equal(read(changed,1).faces.size,3*read(changed,2).faces.size);
  const detached=await stack(changed,'unlink',0);
  const independent=(await edit(detached,array,{index:0})).bytes;
  assert.deepEqual(meshHistory(independent).map(s=>s.count),[2,3]);
  const partial=await stack(independent,'apply',0);
  assert.equal(meshHistory(partial)[0].node,1);
  assert.equal(read(partial).faces.size,read(independent).faces.size);
  assert.equal(read(partial,1).faces.size,read(independent,1).faces.size);
  const twice=await stack(first,'duplicate',0);
  assert.equal(read(twice).faces.size,read(first).faces.size*2);
  const tail=(await edit(twice,{type:'weightedNormals'})).bytes;
  const moved=await stack(tail,'move',2,0);
  assert.equal(meshHistory(moved)[0].type,'weightedNormals');
  const baked=await stack(moved,'apply',2);
  assert.deepEqual(meshHistory(baked),[]);
  assert.equal(read(baked).faces.size,read(twice).faces.size);
  await assert.rejects(stack(shared,'move',0,1),/跨越/);
});

test('a folded single shell can opt into winding repair',async()=>{
  const source=cube(),matrix=new Matrix4().makeTranslation(1.5,0,0);
  const tool=read(source),moving=new Set();
  for(const f of tool.faces.values())for(const c of f)
    if(c.p.x>0&&c.p.y>0&&c.p.z>0)moving.add(c.p);
  for(const p of moving)p.set(.3,-1.7,.4);
  const run=tolerant=>booleanMesh(read(source),tool,matrix,0,'difference',false,[],tolerant);
  await assert.rejects(run(false),/自交/);
  await run(true);
});

test('applying a child array borrows the ancestor scale at its step without moving sibling modifiers',async()=>{
  const {doc,bin}=unpack(solids());
  doc.nodes.push({name:'Branch',children:[0,1]},{name:'Parent',children:[3]});
  doc.scenes[0].nodes=[4,2];
  const first=await edit(writer(doc,bin).finish(),{...arrayOp,node:1,mm:5000});
  const live=unpack(first.bytes),matrix=new Matrix4().makeScale(-2,1,1).setPosition(3,2,1).toArray();
  live.doc.nodes[4].matrix=matrix;
  const changed=await evaluateMesh(first.bytes,{operation:{...arrayOp,node:0}},writer(live.doc,live.bin).finish());
  const baked=await stack(changed.bytes,'apply',1);
  const coords=(bytes,node)=>Array.from(read(bytes,node).faces.values(),face=>face.map(c=>c.p.toArray()));
  for(const node of [0,1])assert.deepEqual(coords(baked,node),coords(changed.bytes,node));
  assert.deepEqual(unpack(baked).doc.nodes[4].matrix,matrix);
  const history=modelRecipe(unpack(baked));
  assert.equal(history.steps.length,1);
  assert.equal(history.frames[0].at,1);
  assert.equal(history.base.doc.nodes[4].matrix,undefined);
  const replay=await edit(baked,{node:1,type:'weightedNormals'});
  for(const node of [0,1])assert.deepEqual(coords(replay.bytes,node),coords(changed.bytes,node));
  const last=await evaluateMesh(baked,{stack:{node:1,action:'apply',index:0}});
  assert.deepEqual(unpack(last.bytes).doc.nodes[4].matrix,matrix);
  for(const node of [0,1])assert.deepEqual(coords(last.bytes,node),coords(changed.bytes,node));
});
