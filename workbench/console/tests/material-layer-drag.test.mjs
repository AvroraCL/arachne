import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {materialLayerDrop} from '../public/material-layer-drag.mjs';
import {applyMaterialLayerArrangement,editMaterialProperties,planMaterialLayers} from '../public/material-layer-plan.mjs';
import {paintAnchorSources} from '../public/paint-layer-tree.mjs';
import {smartMaterialPlacement} from '../public/smart-material-placement.mjs';
import {newMaskEffect} from '../public/paint-mask-effects.mjs';
import {validateProjectPaint} from '../paint.mjs';
import {applyMaterialLayers} from '../public/uv-selection-geometry.mjs';

const layers=[
  {id:'bottom',kind:'fill'},{id:'middle',kind:'fill'},
  {id:'folder',kind:'group'},{id:'child',kind:'paint',parentId:'folder'},
  {id:'nested',kind:'group',parentId:'folder'},
  {id:'locked',kind:'group',locked:true},{id:'inherited',kind:'paint',parentId:'locked'}
];

test('material drag computes a single sibling reorder or parent change in paint order',()=>{
  assert.deepEqual(materialLayerDrop(layers,['bottom','middle'],'folder','inside'),
    {op:'arrange',ids:['bottom','middle'],parentId:'folder',placement:'above'});
  assert.deepEqual(materialLayerDrop(layers,['child'],'bottom','below'),
    {op:'arrange',ids:['child'],parentId:null,anchorId:'bottom',placement:'below'});
  assert.equal(materialLayerDrop(layers,['bottom','middle'],'folder','below'),null,'unchanged order needs no revision');
});

test('material drag rejects locked branches, mixed parents and descendant cycles',()=>{
  assert.equal(materialLayerDrop(layers,['inherited'],'folder','inside'),null);
  assert.equal(materialLayerDrop(layers,['middle'],'locked','inside'),null);
  assert.equal(materialLayerDrop(layers,['middle'],'inherited','above'),null);
  assert.equal(materialLayerDrop(layers,['middle','child'],'folder','inside'),null);
  assert.equal(materialLayerDrop(layers,['folder'],'nested','inside'),null);
  assert.equal(materialLayerDrop(layers,['folder'],'child','above'),null);
});

test('material anchoring follows the stored sibling order through moves and folder copies',()=>{
 const anchors=[
   {id:'outside',kind:'paint',anchorPoint:true},
   {id:'folder',kind:'group'},
   {id:'source',kind:'paint',anchorPoint:true,parentId:'folder'},
   {id:'coat',kind:'fill',parentId:'folder',maskEffects:[{kind:'noise'},{kind:'anchor',source:'source'}]},
   {id:'late',kind:'paint',anchorPoint:true,parentId:'folder'}
 ];
 assert.deepEqual(paintAnchorSources(anchors,anchors[3]).map(layer=>layer.id),['source']);
 const copy=planMaterialLayers('materialCopy',anchors,{targetId:'folder'});
 assert.deepEqual(copy.copies.map(({parent,anchors})=>[parent,anchors]),[[null,[]],[0,[]],[0,[[1,1]]],[0,[]]]);
 const drop=materialLayerDrop(anchors,['source'],'coat','above');
 assert.ok(drop);
 const plan=planMaterialLayers('materialArrange',anchors,{ids:drop.ids,targetId:drop.parentId,
   anchorId:drop.anchorId,placement:drop.placement});
 const changed=applyMaterialLayerArrangement(structuredClone(anchors),plan);
 assert.deepEqual(planMaterialLayers('materialValidate',changed).invalidAnchors,[2]);
 assert.deepEqual(planMaterialLayers('materialValidate',anchors).invalidAnchors,[]);
});

test('material folders allow six parent levels and shelf placement shares inherited locks',()=>{
 const nesting=Array.from({length:7},(_,i)=>({id:'g'+i,kind:'group',parentId:i?'g'+(i-1):null,name:'文件夹 '+i}));
 assert.deepEqual(planMaterialLayers('materialValidate',nesting).order,[0,1,2,3,4,5,6]);
 assert.throws(()=>planMaterialLayers('materialValidate',[...nesting,{id:'coat',kind:'fill',parentId:'g6'}]),/超过 6 层/);
 nesting[0].locked=true;
 assert.equal(smartMaterialPlacement(nesting,'g4','inside'),null);
 assert.throws(()=>planMaterialLayers('materialArrange',[...nesting,{id:'free',kind:'fill'}],
   {ids:['free'],targetId:'g4',placement:'above'}),{status:423,message:'「文件夹 0」已锁定'});
});

