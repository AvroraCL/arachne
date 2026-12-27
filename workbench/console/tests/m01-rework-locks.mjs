// An ordinary, stable-index source refresh must retain editor state too.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {unpack,writer} from '../mesh-glb.mjs';
import {applySceneCollectionsCommand} from '../public/scene-collections.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';

await using tmp=await createTestRun('m01-rework-locks-');
const sample=await openM01Fixture(tmp.path);
const {commit,read,travel}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
const hash=d=>d.source.files[d.source.reviewSource];
const before=commit(sample.id,sample.revision,d=>{
  for(const [node,bit] of [[1,0],[2,1],[2,8]]){
    d.paint.sceneCollections=applySceneCollectionsCommand(d.paint.sceneCollections,{
      action:'setTransformLock',bit,value:true,key:hash(d)+':'+node,
    });
  }
  return d;
},'锁定物体位置和缩放');
const source=await fs.readFile(before.source.reviewSource);
const file=path.join(tmp.path,'revision.glb');
async function refresh(current,shift){
  const {doc,bin}=unpack(source);
  doc.nodes[4].translation[0]+=shift;
  await fs.writeFile(file,writer(doc,bin).finish());
  return updateProjectGlb(current,current.revision,file,await fs.mkdtemp(path.join(tmp.path,'edit-')));
}
function verify(d){
  const locks=d.paint.sceneCollections.transformLocks;
  assert.equal(locks[hash(d)+':1'],1);
  assert.equal(locks[hash(d)+':2'],258);
  assert.equal(Object.keys(locks).length,2);
  assert.deepEqual(d.paint.layers,before.paint.layers);
}
verify(before);
const first=await refresh(before,.004);
assert.notEqual(hash(first),hash(before));
verify(first);
const next=await refresh(first,.008);
assert.notEqual(hash(next),hash(first));
verify(next);
verify(await reopenTransfer(next,tmp.path));
travel(sample.id,next.revision,'undo');
const back=read(sample.id);
assert.equal(hash(back),hash(first));
verify(back);
travel(sample.id,back.revision,'redo');
const again=read(sample.id);
assert.equal(hash(again),hash(next));
verify(again);
console.log('PASS M-01 direct GLB refresh: two revisions, three axis locks, archive, undo and redo');
