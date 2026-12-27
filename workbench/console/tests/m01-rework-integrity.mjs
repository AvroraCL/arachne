// Replace one registration file with a valid but different file in an isolated
// M-01 copy. The old base must never be silently accepted as the new baseline.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {unpack,writer} from '../mesh-glb.mjs';

await using tmp=await createTestRun('m01-rework-integrity-');
const doc=await openM01Fixture(tmp.path);
const {read,travel}=await import('../store.mjs');
const {updateProjectGlb}=await import('../model-registration.mjs');
const {reviewSource,baseImage}=doc.source;
const source=await fs.readFile(reviewSource);
const base=await fs.readFile(baseImage);
const input=path.join(tmp.path,'edit.glb');
function move(offset){
  const {doc,bin}=unpack(source);
  doc.nodes[4].translation[0]+=offset;
  return writer(doc,bin).finish();
}
await fs.writeFile(input,move(.001));
const send=async(current=doc)=>updateProjectGlb(current,current.revision,input,await fs.mkdtemp(path.join(tmp.path,'change-')));
const {width,height}=await sharp(base).metadata();
const replacement=await sharp({create:{width,height,channels:3,background:'#710d6c'}}).png().toBuffer();
for(const [file,bytes,reason] of [
  [baseImage,replacement,/底图已改变/],
  [reviewSource,move(.002),/源模型已改变/],
]){
  try{
    await fs.writeFile(file,bytes);
    await assert.rejects(send(),reason);
    assert.deepEqual(read(doc.id),doc);
  }finally{await fs.writeFile(file,file===baseImage?base:source);}
}
const next=await send();
assert.ok((await fs.readFile(next.source.baseImage)).equals(base));
// Once strokes pin this revision the engine must retain its verified snapshot
// and reject a damaged historical file even after a second source refresh.
const {editPaint}=await import('../paint.mjs');
const layer=editPaint(next,{revision:next.revision,operations:[
  {op:'add',kind:'fill',patch:{name:'历史投影',maskEnabled:true,maskBase:.6}},
]});
const painted=editPaint(layer,{revision:layer.revision,operations:[
  {op:'stroke',target:'mask',id:layer.paint.layers.at(-1).id,stroke:{
    radius:.12,opacity:1,hardness:.9,value:1,stamps:Array.from({length:1024},()=>[.30,0,.225,0,0,1]),
  }},
]});
const originalSha=painted.source.files[painted.source.reviewSource];
assert.deepEqual(painted.paint.layers.at(-1).maskStrokes[0].bindings,['original']);
await fs.writeFile(input,move(.003));
const pinned=await send(painted);
function checkPinned(d){
  assert.deepEqual(d.paint.layers.at(-1).maskStrokes[0].bindings,[originalSha]);
  assert.deepEqual(d.source.history,[originalSha]);
}
checkPinned(pinned);
const snapshot=path.join(path.dirname(pinned.source.baseImage),'history',originalSha,'base.png');
assert.ok((await fs.readFile(snapshot)).equals(base));
await fs.writeFile(input,move(.004));
try{
  await fs.writeFile(snapshot,replacement);
  await assert.rejects(send(pinned),/历史投影模型的登记文件已改变/);
  assert.deepEqual(read(doc.id),pinned);
}finally{await fs.writeFile(snapshot,base);}
const third=await send(pinned);
checkPinned(third);
checkPinned(await reopenTransfer(third,tmp.path));
travel(doc.id,third.revision,'undo');
assert.deepEqual(read(doc.id).source,pinned.source);
checkPinned(read(doc.id));
console.log('PASS M-01 registration integrity: 3 revisions, replaced GLB, base and historical image, compressed stroke, archive and undo');