test('material property commands merge defaults, retain untouched channels and flag changed decals',()=>{
  const label='自定义\ud800';
  const added=editMaterialProperties('materialAdd',[],{kind:'paint',newId:'new-paint'},{name:label,visible:false});
  assert.equal(added.plan.index,0);
  assert.equal(added.fields.name,label);
  assert.equal(added.fields.visible,false);
  assert.deepEqual(added.fields.channels,{color:true,metallic:true,roughness:true});
  const decal={id:'stamp',kind:'decal',image:'old-sample',text:{value:'标识'}};
  const edit=patch=>editMaterialProperties('materialUpdate',[decal],{targetId:decal.id},patch,decal);
  assert.deepEqual(edit({image:'old-sample',opacity:.5}).plan,{index:0,clearText:false,reproject:false});
  assert.deepEqual(edit({image:'new-sample',rotation:15}),{
    plan:{index:0,clearText:true,reproject:true},fields:{image:'new-sample',rotation:15}
  });
  assert.throws(()=>edit([]),/不支持的属性/);
  assert.deepEqual(applyMaterialLayers({base:{previous:{roughness:.4,metallic:.7},patch:{roughness:.25}}}),
    {roughness:.25,metallic:.7});
  assert.throws(()=>applyMaterialLayers({base:{patch:{unrecognized:true}}}),/不支持的属性/);
});

test('project validation accepts scoped anchors and triplanar fills with the published mask controls',()=>{
 const base={color:'#7b7f82',metallic:.2,roughness:.52};
 const defaults={visible:true,opacity:1,values:{...base,normal:'#8080ff'},
   channels:{color:true,metallic:true,roughness:true,normal:true}};
 const source={...defaults,id:'source',kind:'paint',name:'来源',parentId:'folder',anchorPoint:true};
 const coat={...defaults,id:'coat',kind:'fill',name:'外壳\ud800',parentId:'folder',
   maskEffects:[{...newMaskEffect('edgeWear'),id:'wear'},
     {...newMaskEffect('surfaceNoise'),id:'noise',blend:'max'},
     {...newMaskEffect('anchor'),id:'anchor',source:'source',channel:'coverage'}],
   channelBlend:{normal:'normalCombine'},fillProjection:{mode:'triplanar',scale:2,rotation:[0,15,0],blend:.5}};
 const doc={source:{material:'Primary'},paint:{base,assets:{},layers:[],
   textureSets:{Coat:{base,layers:[{id:'folder',kind:'group',name:'涂层',visible:true},source,coat]}}}};
 assert.deepEqual(validateProjectPaint(doc),[]);
 coat.maskEffects[1].seed=1.5;
 assert.throws(()=>validateProjectPaint(doc),/几何蒙版生成器参数无效/);
 coat.maskEffects[1].seed=6;
 source.parentId=null;
 assert.throws(()=>validateProjectPaint(doc),/同一文件夹/);
 source.parentId='folder';
 coat.channelBlend.normal='multiply';
 assert.throws(()=>validateProjectPaint(doc),/所选通道不支持/);
});

