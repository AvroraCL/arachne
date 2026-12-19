import test from 'node:test';
import assert from 'node:assert/strict';
import {instancePeers,instanceTargets,materialView,projectDocument,renderDocument,targetMaterialEdit} from '../public/material-focus.mjs';
import {materialHistogram,processTextureSets} from '../public/uv-selection-geometry.mjs';

const doc={id:'id',revision:3,source:{material:'Main'},paint:{
  layers:[{id:'m'}],base:{color:'#ff4400'},baseChannels:{height:.5},materialGraph:{nodes:[]},
  textureSets:{Trim:{layers:[{id:'t'}],base:{color:'#aa00ff'}}},assets:{},imageDocuments:{}
}};
const route='/api/projects/id/paint/';
test('Switching slots keeps the primary graph, resources and project revision intact',()=>{
  const original=structuredClone(doc),view=materialView(doc,'Trim');
  assert.equal(view.paint.materialGraph,undefined);
  assert.equal(view.paint.baseChannels,undefined);
  assert.equal(view.paint.assets,doc.paint.assets);
  assert.equal(view.paint.layers,doc.paint.textureSets.Trim.layers);
  assert.equal(view.paint.textureSets.Main.materialGraph,doc.paint.materialGraph);
  assert.equal(materialView(view,'Main'),doc);
  const empty=materialView(view,'Bare',{base:{color:'#000000'}});
  assert.equal(empty.pendingTextureSet,true);
  assert.equal(empty.revision,doc.revision);
  assert.deepEqual(empty.paint.layers,[]);
  assert.equal(projectDocument(empty),doc);
  assert.equal(renderDocument(empty),doc);
  assert.equal(renderDocument(view),view);
  const add={op:'add',kind:'paint'};
  assert.deepEqual(targetMaterialEdit(route+'commands',{operations:[add]},empty).operations,
    [{op:'textureSet',name:'Bare',edit:add}]);
  const edited=materialView({...doc,paint:{...doc.paint,textureSets:{Bare:{base:empty.paint.base,layers:[{id:'first'}]}}}},'Bare');
  assert.equal(renderDocument(edited),edited);
  assert.deepEqual(doc,original);
});
test('All layer edits route to one stack, with no double wrapping or rerouting of document edits',()=>{
  const view=materialView(doc,'Trim');
  const global=[{op:'image'},{op:'library'},{op:'textureSet',name:'Main',edit:{op:'shader'}}];
  const edits=['add','addMasked','update','duplicate','remove','arrange','move','group','transferMask','removeMask','stroke','updateMark','transformUV','clearUV','base','baseChannels','shader'].map(op=>({op}));
  const url=route+'commands',body={revision:3,operations:[...edits,...global]};
  const result=targetMaterialEdit(url,body,view);
  assert.equal(targetMaterialEdit(url,body,doc),body);
  assert.deepEqual(result.operations,[...edits.map(edit=>({op:'textureSet',name:'Trim',edit})),...global]);
  const valid=editOp=>processTextureSets({action:'edit',primary:'Main',command:{name:'Trim',keys:['op','name','edit'],editOp}});
  for(const {op} of edits)assert.equal(valid(op),false);
  for(const {op} of global)assert.throws(()=>valid(op),/纹理集/);
  const bind={op:'image',action:'bind',documentId:'shared',newLayerId:'local'};
  assert.deepEqual(targetMaterialEdit(url,{operations:[bind]},view).operations,[{op:'textureSet',name:'Trim',edit:bind}]);
  const command={name:'Trim',keys:['op','name','edit'],editOp:'image',imageAction:'bind'};
  assert.equal(processTextureSets({action:'edit',primary:'Main',command}),false);
  assert.throws(()=>processTextureSets({action:'edit',primary:'Main',command:{...command,imageAction:'remove'}}),/纹理集/);
  assert.equal(targetMaterialEdit(route+'text',{revision:3},view).textureSet,'Trim');
  assert.equal(targetMaterialEdit(route+'assets',{maskLayerId:'t'},view).textureSet,'Trim');
  assert.equal(targetMaterialEdit(route+'text',{documentId:'d'},view).textureSet,undefined);
});

test('instance sharing copies shading but leaves UV masks, hierarchy and visibility local',()=>{
  const shared={values:{color:'#cc4422'},maps:{color:'decal'},documentMaps:{roughness:'drawing'},opacity:.7,
    fillProjection:{mode:'cylindrical',scale:1,rotation:[0,15,0],blend:.5},
    layerEffects:[{kind:'blur'}]};
  const source={...shared,kind:'fill',id:'coat',name:'coat',locked:true,mask:'old',
    parentId:'folder',visible:false,instanceId:'shared',maskEffects:[{kind:'anchor'}]};
  assert.deepEqual(processTextureSets({action:'instance',source}),shared);
  assert.deepEqual(processTextureSets({action:'instance',source,keys:['opacity','visible']}),{opacity:.7});
  assert.throws(()=>processTextureSets({action:'instance',source:{kind:'paint'}}),/填充层/);
  const edit={op:'detachInstance',id:'coat'};
  const view=materialView(doc,'Trim');
  assert.deepEqual(targetMaterialEdit(route+'commands',{operations:[edit]},view).operations,
    [{op:'textureSet',name:'Trim',edit}]);
});

