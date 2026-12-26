import assert from 'node:assert/strict';
import test from 'node:test';
import {planBoards} from '../drawing-board-archive.mjs';
import {boardExportPlan,requestBoardArchive} from '../public/drawing-board-export.mjs';
import {drawingCompStatus,imageDocumentOperation} from '../public/image-documents.mjs';

const boards=['台/词','台:词','CON','a','A','a (2)','e\u0301','é','𠮷'.repeat(92)].map((name,i)=>({name,documentId:String(i)}));
test('board ZIP names survive path separators, device names, Unicode and case-insensitive extraction',()=>{
  const names=boardExportPlan(boards).map(i=>i.filename);
  assert.deepEqual(names.slice(0,5),['台_词.png','台_词 (2).png','_CON.png','a.png','A (2).png']);
  assert.equal(new Set(names.map(n=>n.toUpperCase())).size,names.length);
  assert.ok(names.every(n=>Buffer.byteLength(n)<=255));
  const doc={revision:1,paint:{imageDocuments:Object.fromEntries(boards.map(b=>[b.documentId,b]))}};
  const items=boards.map(item=>({...item,name:'forged',filename:'../etc'}));
  assert.deepEqual(planBoards(doc,{revision:1,items}).map(i=>i.filename),names);
});
test('archive planning rejects missing, stale or duplicate boards before spawning workers',()=>{
  const doc={revision:1,paint:{imageDocuments:{x:{name:'封面',layerComps:[{name:'深色'}]}}}};
  const items=[{documentId:'x'},{documentId:'x',comp:'深色'}];
  const plan=options=>planBoards(doc,{revision:1,items,...options});
  assert.deepEqual(plan({pngDepth:16}).map(i=>i.filename),['封面.png','封面 - 深色.png']);
  assert.throws(()=>plan({revision:2}),{status:409});
  assert.throws(()=>plan({pngDepth:24}),/位 PNG/);
  assert.throws(()=>plan({items:[]}),/请选择/);
  assert.throws(()=>plan({items:[...items,items[0]]}),/重复/);
  assert.throws(()=>plan({items:[{documentId:'x',comp:'浅色'}]}),/复合不存在/);
  assert.throws(()=>plan({items:[{documentId:'__proto__'}]}),/画板不存在/);
});
test('an aborted drawing archive does not begin a request',async()=>{
  await assert.rejects(requestBoardArchive({},boards,8,AbortSignal.abort()),{name:'AbortError'});
});
test('comp status ignores untracked properties, recognizes edits and missing layers, never mutates',()=>{
  const paint={imageDocuments:{},assets:{}};
  const edit=(action,fields)=>imageDocumentOperation(paint,{op:'image',action,documentId:'d',...fields});
  edit('create');
  const doc=paint.imageDocuments.d;
  edit('addLayer',{kind:'pixel',layerId:'ink'});
  edit('saveComp',{patch:{name:'可见',visibility:true,position:false,appearance:false}});
  edit('updateLayer',{layerId:'ink',patch:{opacity:.25}});
  const status=()=>drawingCompStatus(doc,'可见');
  assert.equal(status(),'');
  edit('updateLayer',{layerId:'ink',patch:{visible:false}});
  const before=structuredClone(doc);
  assert.equal(status(),'已修改');assert.deepEqual(doc,before);
  edit('applyComp',{patch:{name:'可见'}});assert.equal(status(),'');
  edit('addLayer',{kind:'pixel',layerId:'other'});assert.equal(status(),'含新图层');
  edit('removeLayer',{layerId:'ink'});assert.equal(status(),'图层缺失');
});
