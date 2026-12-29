import test from 'node:test';
import assert from 'node:assert/strict';
import {packSelection,unpackSelection,uvEditPicks,unpackEditSelection,remapPeerSelection,sameEditOwners,updateHiddenEditOwners} from '../public/model-selection-history.mjs';

test('dense UV picks survive history beyond 64k and preserve the active ID',()=>{
  const ids=Array.from({length:100000},(_,i)=>i+200);
  ids.push(9,7,6);
  const saved=packSelection(ids);
  assert.equal(saved.runs.byteLength,32);
  assert.deepEqual(unpackSelection(saved),Uint32Array.from(ids));
});

test('model pick runs stop at mesh, kind, non-adjacent ID and edge endpoint changes',()=>{
  const rows=new Uint32Array(4*88736);
  for(let i=0;i<rows.length/4;i++)rows.set([i<30000?0:1,i<60000?2:1,i,i<70000?0:3],i*4);
  const saved=packSelection(rows,4);
  assert.equal(saved.runs.byteLength,80);
  assert.deepEqual(unpackSelection(saved),rows);
  const sparse=Uint32Array.of(1,2,0xffffffff,0,1,2,0,0,1,2,7,0);
  assert.equal(unpackSelection(packSelection(sparse,4)),sparse);
  assert.deepEqual(unpackSelection(packSelection([70000,1,50000])),Uint32Array.of(70000,1,50000));
  assert.equal(packSelection(null,4),null);
});

test('edit visibility restores only prior owners and forgets locks, including inherited locks',()=>{
  const a={},b={},other={},hidden=new Set(),visible=new Set([a,b,other]),locked=new Set();
  const update=selected=>updateHiddenEditOwners(hidden,selected,node=>!locked.has(node),node=>visible.has(node));
  visible.clear();
  assert.deepEqual(update([a,b]),{removed:true,shown:[]});
  assert.deepEqual(hidden,new Set([a,b]));
  locked.add(b);visible.add(other);
  assert.deepEqual(update([]),{removed:false,shown:[]});
  visible.add(a);visible.add(b);locked.clear();
  assert.deepEqual(update([]),{removed:false,shown:[a]});
  assert.equal(hidden.size,0);
});

test('mixed owner history restores only enabled modes across dense runs and sparse edge pairs',()=>{
  const dense=new Uint32Array(4*100000);
  for(let i=0;i<100000;i++)dense.set([4,i<20000?0:i<96000?2:3,i,0],i*4);
  const saved=packSelection(dense,4);
  assert.equal(saved.runs.byteLength,60);
  assert.equal(unpackEditSelection(saved,new Set(['edge'])),null);
  assert.deepEqual(unpackEditSelection(saved,new Set(['face'])),dense.subarray(4*20000));
  assert.deepEqual(unpackEditSelection(saved,new Set(['vertex','face'])),dense);
  const sparse=Uint32Array.of(0,1,8,2,0,2,1,0,0,1,9,7);
  const picks=packSelection(sparse,4);
  assert.deepEqual(unpackEditSelection(picks,new Set(['edge'])),Uint32Array.of(0,1,8,2,0,1,9,7));
  assert.deepEqual(unpackEditSelection(picks,new Set(['edge','face'])),sparse);
});

test('edit membership rejects missing, reordered, reparented or renamed scene objects',()=>{
  const original=[{id:0,label:'Body',parentId:null},{id:1,label:'Cover',parentId:0}];
  assert.equal(sameEditOwners(original,structuredClone(original)),true);
  assert.equal(sameEditOwners(original,original.slice(1)),false);
  assert.equal(sameEditOwners(original,original.toReversed()),false);
  for(const changed of [{label:'Lens'},{parentId:null},{id:2}]){
    assert.equal(sameEditOwners(original,[original[0],{...original[1],...changed}]),false);
  }
});

test('hidden peers can move slots but never reuse picks on matching counts with changed topology',()=>{
  const part={mesh:4,vertices:[4,6,8],polygons:[7],indices:Uint16Array.of(0,1,2)};
  const next={...structuredClone(part),mesh:5};
  const sparse=Uint32Array.of(4,2,7,0);
  assert.deepEqual(remapPeerSelection(sparse,[part],[next]),Uint32Array.of(5,2,7,0));
  assert.equal(sparse[0],4);
  const dense=packSelection([4,0,0,0,4,0,1,0,4,0,2,0],4);
  const moved=remapPeerSelection(dense,[part],[next]);
  assert.deepEqual(unpackSelection(moved),Uint32Array.of(5,0,0,0,5,0,1,0,5,0,2,0));
  assert.equal(dense.runs[0],4);
  for(const change of [{vertices:[4,8,6]},{polygons:[2]},{indices:Uint16Array.of(1,0,2)},{vertices:null}]){
    assert.equal(remapPeerSelection(sparse,[part],[{...next,...change}]),null);
  }
  assert.equal(remapPeerSelection(sparse,[part],[]),null);
  assert.equal(remapPeerSelection(sparse,[next],[part]),null);
});

test('confirmed UV writes track original mesh corners through a row split or reorder',()=>{
  const meshes=ids=>[{geometry:{index:{array:Uint32Array.from(ids)},attributes:{position:{count:Math.max(...ids)+1}}}}];
  const before=meshes([2,0,1,2,3,0]),after=meshes([4,1,0,2,3,1]);
  const rows=Uint32Array.of(0,0,2,0, 0,1,0,1, 0,2,4,0, 0,3,1,0);
  const corners=uvEditPicks(rows,before,true);
  assert.deepEqual(unpackSelection(uvEditPicks(corners,after,false)),Uint32Array.of(0,0,4,0, 0,1,1,0, 0,2,4,0, 0,3,1,0));
  assert.deepEqual(unpackSelection(uvEditPicks(corners,before,false)),rows);
  assert.equal(uvEditPicks(rows,[],true),null);
  const faces=packSelection([0,2,1,0,0,2,2,0,0,2,3,0],4);
  assert.equal(uvEditPicks(faces,before,true),faces);
});