test('saved material masks, groups and UV edits preserve undo, reopen and preview pixels',t=>{
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-material-mask-edit-'));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const program=`
  import assert from 'node:assert/strict';
  import path from 'node:path';
  import {editPaint,livePaintInput} from './paint.mjs';
  import {livePaint,stopLivePaint} from './paint-live.mjs';
  import {preparePaintGeometry} from './project-model.mjs';
  import {validateSavedMaterialSelection} from './public/uv-selection-geometry.mjs';
  import {atomic,projectDir,read,travel} from './store.mjs';
  import {nativeDemoTemplate} from './scripts/seed-native-demo.mjs';
  let doc=await nativeDemoTemplate();
  atomic(path.join(projectDir(doc.id),'project.json'),doc);
  const edit=(...operations)=>doc=editPaint(doc,{revision:doc.revision,operations});
  const layer=id=>doc.paint.layers.find(layer=>layer.id===id);
  edit({op:'add',kind:'group',patch:{name:'封装'}},{op:'add',kind:'fill',patch:{name:'目标'}});
  const parent=doc.paint.layers.find(l=>l.name==='封装').id;
  const target=doc.paint.layers.find(l=>l.name==='目标').id;
  edit({op:'add',kind:'fill',parentId:parent,patch:{name:'来源',maskBase:0,maskEnabled:false,
   maskEffects:[{kind:'invert',enabled:true,opacity:.2}],maskStrokeOrder:'before'}});
  const source=doc.paint.layers.find(l=>l.name==='来源').id;
  const stroke={uv:true,rect:[.15,.2,.5,.7],opacity:.7,value:.55};
  edit({op:'stroke',id:source,target:'mask',stroke},{op:'update',id:parent,patch:{locked:true}});
  const command={op:'transferMask',id:target,sourceId:source};
  const remove={op:'removeMask',id:target};
  assert.throws(()=>edit({...command,copy:false}),{status:423,message:'「封装」已锁定'});
  assert.throws(()=>edit({op:'update',id:source,patch:{locked:false}}),{status:423});
  edit({op:'update',id:source,patch:{visible:false}},{...command,copy:true});
  assert.deepEqual(layer(target).maskStrokes,[stroke]);
  assert.deepEqual(layer(source).maskStrokes,[stroke]);
  assert.equal(layer(target).maskEnabled,false);
  assert.equal(layer(target).maskStrokeOrder,'before');
  edit({op:'update',id:target,patch:{maskBase:1}},{op:'update',id:parent,patch:{locked:false}});
  assert.equal(layer(source).maskBase,0);
  edit({...command,copy:false});
  assert.equal(layer(source).maskStrokes,undefined);
  assert.equal(layer(target).maskBase,0);
  doc=travel(doc.id,doc.revision,'undo');
  assert.deepEqual(layer(source).maskStrokes,[stroke]);
  assert.equal(layer(target).maskBase,1);
  doc=travel(doc.id,doc.revision,'redo');
  doc=read(doc.id);
  assert.equal(layer(source).maskEffects,undefined);
  assert.deepEqual(layer(target).maskStrokes,[stroke]);
  edit(remove);
  assert.equal(layer(target).mask,null);
  assert.equal(layer(target).maskEnabled,undefined);
  assert.throws(()=>edit(remove),/没有蒙版/);
  assert.equal(read(doc.id).revision,doc.revision);
  edit({op:'add',kind:'paint',patch:{name:'锚点源',anchorPoint:true}});
  const anchor=doc.paint.layers.find(l=>l.name==='锚点源').id;
  edit({op:'add',kind:'fill',patch:{name:'锚点引用',maskEffects:[
   {kind:'anchor',enabled:true,opacity:1,source:anchor,channel:'coverage'}
  ]}});
  const linked=doc.paint.layers.find(l=>l.name==='锚点引用').id;
  const groupName='织'.repeat(94)+'🪡纹';
  edit({op:'group',ids:[linked,anchor],patch:{name:groupName}});
  const group=doc.paint.layers.find(l=>l.name===groupName).id;
  assert.equal(layer(anchor).parentId,group);
  edit({op:'add',kind:'fill',placement:{targetId:group,zone:'inside'},patch:{name:'组内填充'}});
  assert.equal(doc.paint.layers.find(l=>l.name==='组内填充').parentId,group);
  edit({op:'update',id:group,patch:{locked:true}});
  assert.throws(()=>edit({op:'duplicate',id:linked}),{status:423});
  assert.throws(()=>edit({op:'add',kind:'fill',parentId:group}),{status:423});
  edit({op:'duplicate',id:group});
  const duplicate=doc.paint.layers.find(l=>l.name===groupName.slice(0,94)+' · 副本');
  const children=doc.paint.layers.filter(l=>l.parentId===duplicate.id);
  assert.deepEqual(children.map(l=>l.name),['锚点源','锚点引用','组内填充']);
  assert.equal(children[1].maskEffects[0].source,children[0].id);
  assert.equal(layer(linked).maskEffects[0].source,anchor);
  doc=travel(doc.id,doc.revision,'undo');
  assert.equal(layer(duplicate.id),undefined);
  doc=travel(doc.id,doc.revision,'redo');
  doc=read(doc.id);
  assert.equal(layer(children[1].id).maskEffects[0].source,children[0].id);
  edit({op:'add',kind:'paint',patch:{name:'UV 标记'}});
  const id=doc.paint.layers.find(l=>l.name==='UV 标记').id;
  const transform={rect:[0,0,1,1],offset:[.28,0],scale:[1,1],angle:0,copy:false};
  const move={op:'transformUV',id,transform};
  assert.throws(()=>edit(move),/已有笔触/);
  const channels={color:true,metallic:false,roughness:false};
  edit({op:'stroke',id,target:'material',stroke:{uv:true,rect:transform.rect,opacity:1,channels,
   values:{...doc.paint.base,color:'#ff0000'},erase:false}});
  assert.throws(()=>edit({...move,transform:{...transform,interpolation:'cubic'}}),/选区变换参数无效/);
  const {source:surface,surfaceSources}=await preparePaintGeometry(doc);
  const frame=operation=>livePaint({...livePaintInput(doc,{revision:doc.revision,operation,
   isolatedLayer:id,resolution:256,format:'pbr8'}),source:surface,surfaceSources});
  const red=bytes=>{
   let total=0;
   for(let i=0;i<bytes.length;i+=15)if(bytes[i]===255&&bytes[i+1]===0&&bytes[i+2]===0)total++;
   return total;
  };
  try{
   const original=await frame(),draft=await frame(move);
   assert.ok(red(original)>red(draft)&&red(draft)>0);
   edit(move);
   const saved=layer(id).strokes.at(-1);
   assert.equal(saved.transformUV.interpolation,'linear');
   assert.equal(Object.hasOwn(saved.transformUV,'copy'),false);
   assert.throws(()=>validateSavedMaterialSelection({...saved,clearUV:transform.rect}),/不支持的属性/);
   assert.deepEqual(await frame(),draft);
   edit({op:'clearUV',id,rect:transform.rect});
   const cleared=await frame();
   assert.equal(red(cleared),0);
   doc=travel(doc.id,doc.revision,'undo');
   assert.deepEqual(await frame(),draft);
   doc=travel(doc.id,doc.revision,'redo');
   doc=read(doc.id);
   assert.deepEqual(await frame(),cleared);
  }finally{stopLivePaint();}
 `;
 const result=spawnSync(process.execPath,['--input-type=module','-e',program],{
  cwd:path.resolve(import.meta.dirname,'..'),encoding:'utf8',
  env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
 });
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
