import test from 'node:test';
import assert from 'node:assert/strict';
import {imageDocumentOperation,validateImageDocuments} from '../public/image-documents.mjs';

function scene(){
  const paint={layers:[],imageDocuments:{},assets:{}};
  const act=(action,fields)=>imageDocumentOperation(paint,{op:'image',action,documentId:'a',...fields});
  act('create',{patch:{width:512,height:256}});
  act('create',{documentId:'b',patch:{width:512,height:512}});
  act('addLayer',{kind:'pixel',layerId:'paper'});
  act('addLayer',{kind:'pixel',layerId:'ink'});
  act('setClipping',{layerId:'ink',clipped:true});
  act('createMask',{layerId:'paper',reveal:true});
  return {paint,act,a:paint.imageDocuments.a,b:paint.imageDocuments.b};
}
test('cross-board copy keeps nested layers, masks and clip bases independently editable',()=>{
  const {paint,act,a,b}=scene();
  act('groupLayers',{layerIds:['paper','ink'],layerId:'group'});
  const before=structuredClone(a);
  act('copyToDocument',{target:'b',layerIds:['ink','group'],copyIds:['copy']});
  assert.equal(b.layers.length,3);
  assert.equal(b.layers[0].id,'copy');
  assert.equal(b.layers[2].clipped,true);
  for(const child of b.layers.slice(1))assert.equal(child.parentId,'copy');
  assert.notEqual(b.layers[1].id,'paper');
  assert.equal(b.layers[1].maskEnabled,true);
  validateImageDocuments(paint,{});
  act('updateLayer',{documentId:'b',layerId:b.layers[1].id,patch:{opacity:.5}});
  assert.deepEqual(a,before);
});
test('transfer rejects orphaned clips, ID collisions and incompatible spaces atomically',()=>{
  const {act,a,b}=scene();
  const copy=(layer='ink')=>act('copyToDocument',{target:'b',layerIds:[layer],copyIds:['x']});
  assert.throws(copy,/剪贴/);
  assert.equal(b.layers.length,0);
  copy('paper');
  const before=structuredClone(b);
  assert.throws(()=>copy('paper'),/同编号/);
  a.compositionColorSpace='display-p3';
  assert.throws(()=>copy('paper'),/空间/);
  a.compositionColorSpace='linear';
  assert.throws(()=>act('placeDocument',{target:'b',newLayerId:'y'}),/数据贴图/);
  assert.deepEqual(b,before);
});
test('linked instances fit their destination, share the source and forbid indirect cycles',()=>{
  const {paint,act,a,b}=scene();
  act('placeDocument',{target:'b',newLayerId:'instance'});
  const link=b.layers[0];
  assert.deepEqual(link.embedded,{documentId:'a',width:512,height:256});
  assert.deepEqual([link.x,link.y,link.scale,...link.stretch],[.5,.5,.125,1,1]);
  act('create',{documentId:'c'});
  act('copyToDocument',{documentId:'b',target:'c',layerIds:['instance'],copyIds:['linked']});
  assert.deepEqual(paint.imageDocuments.c.layers[0].embedded,link.embedded);
  const before=structuredClone(a);
  assert.throws(()=>act('placeDocument',{documentId:'b',target:'a',newLayerId:'loop'}),/循环/);
  assert.throws(()=>act('copyToDocument',{documentId:'b',target:'a',layerIds:['instance'],copyIds:['loop']}),/循环/);
  assert.deepEqual(a,before);
  validateImageDocuments(paint,{});
});