test('folder peers and unavailable destinations include linked descendants',()=>{
  const folder={kind:'group',id:'root',name:'Finish',instanceId:'a',opacity:.6,visible:true,maskBase:.2};
  const peer={...folder,id:'peer'};
  const view={source:{material:'Main'},paint:{layers:[folder,{id:'sub',parentId:'root'},{id:'leaf',parentId:'sub',instanceId:'b'}],
    textureSets:{Signal:{layers:[peer]},Trim:{layers:[{instanceId:'b'}]},Bare:{layers:[]}}}};
  assert.deepEqual(instanceTargets(view,folder),['Bare']);
  assert.deepEqual(instancePeers(view,folder),[{slot:'Signal',item:peer}]);
  assert.deepEqual(processTextureSets({action:'instance',source:folder}),{opacity:.6});
});

test('material histogram counts eligible UV samples and linearizes only display color',()=>{
  const frame=new Uint8Array(30);
  frame.set([255,128,0,0,99,4]);
  const rgb=materialHistogram(frame.buffer,0,3,true);
  assert.equal(rgb[255],1);assert.equal(rgb[55],1);assert.equal(rgb[0],1);
  assert.equal(rgb.reduce((n,k)=>n+k,0),3);
  assert.equal(materialHistogram(frame.buffer,4,1,false)[99],1);
});

import {createProjectState} from '../public/project-state.mjs';
test('surface changes follow the stack, reject blocked switches and identify misdirected strokes',async()=>{
  const shared=createProjectState({draft(){},focusMaterial(name){
    if(name==='Locked')return false;
    shared.publish(materialView(doc,name));return true;
  }});
  shared.publish(doc);
  assert.equal(await shared.focusSurface('Trim'),true);
  assert.equal(shared.document.paint.layers[0].id,'t');
  const check=hit=>shared.brushBlock({hit,locked:false,hidden:false,missing:true,mask:false});
  assert.equal(check('Main'),'switch');
  assert.equal(check(null),'miss');
  assert.equal(check('Trim'),'layer');
  assert.equal(shared.selectTextureSet('Locked'),false);
  assert.equal(shared.textureSelection.name,'Trim');
  assert.equal(await shared.focusSurface('Main'),true);
  assert.equal(shared.document,doc);
});
test('drawing prefers the linked channel and respects an explicit mask selection',()=>{
  const shared=createProjectState({draft(){}}),source=structuredClone(doc);
  Object.assign(source.paint.layers[0],{mask:'mask',documentMaps:{color:'image'},maps:{normal:'bump'}});
  source.paint.assets={mask:{},bump:{}};source.paint.imageDocuments={image:{}};
  shared.publish(source);
  const selected={layerId:'m'};
  assert.equal(shared.drawingSource(selected,'color').id,'image');
  assert.equal(shared.drawingSource(selected,'normal').id,'bump');
  assert.equal(shared.drawingSource({...selected,target:'mask'},'color').id,'mask');
  assert.equal(shared.drawingSource({...selected,multiple:true},'color'),null);
});

test('a slow material catalogue cannot override a later manual selection',async t=>{
  const pending=Promise.withResolvers();
  const fetch=t.mock.method(globalThis,'fetch',()=>pending.promise);
  const shared=createProjectState({draft(){},focusMaterial(name,id,target,slot){
    shared.publish(materialView(doc,name,slot));return true;
  }});
  shared.publish(doc);
  const first=shared.focusSurface('Steel'),second=shared.focusSurface('Glass');
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(shared.pendingSurface,'Glass');
  shared.selectTextureSet('Trim');
  pending.resolve(Response.json({textureSlots:{Steel:{base:{}},Glass:{base:{}}}}));
  assert.deepEqual(await Promise.all([first,second]),[false,false]);
  assert.equal(shared.document.source.material,'Trim');
  assert.equal(shared.pendingSurface,undefined);
});

test('both painters require a single matching target and never substitute paint for a missing mask',async()=>{
  const {materialPaintPlane}=await import('../public/uv-selection-geometry.mjs');
  const layer={id:'a',kind:'paint'},target={layerId:'a',target:'material'};
  assert.equal(materialPaintPlane(target,layer,true),'paint');
  assert.equal(materialPaintPlane({...target,multiple:true},layer,true),'view');
  assert.equal(materialPaintPlane({...target,layerId:'b'},layer,true),'view');
  assert.equal(materialPaintPlane({...target,target:'mask'},layer,false),'view');
  assert.equal(materialPaintPlane({...target,target:'mask'},{...layer,kind:'fill'},true),'mask');
});
