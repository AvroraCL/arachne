import assert from 'node:assert/strict';
import test from 'node:test';
import {drawingBoardPlan,rememberBoardGuide,boardGuide,openWithWire,openingWire} from '../public/uv-drawing-board.mjs';
import {imageDocumentOperation,imageDocumentLimit} from '../public/image-documents.mjs';
import {guideSource} from '../public/image-uv-guide.mjs';

const target={slot:'Tile',set:1,page:1012,size:[8192,2048]};
test('UV boards use regular image commands, exact rectangular dimensions and no material edits',()=>{
  const doc={id:'A',source:{material:'Paint',format:'glb'},paint:{layers:[],assets:{},workingColorSpace:'display-p3'}};
  const {operations,documentId}=drawingBoardPlan(doc,target);
  for(const op of operations)imageDocumentOperation(doc.paint,op);
  const image=doc.paint.imageDocuments[documentId];
  assert.equal(image.name,'Tile UV 2  1012');
  assert.deepEqual([image.width,image.height],[8192,2048]);
  assert.equal(image.colorSpace,doc.paint.workingColorSpace);
  assert.equal(image.layers.length,1);
  assert.equal(image.layers[0].kind,'pixel');
  assert.equal(image.uvReference,undefined);
  assert.deepEqual(doc.paint.layers,[]);
  const scope=JSON.stringify([doc.id,documentId]);
  rememberBoardGuide(scope,{...target,material:target.slot,current:true,outline:true,enabled:true});
  const source=guideSource(doc,documentId,boardGuide(scope));
  assert.equal(source.name,target.slot);
  assert.equal(source.set,target.set);
  assert.equal(source.page,target.page);
  assert.equal(source.outline,true);
  assert.equal(boardGuide(JSON.stringify(['other',documentId])),null);
});

test('UV board limits reject invalid sizes and preserve long slot names without splitting Unicode',()=>{
  const doc={paint:{layers:[],assets:{}}};
  const slot='材质 🐳'.repeat(100);
  const first=drawingBoardPlan(doc,{...target,slot});
  for(const op of first.operations)imageDocumentOperation(doc.paint,op);
  const second=drawingBoardPlan(doc,{...target,slot});
  for(const op of second.operations)imageDocumentOperation(doc.paint,op);
  const names=Object.values(doc.paint.imageDocuments).map(raw=>raw.name);
  assert.equal(new Set(names).size,2);
  assert.ok(names.every(n=>n.length<=100&&n.isWellFormed()&&n.includes('UV 2  1012')));
  assert.throws(()=>drawingBoardPlan(doc,{...target,size:[8193,2048]}),/8192/);
  for(let i=2;i<imageDocumentLimit;i++)doc.paint.imageDocuments[i]={};
  assert.throws(()=>drawingBoardPlan(doc,target),/最多/);
});

test('the editor lends its wire only while opening that exact new board',()=>{
  const doc={id:'A',revision:12,source:{material:'Paint',format:'glb'},paint:{layers:[],assets:{}}};
  const {operations,documentId}=drawingBoardPlan(doc,target);
  for(const op of operations)imageDocumentOperation(doc.paint,op);
  const scope=JSON.stringify([doc.id,documentId]);
  const board=doc.paint.imageDocuments[documentId];
  const source=guideSource(doc,documentId,{...target,scope,material:target.slot,current:true});
  const wire={...target,id:'A',revision:12,documentId,lines:[{}]};
  assert.equal(openingWire(source),undefined);
  openWithWire(board,wire,()=>{
    assert.equal(openingWire(source),wire);
    for(const stale of [{id:'B'},{revision:13},{documentId:'other'},{current:false},{set:0},
      {page:1001},{name:'Paint'},{size:[8192,1024]},{doc:structuredClone(doc)}])
      assert.equal(openingWire({...source,...stale}),undefined);
  });
  assert.equal(openingWire(source),undefined);
  assert.throws(()=>openWithWire(board,wire,()=>{throw Error('interrupted');}),/interrupted/);
  assert.equal(openingWire(source),undefined);
});
