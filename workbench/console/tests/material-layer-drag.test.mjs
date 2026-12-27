import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {effectDestination} from '../public/material-effect-drag.mjs';
import {materialLayerDrop} from '../public/material-layer-drag.mjs';
import {applyMaterialLayerArrangement,editMaterialProperties,planMaterialLayers} from '../public/material-layer-plan.mjs';
import {paintAnchorSources} from '../public/paint-layer-tree.mjs';
import {smartMaterialPlacement} from '../public/smart-material-placement.mjs';
import {newMaskEffect} from '../public/paint-mask-effects.mjs';
import {validateProjectPaint} from '../paint.mjs';
import {applyMaterialLayers,previewMeshIds} from '../public/uv-selection-geometry.mjs';
import {planPersonalCapture} from '../smart-material.mjs';
import {planMeshMapOperation} from '../project-transaction.mjs';

test('ID selection accepts legacy colors and shares tolerant multi-pick preview rules',()=>{
 const plan=data=>planMeshMapOperation('mesh-mask',{image:'ids',mode:'id',...data});
 const colors=['#ff4000','#0000ff'];
 assert.deepEqual(plan({color:colors[0]}).colors,colors.slice(0,1));
 assert.throws(()=>plan({colors:[]}));
 assert.throws(()=>plan({colors,tolerance:256}));
 const params=plan({colors,tolerance:2});
 const image={data:Uint8ClampedArray.of(255,64,0,255, 2,2,255,255, 0,3,255,255, 0,0,255,0)};
 previewMeshIds(image,params.colors,params.tolerance);
 assert.deepEqual([...image.data.filter((_,i)=>i%4===0)],[255,255,0,0]);
});

test('effect drops use bottom-up order, skip unchanged slots and enforce the copy limit',()=>{
  assert.equal(effectDestination(3,0,2,true,false),2);
  assert.equal(effectDestination(3,2,0,false,false),0);
  assert.equal(effectDestination(3,1,2,false,false),null);
  assert.equal(effectDestination(3,1,1,true,false),null);
  assert.equal(effectDestination(3,1,1,true,true),2);
  assert.equal(effectDestination(12,0,1,true,true),null);
  assert.equal(effectDestination(12,0,1,true,false),1);
  assert.equal(effectDestination(2,2,1,true,false),null);
});

const layers=[
  {id:'bottom',kind:'fill'},{id:'middle',kind:'fill'},
  {id:'folder',kind:'group'},{id:'child',kind:'paint',parentId:'folder'},
  {id:'nested',kind:'group',parentId:'folder'},
  {id:'locked',kind:'group',locked:true},{id:'inherited',kind:'paint',parentId:'locked'}
];

test('dragging below the stack moves to the root and skips unchanged ordering',()=>{
  assert.deepEqual(materialLayerDrop(layers,['child'],null,'above'),
    {op:'arrange',ids:['child'],parentId:null,anchorId:'bottom',placement:'below'});
  assert.equal(materialLayerDrop(layers,['bottom'],null,'above'),null);
  assert.equal(materialLayerDrop(layers,['inherited'],null,'above'),null);
});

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

