import assert from 'node:assert/strict';
import test from 'node:test';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {boardExportPlan,exportBoardArchive} from '../public/drawing-board-export.mjs';
import {drawingCompStatus,imageDocumentOperation} from '../public/image-documents.mjs';

const boards=['台/词','台:词','CON','a','A','a (2)','e\u0301','é','𠮷'.repeat(92)].map((name,i)=>({name,documentId:String(i)}));
test('board ZIP names survive path separators, device names, Unicode and case-insensitive extraction',async()=>{
  const names=boardExportPlan(boards).map(i=>i.filename);
  assert.deepEqual(names.slice(0,5),['台_词.png','台_词 (2).png','_CON.png','a.png','A (2).png']);
  assert.equal(new Set(names.map(n=>n.toUpperCase())).size,names.length);
  assert.ok(names.every(n=>Buffer.byteLength(n)<=255));
  const archive=await exportBoardArchive(boards,async job=>new Blob([job.documentId]),new AbortController().signal);
  const zip=unzipSync(new Uint8Array(await archive.arrayBuffer()));
  assert.deepEqual(Object.keys(zip),names);
  names.forEach((name,i)=>assert.equal(new TextDecoder().decode(zip[name]),String(i)));
});
test('aborting a drawing archive prevents subsequent requests and discards pending files',async()=>{
  const controller=new AbortController();
  let count=0;
  await assert.rejects(exportBoardArchive(boards,async()=>{
    count++;controller.abort();return new Blob(['png']);
  },controller.signal),{name:'AbortError'});
  assert.equal(count,1);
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
