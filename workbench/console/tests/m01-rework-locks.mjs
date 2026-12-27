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

if(process.argv.includes('--cli')){
  const {promisify}=await import('node:util');
  const {execFile}=await import('node:child_process');
  const {arachneCliPath}=await import('../paint-tools.mjs');
  const {restorePaint,editPaint,verifyPaint}=await import('../paint.mjs');
  const {flushProject}=await import('../store.mjs');
  const stack=editPaint(again,{revision:again.revision,operations:[
    {op:'add',kind:'fill',patch:{name:'历史投影',maskEnabled:true,maskBase:.6}}
  ]});
  const stroke=n=>({op:'stroke',target:'mask',id:stack.paint.layers.at(-1).id,stroke:{
    radius:.12,opacity:1,hardness:.9,value:1,stamps:Array.from({length:n},()=>[.30,0,.225,0,0,1])
  }});
  const painted=editPaint(stack,{revision:stack.revision,operations:[stroke(1024),stroke(1)]});
  const origin=commit(sample.id,painted.revision,d=>{
    d.paint.sceneCollections=applySceneCollectionsCommand(d.paint.sceneCollections,{
      action:'setTransformLock',bit:5,value:true,key:hash(d)+':2',
    });
    return d;
  },'锁定 Z 旋转');
  flushProject(origin.id);
  assert.deepEqual(origin.paint.layers.at(-1).maskStrokes[0].bindings,['original']);
  assert.equal(origin.paint.layers.at(-1).maskStrokes[1].surfaceBinding,'original');
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(arachneCliPath(),[...args,'--json'],
    {env:{...process.env,ARACHNE_NODE:process.execPath}})).stdout);
  const input=path.join(tmp.path,'original.arcd'),output=path.join(tmp.path,'result.arcd');
  await cli('project','save','--project',origin.id,'--output',input);
  const source=await fs.readFile(input),name=unpack(await fs.readFile(origin.source.reviewSource)).doc.nodes[2].name;
  const move=(...args)=>cli('part','transform','--archive',input,'--output',output,'--name',name,...args);
  // Arachne's inspector axes are Z-up. CLI translations and pivot axes
  // are glTF Y-up. The lock applies to the parent's local coordinates.
  await assert.rejects(move('--translate','0,0,.004'),/变换轴已锁定/);
  await assert.rejects(move('--pivot',name,'--axis','y','--degrees','15'),/变换轴已锁定/);
  await assert.rejects(cli('part','transform','--project',origin.id,'--name',name,
    '--translate','0,0,.004'),/变换轴已锁定/);
  await assert.rejects(fs.stat(output),{code:'ENOENT'});
  assert.equal(read(origin.id).revision,origin.revision);
  const moved=await move('--translate','0,.004,0');
  assert.equal(moved.verification.paintUnchanged,true);
  assert.equal(moved.lockFrames,undefined);
  const fork=path.join(tmp.path,'material.arcd');
  const changed=await cli('part','material','--archive',output,'--output',fork,
    '--name',name,'--make-unique','--roughness','.27');
  assert.equal(changed.verification.originalPaintAndMasksUnchanged,true);
  const saved=read((await restorePaint(fork,await fs.mkdtemp(path.join(tmp.path,'readback-')))).id);
  await verifyPaint(saved);
  assert.notEqual(hash(saved),hash(origin));
  assert.ok(saved.source.history.includes(hash(origin)));
  for(const stack of [saved.paint,saved.paint.textureSets[changed.derived[0].name]]){
    const strokes=stack.layers.at(-1).maskStrokes;
    assert.deepEqual(strokes[0].bindings,[hash(origin)]);
    assert.equal(strokes[1].surfaceBinding,hash(origin));
  }
  assert.deepEqual(saved.paint.sceneCollections.transformLocks,{[hash(saved)+':1']:1,[hash(saved)+':2']:290});
  assert.deepEqual(await fs.readFile(input),source);
  console.log('PASS M-01 CLI project and archive lock checks, allowed movement and material fork preserve inspector axes');
}
