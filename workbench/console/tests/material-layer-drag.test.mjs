import assert from 'node:assert/strict';
import test from 'node:test';
import {materialLayerDrop} from '../public/material-layer-drag.mjs';
import {applyMaterialLayerArrangement,planMaterialLayers} from '../public/material-layer-plan.mjs';
import {paintAnchorSources} from '../public/paint-layer-tree.mjs';
import {smartMaterialPlacement} from '../public/smart-material-placement.mjs';
import {newMaskEffect} from '../public/paint-mask-effects.mjs';
import {validateProjectPaint} from '../paint.mjs';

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
 assert.deepEqual(planMaterialLayers('materialCopy',anchors,{targetId:'folder'}).anchors,[[],[],[[1,2]],[]]);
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