test('bulk visibility and removal handle the material layer limit, locks and folder promotion',()=>{
  const dense=Array.from({length:4096},(_,i)=>({id:'p'+i,kind:'fill'}));
  const all={ids:dense.map(l=>l.id).reverse()};
  assert.equal(planMaterialLayers('materialVisibility',dense,all).length,dense.length);
  assert.deepEqual(planMaterialLayers('materialRemove',dense,all).order,[]);
  assert.throws(()=>planMaterialLayers('materialRemove',layers,{ids:['locked','bottom']}),{status:423});
  assert.throws(()=>planMaterialLayers('materialRemove',layers,{ids:['bottom','child']}),/同一文件夹/);
  assert.throws(()=>planMaterialLayers('materialVisibility',layers,{ids:['bottom','bottom']}),/选择无效/);
  const stack=[
    {id:'root',kind:'group'},
    {id:'a',kind:'group',parentId:'root'},{id:'x',kind:'fill',parentId:'a'},
    {id:'b',kind:'fill',parentId:'root'},
    {id:'c',kind:'group',parentId:'root'},{id:'y',kind:'group',parentId:'c'},
    {id:'keep',kind:'fill',parentId:'y'}
  ];
  const plan=planMaterialLayers('materialRemove',stack,{ids:['c','a']});
  const after=applyMaterialLayerArrangement(stack,plan);
  assert.deepEqual(after.map(l=>l.id),['root','x','b','y','keep']);
  assert.deepEqual(after.slice(1).map(l=>l.parentId),['root','root','root','y']);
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
 const pair=planMaterialLayers('materialCopy',anchors,{ids:['coat','source']});
 assert.deepEqual(pair.copies.map(({source,anchors})=>[source,anchors]),[[2,[]],[3,[[1,0]]]]);
 const external=planMaterialLayers('materialCopy',anchors,{ids:['late','coat']});
 assert.deepEqual(external.copies.map(({source,anchors})=>[source,anchors]),[[3,[]],[4,[]]]);
 assert.throws(()=>planMaterialLayers('materialCopy',anchors,{ids:['folder','source']}),/同一文件夹/);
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

test('portable mask effects validate projection, channel sources and filter targets',()=>{
 const base={color:'#283343',metallic:.1,roughness:.6};
 const texture=newMaskEffect('texture'),compare=newMaskEffect('compare');
 const blur={...newMaskEffect('blur'),channel:'roughness'};
 const coat={id:'coat',name:'涂层',kind:'fill',visible:true,opacity:1,values:base,
   channels:{color:true,metallic:false,roughness:true},blend:'passthrough',
   maskEffects:[texture,compare],layerEffects:[blur]};
 const doc={source:{material:'Primary'},paint:{base,layers:[coat],assets:{}}};
 assert.deepEqual(validateProjectPaint(doc),[0]);
 const save=()=>planPersonalCapture(doc.paint,'smartMasks',coat.id);
 assert.deepEqual(save().preset.layers[0].maskEffects,coat.maskEffects);
 for(const [effect,key,bad] of [[texture,'projection','bad'],[texture,'pattern','image'],
   [compare,'against','normal'],[blur,'channel','normal']]){
   const previous=effect[key];
   effect[key]=bad;
   assert.throws(()=>validateProjectPaint(doc));
   effect[key]=previous;
 }
 coat.maskEffects.push({...newMaskEffect('anchor'),source:'other'});
 assert.throws(save,/锚点/);
});

test('color filters and weathering masks validate independently and accept lower fill or decal sources',()=>{
 const base={color:'#283343',metallic:.1,roughness:.6};
 const common={visible:true,opacity:1,values:base,channels:{color:true,metallic:false,roughness:true}};
 const source={...common,id:'number',name:'编号',kind:'fill',anchorPoint:true,
   layerEffects:['blur','sharpen','dilate','erode','hsl','gradientMap','replaceColor','directionalBlur'].map(newMaskEffect)};
 const top={...common,id:'wear',name:'磨损',kind:'fill',maskEffects:[
   {...newMaskEffect('anchor'),source:source.id,channel:'coverage',blend:'replace'},
   ...['outline','chipping','rust','oil','dust'].map(newMaskEffect)]};
 const layers=[source,top],doc={source:{material:'Primary'},paint:{base,layers,assets:{}}};
 assert.deepEqual(validateProjectPaint(doc),[0,1]);
 assert.deepEqual(paintAnchorSources(layers,top),[source]);
 source.kind='decal';
 assert.deepEqual(paintAnchorSources(layers,top),[source]);
 source.kind='fill';
 for(const [kind,key,value] of [['hsl','saturation',101],['gradientMap','midpoint',1],['replaceColor','from','red'],['directionalBlur','angle',181]]){
   const filter=source.layerEffects.find(e=>e.kind===kind),original=filter[key];
   filter[key]=value;
   assert.throws(()=>validateProjectPaint(doc));
   filter[key]=original;
   top.maskEffects.push(filter);
   if(kind==='directionalBlur')assert.deepEqual(validateProjectPaint(doc),[0,1]);
   else assert.throws(()=>validateProjectPaint(doc),/颜色调整/);
   top.maskEffects.pop();
 }
 source.layerEffects[0].radius=1.5;
 assert.throws(()=>validateProjectPaint(doc),/参数无效/);
 source.layerEffects=[newMaskEffect('dust')];
 assert.throws(()=>validateProjectPaint(doc),/图层颜色/);
 source.layerEffects=[];
 top.maskEffects.at(-1).bias=1.1;
 assert.throws(()=>validateProjectPaint(doc),/参数无效/);
});

test('saved material masks, groups and UV edits preserve undo, reopen and preview pixels',t=>{
 const data=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-material-mask-edit-'));
 t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
 const program=`
  import assert from 'node:assert/strict';
  import path from 'node:path';
  import {editPaint,livePaintInput} from './paint.mjs';
  import {newMaskEffect} from './public/paint-mask-effects.mjs';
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
   edit({op:'add',kind:'fill',patch:{name:'丝印',maskBase:0,maskEnabled:true,anchorPoint:true}});
   const label=doc.paint.layers.at(-1).id;
   edit({op:'stroke',id:label,target:'mask',stroke:{uv:true,rect:[.2,.12,.52,.9],opacity:1,value:1}});
   const ref={...newMaskEffect('anchor'),source:label,channel:'coverage',blend:'replace'};
   edit({op:'add',kind:'fill',patch:{name:'磨损',maskEffects:[ref]}});
   const inspectMask=doc.paint.layers.at(-1).id;
   const inspect=()=>livePaint({...livePaintInput(doc,{revision:doc.revision,inspectMask,
     resolution:256,format:'pbr8'}),source:surface,surfaceSources});
   const sharp=await inspect(),blur={...newMaskEffect('blur'),radius:12};
   edit({op:'duplicate',ids:[inspectMask,label]});
   const [originalSource,copiedSource,originalCoat,copiedCoat]=doc.paint.layers.slice(-4);
   assert.deepEqual([originalSource.id,originalCoat.id],[label,inspectMask]);
   assert.deepEqual([copiedSource.name,copiedCoat.name],['丝印 · 副本','磨损 · 副本']);
   assert.equal(copiedCoat.maskEffects[0].source,copiedSource.id);
   const inspectCopy=()=>livePaint({...livePaintInput(doc,{revision:doc.revision,inspectMask:copiedCoat.id,
     resolution:256,format:'pbr8'}),source:surface,surfaceSources});
   assert.deepEqual(await inspectCopy(),sharp);
   edit({op:'stroke',id:copiedSource.id,target:'mask',stroke:{uv:true,rect:[.1,.1,.95,.95],opacity:1,value:1}});
   const changed=await inspectCopy();
   assert.ok(!sharp.equals(changed));
   assert.deepEqual(await inspect(),sharp);
   doc=travel(doc.id,doc.revision,'undo');
   assert.deepEqual(await inspectCopy(),sharp);
   doc=travel(doc.id,doc.revision,'redo');
   doc=read(doc.id);
   assert.deepEqual(await inspectCopy(),changed);
   edit({op:'update',id:label,patch:{layerEffects:[blur]}});
   const soft=await inspect();
   assert.ok(!sharp.equals(soft));
   edit({op:'update',id:label,patch:{layerEffects:[]}},
        {op:'update',id:inspectMask,patch:{maskEffects:[ref,blur]}});
   assert.deepEqual(await inspect(),soft);
   doc=travel(doc.id,doc.revision,'undo');
   doc=read(doc.id);
   assert.deepEqual(await inspect(),soft);
   const levels={...newMaskEffect('levels'),channel:'roughness',outBlack:.33,outWhite:.33};
   edit({op:'update',id:label,patch:{channels:{color:true,roughness:true,metallic:false},layerEffects:[levels,blur]}},
        {op:'update',id:inspectMask,patch:{maskEffects:[{...ref,channel:'mask'}]}});
   assert.deepEqual(await inspect(),sharp);
   edit({op:'update',id:inspectMask,patch:{maskEffects:[{...ref,channel:'roughness'}]}});
   const data=await inspect();
   assert.ok(data.some((v,i)=>i%15===0&&Math.abs(v-84)<=1));
   assert.ok(!data.some((v,i)=>i%15===0&&v>85));
   assert.throws(()=>edit({op:'update',id:label,patch:{layerEffects:[{...levels,outBlack:1.1}]}}),/色阶/);
  }finally{stopLivePaint();}
  const prior=structuredClone(doc.paint.layers);
  const addFill={op:'add',kind:'fill'};
  edit(...Array(128).fill(addFill));
  edit(addFill);
  const ids=doc.paint.layers.slice(-129).map(l=>l.id);
  const select={op:'update',ids,patch:{visible:false}};
  assert.throws(()=>edit({...select,patch:{visible:false,opacity:0}}),/不支持/);
  edit(select);
  assert.ok(doc.paint.layers.slice(-129).every(l=>!l.visible));
  edit({op:'remove',ids});
  assert.deepEqual(doc.paint.layers,prior);
  doc=travel(doc.id,doc.revision,'undo');
  assert.ok(ids.every(id=>layer(id).visible===false));
  doc=travel(doc.id,doc.revision,'undo');
  assert.ok(ids.every(id=>layer(id).visible));
  doc=travel(doc.id,doc.revision,'redo');
  doc=travel(doc.id,doc.revision,'redo');
  assert.deepEqual(doc.paint.layers,prior);
 `;
 const result=spawnSync(process.execPath,['--input-type=module','-e',program],{
  cwd:path.resolve(import.meta.dirname,'..'),encoding:'utf8',
  env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
 });
 assert.equal(result.status,0,result.stderr||result.error?.message);
});

test('part filters stay independent of paint masks and both effect stacks validate their own dabs',()=>{
  const base={color:'#283343',metallic:.1,roughness:.6};
  const stroke={points:[[.2,.3]],radius:.01,color:'#ff8822',opacity:1,value:.8,erase:false};
  const make=()=>[newMaskEffect('fill'),{...newMaskEffect('paint'),brushes:[structuredClone(stroke)]}];
  const geometryMask={enabled:true,exclude:false,objects:[2,5]};
  const coat={id:'shell',kind:'fill',name:'外壳',visible:true,opacity:1,values:base,
    channels:{color:true,metallic:false,roughness:true},geometryMask,maskBase:0,maskEffects:make(),layerEffects:make()};
  const doc={source:{material:'Primary'},paint:{base,layers:[coat],assets:{}}};
  assert.deepEqual(validateProjectPaint(doc),[0]);
  const patch=editMaterialProperties('materialUpdate',[coat],{targetId:coat.id},{geometryMask:null},coat);
  assert.deepEqual(patch.fields,{geometryMask:null});
  assert.deepEqual(coat.maskEffects,make());
  geometryMask.objects.push(-1);
  assert.throws(()=>validateProjectPaint(doc),/几何蒙版/);
  geometryMask.objects=[];
  for(const prop of ['maskEffects','layerEffects']){
    coat[prop][1].brushes[0].points[0][0]=1.1;
    assert.throws(()=>validateProjectPaint(doc),/笔触/);
    coat[prop]=make().reverse();
  }
  assert.deepEqual(validateProjectPaint(doc),[0]);
});
