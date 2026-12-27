import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {denseDrawing,drawingReceipt,mergeDrawingReceipt,thumbnailIdentity} from '../public/drawing-receipt.mjs';

const digest=value=>createHash('sha256').update(value).digest('hex');
function draft(revision=1){
  return {id:'m01',revision,paint:{imageDocuments:{wide:{layers:[
    {id:'ink',strokes:[{count:30,strokeBlock:'a'.repeat(256*1024)}]},
    {id:'wet',maskStrokes:[{count:64,strokeBlock:'b'.repeat(65536)}]}
  ]}}}};
}
test('drawing reply keeps the current mask metadata, newer blocks and retry ledger',async()=>{
  const before=draft(),after=draft(2);
  const [mask,ink]=after.paint.imageDocuments.wide.layers.reverse();
  mask.maskStrokes[0].inverted=true;
  ink.strokes.push({count:1,strokeBlock:'z'.repeat(4096)});
  after.strokeSaveReceipts=[{id:'dot',revision:2}];
  assert.ok(denseDrawing(before.paint.imageDocuments));
  const receipt=drawingReceipt(before,after,digest);
  assert.ok(JSON.stringify(receipt).length<5120);
  const merged=await mergeDrawingReceipt(before,structuredClone(receipt));
  assert.deepEqual(merged,after);
  merged.paint.imageDocuments.wide.layers[0].maskStrokes[0].count=12;
  assert.deepEqual(before,draft());
  assert.equal(mask.maskStrokes[0].count,64);
});

test('a stale document, missing block or same-length change cannot be reused',async()=>{
  const before=draft(),after=draft(2);
  const receipt=drawingReceipt(before,after,digest);
  assert.equal(drawingReceipt(before,draft(3),digest),undefined);
  assert.equal(await mergeDrawingReceipt(draft(0),receipt),undefined);
  const merged=await mergeDrawingReceipt(before,receipt);
  const next=drawingReceipt(merged,draft(3),digest);
  merged.paint.imageDocuments.wide.layers[0].strokes[0].strokeBlock='x'.repeat(256*1024);
  assert.equal(await mergeDrawingReceipt(merged,structuredClone(next)),undefined);
  delete merged.paint.imageDocuments.wide;
  assert.equal(await mergeDrawingReceipt(merged,next),undefined);
  assert.equal(drawingReceipt(before,{...after,paint:{}},digest),undefined);
});

test('thumbnails borrow verified digests without replacing the drawing or hiding a changed block',async()=>{
  const before=draft(),after=draft(2);
  const original=before.paint.imageDocuments.wide.layers[0];
  assert.equal(thumbnailIdentity(original),original);
  const merged=await mergeDrawingReceipt(before,drawingReceipt(before,after,digest));
  const [ink,wet]=merged.paint.imageDocuments.wide.layers;
  ink.strokes.push({rect:[0,0,1,1]});
  const slim=thumbnailIdentity(ink);
  assert.ok(JSON.stringify(slim).length<260);
  assert.deepEqual(slim.strokes[1],ink.strokes[1]);
  assert.deepEqual(slim.strokes[0].strokeBlock,{sha256:digest(ink.strokes[0].strokeBlock)});
  assert.equal(typeof ink.strokes[0].strokeBlock,'string');
  const mask=thumbnailIdentity(wet);
  assert.ok(JSON.stringify(mask).length<260);
  wet.maskStrokes[0].inverted=true;
  assert.notDeepEqual(mask,thumbnailIdentity(wet));
  wet.maskStrokes[0].strokeBlock='z'.repeat(65536);
  assert.equal(thumbnailIdentity(wet),wet);
});
