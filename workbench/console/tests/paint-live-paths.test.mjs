import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPreviewPaths} from '../paint-live-paths.mjs';

const text='a'.repeat(262144);
const stroke=()=>({strokeBlock:text,count:1});
const request=()=>({command:'image-preview',tileCacheBytes:32*1024**2,
  input:{imageDocumentId:'doc',paint:{imageDocuments:{doc:{
    layers:[{kind:'pixel',id:'ink',strokes:[stroke(),stroke()],maskStrokes:[stroke()]}]
  }}}}});
const layer=config=>config.input.paint.imageDocuments.doc.layers[0];

test('a live drawing worker may omit only unchanged compressed pixel samples',()=>{
  const queue=createPreviewPaths(),first=request();
  assert.equal(queue.prepare(first),first);
  queue.reply();
  const changed=request();
  layer(changed).strokes[1].strokeBlock='b'.repeat(text.length);
  layer(changed).strokes.push({erase:true,stamps:[[.3,.4]]});
  const short=queue.prepare(changed);
  assert.equal(short.command,'image-preview-paths');
  assert.equal(layer(short).strokes[0].strokeBlock.sha256,createHash('sha256').update(text).digest('hex'));
  assert.equal(layer(short).strokes[1],layer(changed).strokes[1]);
  assert.equal(layer(short).strokes[2],layer(changed).strokes[2]);
  assert.equal(layer(changed).strokes[0].strokeBlock,text);
  assert.equal(layer(short).maskStrokes,layer(changed).maskStrokes);
  queue.reply();
  layer(changed).strokes[0].strokeBlock='c'.repeat(text.length);
  assert.equal(layer(queue.prepare(changed)).strokes[0].strokeBlock,'c'.repeat(text.length));
  queue.reply();
  queue.prepare({command:'image-cache',tileCacheBytes:0});
  assert.equal(queue.prepare(changed),changed);
  assert.equal(createPreviewPaths().prepare(changed),changed);
});

test('eviction or an older native binary retries the complete input only once',()=>{
  for(const error of ['ARACHNE_NEED_BRUSH_PATHS','unknown variant `image-preview-paths`']){
    const queue=createPreviewPaths(),input=request();
    queue.prepare(input);
    queue.reply();
    assert.equal(queue.prepare(input).command,'image-preview-paths');
    assert.equal(queue.reply(error),input);
    assert.equal(queue.reply(error),undefined);
    assert.equal(queue.prepare(input),input);
  }
});

test('forged references, embedded documents, disabled budgets and unrelated errors stay on the normal path',()=>{
  const queue=createPreviewPaths(),input=request();
  queue.prepare(input);
  queue.reply();
  const invalid=request();
  layer(invalid).strokes.push({strokeBlock:{sha256:'a'.repeat(64)},count:1});
  assert.equal(queue.prepare(invalid),invalid);
  const embedded=request();
  embedded.input.embeddedDocuments={};
  assert.equal(queue.prepare(embedded),embedded);
  assert.equal(queue.prepare(input).command,'image-preview-paths');
  assert.equal(queue.reply('ENOENT'),undefined);
  input.tileCacheBytes=0;
  assert.equal(queue.prepare(input),input);
});
