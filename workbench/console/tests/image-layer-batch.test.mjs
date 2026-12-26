import test from 'node:test';
import assert from 'node:assert/strict';
import {imageDocumentOperation,imageLayerDefaults,validateImageDocuments} from '../public/image-documents.mjs';
import {imageBatchSelection,planImageLayerMove,planImageLayerDelete,imageLayerMoveStep} from '../public/image-layer-batch.mjs';
import {imageStackBase} from '../public/image-layer-tree.mjs';
import {validatePaintStroke,validateSelectionTransform} from '../public/uv-selection-geometry.mjs';

const pixel=(id,patch={})=>({id,kind:'pixel',name:id,...imageLayerDefaults,...patch});
const group=(id,patch={})=>pixel(id,{kind:'group',blend:'passThrough',...patch});
const ids=layers=>layers.map(layer=>layer.id);
const clipBase=(layers,id)=>imageStackBase(layers,layers.findIndex(layer=>layer.id===id))?.id;
function image(layers){
  const paint={layers:[],assets:{},imageDocuments:{doc:{name:'纹理',width:4096,height:4096,colorSpace:'srgb',layers}}};
  return {get layers(){return paint.imageDocuments.doc.layers;},edit(action,change){
    imageDocumentOperation(paint,{op:'image',action,documentId:'doc',...change},{requireUnlocked(){}});
    validateImageDocuments(paint,{checkStroke:validatePaintStroke,checkedUVTransform:validateSelectionTransform});
  }};
}

test('move groups and complete clipping runs together while preserving relative order across parents',()=>{
  const layers=[group('folder'),pixel('child',{parentId:'folder'}),pixel('base'),
    pixel('clip',{clipped:true}),pixel('outside'),group('target'),pixel('target-child',{parentId:'target'})];
  const selection=['clip','child','folder','base'];
  assert.deepEqual(ids(imageBatchSelection(layers,selection).roots),['folder','base','clip']);
  const moved=planImageLayerMove(layers,selection,{anchorId:'target',placement:'inside'});
  assert.deepEqual(ids(moved.layers),['outside','target','target-child','folder','child','base','clip']);
  assert.deepEqual(moved.layers.slice(3).map(layer=>layer.parentId),['target','folder','target','target']);
  assert.equal(clipBase(moved.layers,'clip'),'base');
  assert.throws(()=>planImageLayerMove(layers,['folder','child'],{anchorId:'child',placement:'above'}),/自身或组内子项/);
  assert.throws(()=>planImageLayerMove(layers,['base'],{anchorId:'target',placement:'inside'}),/改变剪贴关系/);
  assert.throws(()=>planImageLayerMove(layers,['outside'],{anchorId:'clip',placement:'below'}),/改变剪贴关系/);
  assert.deepEqual(imageLayerMoveStep(layers,['base','clip'],1),{anchorId:'outside',placement:'above'});
  assert.equal(layers[0].parentId,undefined);
});

test('batch copies assign new IDs and preserve masks, references, inherited locks and original clipping',()=>{
  const maskStrokes=[{uv:true,rect:[.2,.2,.5,.5],value:0,opacity:1}];
  const layers=[pixel('base',{maskEnabled:true,maskStrokes}),pixel('clip',{clipped:true}),
    group('folder'),pixel('child',{parentId:'folder',locked:true})];
  const state=image(layers);
  state.edit('duplicateLayers',{layerIds:['child','clip','base','folder'],copyIds:['base-copy','clip-copy','folder-copy']});
  const copy=state.layers.find(layer=>layer.id==='base-copy'),nested=state.layers.find(layer=>layer.parentId==='folder-copy');
  assert.deepEqual(ids(state.layers).slice(0,7),['base','clip','base-copy','clip-copy','folder','child','folder-copy']);
  assert.deepEqual(copy.maskStrokes,maskStrokes);
  assert.notEqual(copy.maskStrokes,maskStrokes);
  assert.equal(clipBase(state.layers,'clip-copy'),'base-copy');
  assert.equal(clipBase(state.layers,'clip'),'base');
  assert.equal(nested.locked,true);
  assert.notEqual(nested.id,'child');
  state.edit('duplicateLayers',{layerIds:['clip'],copyIds:['solo-copy']});
  assert.equal(clipBase(state.layers,'solo-copy'),'base');
  assert.throws(()=>state.edit('duplicateLayers',{layerIds:['base','clip'],copyIds:['base-copy','new']}),/副本编号/);
  assert.throws(()=>state.edit('moveLayers',{layerIds:['folder'],anchorId:'base',placement:'below'}),{status:423});
});

test('copy-drag remaps nested roots once, translates only copies and rejects invalid edits atomically',()=>{
  const state=image([group('folder'),pixel('ink',{parentId:'folder',maskEnabled:true,maskBase:1}),pixel('other')]);
  const before=structuredClone(state.layers);
  const tr={layerIds:['ink','folder','other'],pivot:[.5,.5],offset:[.125,0],scale:1,angle:0};
  const copy=(transforms,copyIds=['new','last'])=>state.edit('layoutLayers',{copyIds,transforms});
  assert.throws(()=>copy([tr,tr]));
  assert.throws(()=>copy([tr],['ink','last']));
  assert.throws(()=>copy([{...tr,scale:0}]));
  assert.deepEqual(state.layers,before);
  copy([tr]);
  assert.deepEqual(state.layers.filter(l=>['folder','ink','other'].includes(l.id)),before);
  const nested=state.layers.find(l=>l.parentId==='new');
  assert.notEqual(nested.id,'ink');
  assert.deepEqual(nested.maskTransform.slice(4),tr.offset);
  for(const layer of [nested,state.layers.find(l=>l.id==='last')])
    assert.deepEqual(layer.strokes.map(s=>s.transformUV.offset),[tr.offset]);
});

test('batch deletion releases only clips whose base is removed and rejects locked descendants atomically',()=>{
  const layers=[pixel('old'),pixel('base'),pixel('clip',{clipped:true}),pixel('other'),
    pixel('other-clip',{clipped:true}),group('folder'),pixel('child',{parentId:'folder'})];
  const state=image(layers);
  state.edit('removeLayers',{layerIds:['folder','child','base']});
  assert.deepEqual(ids(state.layers),['old','clip','other','other-clip']);
  assert.equal(state.layers[1].clipped,undefined);
  assert.equal(clipBase(state.layers,'other-clip'),'other');
  assert.equal(layers[2].clipped,true);
  assert.throws(()=>planImageLayerDelete(layers.map(layer=>layer.id==='clip'?{...layer,locked:true}:layer),['base']),{status:423});
  assert.throws(()=>planImageLayerDelete(layers.map(layer=>layer.id==='child'?{...layer,locked:true}:layer),['folder']),{status:423});
});

test('a batch copy retains old UTF-16 names and null root parents and never splits a new emoji',()=>{
 const prefix='图'.repeat(96),name=prefix+'🪶末尾';
 const state=image([pixel('first',{name,parentId:null}),pixel('reserved',{name:prefix+' 副本'}),
   pixel('old',{name:'旧副本 \ud83e'})]);
 state.edit('duplicateLayers',{layerIds:['first','old'],copyIds:['new','legacy']});
 const fresh=state.layers.find(layer=>layer.id==='new'),legacy=state.layers.find(layer=>layer.id==='legacy');
 assert.equal(fresh.name,'图'.repeat(95)+' 副本 2');
 assert.equal(fresh.parentId,null);
 assert.equal(legacy.name,'旧副本 \ud83e 副本');
 const separate=image([pixel('p',{name})]);
 separate.edit('duplicateLayers',{layerIds:['p'],copyIds:['copy']});
 assert.equal(separate.layers[1].name,prefix+' 副本');
});

test('copy selection retains editable data and nests existing masks without overwriting them',async()=>{
  const {imageCopyPlan}=await import('../public/image-layer-copy.mjs');
  const doc=image([pixel('ink')]),region={clip:[.1,.2,.4,.6],feather:3};
  function copy(id){
    const plan=imageCopyPlan(doc.layers,{documentId:'doc',layerId:id},[id],region);
    for(const {action,...change} of plan.operations)doc.edit(action,change);
    return doc.layers.find(l=>l.id===plan.layerId);
  }
  const first=copy('ink');
  assert.equal(first.kind,'pixel');
  assert.deepEqual(first.maskStrokes[0].rect,region.clip);
  assert.equal(first.maskStrokes[0].feather,3);
  const second=copy(first.id);
  assert.equal(second.kind,'group');
  assert.deepEqual(doc.layers.find(l=>l.parentId===second.id).maskStrokes,first.maskStrokes);
  assert.equal(doc.layers.find(l=>l.id==='ink').maskEnabled,false);
});

test('locking selected folders is one command per root; child locks survive a later unlock',async()=>{
  const {selectedLayerLocks}=await import('../public/image-lock-actions.mjs');
  const state=image([group('folder'),pixel('child',{parentId:'folder',positionLocked:true}),pixel('sibling')]);
  const original=structuredClone(state.layers[1]),batches=[];
  const toggle=label=>selectedLayerLocks(state.layers,['child','folder','sibling'],'doc',ops=>{
    batches.push(ops);
    for(const {action,...change} of ops)state.edit(action,change);
  }).find(item=>item.label===label).run();
  for(const [field,label] of [['positionLocked','位置'],['locked','图层']]){
    toggle('锁定'+label);
    assert.deepEqual(batches.at(-1).map(o=>o.layerId),['folder','sibling']);
    assert.ok(state.layers[0][field]&&state.layers[2][field]);
    toggle('解锁'+label);
    assert.ok(!state.layers[0][field]&&!state.layers[2][field]);
    assert.deepEqual(state.layers[1],original);
  }
  assert.equal(batches.length,4);
});

test('batch locks expose both directions in a mixed selection and reject inherited or oversized edits',async()=>{
  const {selectedLayerLocks}=await import('../public/image-lock-actions.mjs');
  const layers=[group('folder',{locked:true}),pixel('child',{parentId:'folder'}),pixel('a',{positionLocked:true}),pixel('b')];
  const actions=(stack,selection)=>selectedLayerLocks(stack,selection,'doc',ops=>ops);
  const mixed=actions(layers,['a','b']);
  assert.deepEqual(mixed.filter(item=>item.label.endsWith('位置')).map(item=>item.run().map(o=>o.layerId)),[['b'],['a']]);
  for(const item of actions(layers,['child','b'])){
    assert.equal(item.enabled,false);
    assert.throws(item.run,/folder/);
  }
  const large=Array.from({length:129},(_,i)=>pixel('p'+i));
  for(const item of actions(large,ids(large))){
    assert.equal(item.enabled,false);
    assert.throws(item.run,/128/);
  }
  large[0].positionLocked=true;
  assert.equal(actions(large,ids(large)).find(item=>item.label==='锁定位置').run().length,128);
});
