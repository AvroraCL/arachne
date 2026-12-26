import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createPaintColors,maskGray,grayColor,normalizePaintHex,paintHsv,paintHex} from '../public/paint-colors.mjs';
import {writePickerField} from '../public/image-display-rgb.mjs';
import {planMaterialThumbnails} from '../public/paint-mask-thumbnails.mjs';
import {processThumbnailPreview} from '../public/uv-selection-geometry.mjs';

const thumbnailKey=(doc,layer,mask=false)=>planMaterialThumbnails({
  ...doc,paint:{...doc.paint,layers:[layer]}
},[{id:layer.id,mask}]).entries[0].key;

test('foreground/background swap and reset stay independent between paint and mask',()=>{
  const colors=createPaintColors();colors.set('paint','foreground','#EE3300');colors.set('paint','background','#0033ff');
  colors.swap();assert.deepEqual(colors.pair(),{foreground:'#0033ff',background:'#ee3300'});
  colors.swap('mask');assert.equal(colors.pair('mask').foreground,'#ffffff');
  colors.reset('mask');assert.deepEqual(colors.pair('mask'),{foreground:'#000000',background:'#ffffff'});
  assert.equal(colors.pair().foreground,'#0033ff');
  colors.reset();assert.equal(colors.pair().foreground,'#000000');
});

test('paint thumbnails follow actual strokes and masks while ignoring names, visibility and downstream shaders',()=>{
  const layer={id:'layer',kind:'paint',values:{color:'#ff0000'},opacity:1,strokes:[],maskStrokes:[]};
  const doc={id:'project',source:{files:{model:'fingerprint'}},paint:{layers:[layer],base:{color:'#ffffff'}}};
  const key=thumbnailKey(doc,layer);
  assert.equal(thumbnailKey(doc,{...layer,name:'renamed',visible:false,locked:true,parentId:'folder'}),key);
  assert.equal(thumbnailKey({...doc,paint:{...doc.paint,base:{color:'#000000'},materialGraph:{nodes:[]}}},layer),key);
  assert.notEqual(thumbnailKey(doc,{...layer,strokes:[{values:{color:'#0000ff'}}]}),key);
  assert.notEqual(thumbnailKey(doc,{...layer,maskEnabled:false}),key);
  assert.notEqual(thumbnailKey(doc,{...layer,opacity:.5}),key);
  assert.notEqual(thumbnailKey({...doc,modeling:{steps:[{matrix:[1]}]}},layer),key);
});
test('mask colors use gray values; saved preferences normalize without sharing mutable state',()=>{
  assert.equal(maskGray('#000000'),0);assert.equal(maskGray('#ffffff'),1);assert.equal(grayColor('#ff0000'),'#363636');
  const colors=createPaintColors({paint:{foreground:'bad',background:'#ABCDEF'},mask:{foreground:'#ff0000'}});
  assert.equal(colors.pair().foreground,'#000000');assert.equal(colors.pair().background,'#abcdef');
  assert.equal(colors.pair('mask').foreground,'#363636');
  const copy=colors.snapshot();copy.paint.foreground='#ffffff';assert.equal(colors.pair().foreground,'#000000');
  assert.throws(()=>colors.set('paint','foreground','red'));
});
test('color picker preserves exact RGB through HSV conversion and accepts shorthand HEX',()=>{
  assert.equal(normalizePaintHex(' #AbC '),'#aabbcc');
  assert.equal(normalizePaintHex('cc33a0'),'#cc33a0');
  assert.equal(normalizePaintHex('orange'),null);
  for(const hex of ['#000000','#ffffff','#ff0000','#00ff00','#0000ff','#53c7af','#c49100','#b017b0','#010101'])
    assert.equal(paintHex(paintHsv(hex)),hex);
  assert.equal(paintHex({h:360,s:1,v:1}),'#ff0000');
});
test('fused picker fields match the original HSV and ICC pixels on sRGB and P3 displays',()=>{
  const width=256,height=133,rgba=new Uint8ClampedArray(width*height*4);
  const cases=[
    ['acescg','srgb',212.7,'c302aee1cfce8387b427402c1407b526bb12f9ecb1014a25b434aa7d2a56e5d7'],
    ['acescg','display-p3',212.7,'21b9346f2f47b93477b1eaf4cbeee4e434d2988146a3196f4509dbdd8ee4d858'],
    ['display-p3','srgb',123,'ce38b9426005bde0aa535392896ccbe9e900d94a5572ca29032b17d38dc78083'],
    ['display-p3','display-p3',123,'e686320a73d3e261fbddd7a06cb525bba9792c8f474e3c5867cf423a638352b8']
  ];
  for(const [space,display,hue,expected] of cases){
    writePickerField(rgba,width,height,hue,space,display);
    assert.equal(createHash('sha256').update(rgba).digest('hex'),expected);
  }
});
test('mask thumbnail caches ignore paint color/opacity but invalidate changed masks and geometry',()=>{
  const layer={id:'layer',kind:'paint',mask:null,maskBase:1,maskStrokes:[],values:{color:'#ff0000'},opacity:1};
  const doc={id:'project',source:{files:{model:'fingerprint'}},paint:{layers:[layer]}};
  const maskKey=(doc,layer)=>thumbnailKey(doc,layer,true);
  const key=maskKey(doc,layer);
  assert.equal(maskKey(doc,{...layer,values:{color:'#000000'},opacity:.5,maskEnabled:false}),key);
  assert.notEqual(maskKey(doc,{...layer,maskStrokes:[{value:0,uv:true,stamps:[[.5,.5]]}]}),key);
  assert.notEqual(maskKey({...doc,modeling:{steps:[{matrix:[1]}]}},layer),key);
  assert.notEqual(maskKey(doc,{...layer,maskEffects:[{kind:'invert',enabled:true,opacity:1}]}),key);
  const anchored={...layer,maskEffects:[{id:'effect',kind:'anchor',source:'undercoat'}]};
  assert.notEqual(maskKey({...doc,revision:2},anchored),maskKey({...doc,revision:3},anchored));
  assert.equal(maskKey(doc,anchored),maskKey(doc,{...anchored,maskEffects:[{...anchored.maskEffects[0],id:'copy'}]}));
});

test('micro-relief mask and layer thumbnails follow changes to the height and normal layers below',()=>{
  const top={id:'edge',kind:'fill',channels:{color:true},maskEffects:[{kind:'microRelief',enabled:true,opacity:1}]};
  const keys=revision=>planMaterialThumbnails({
    id:'panel',revision,source:{files:{}},paint:{layers:[{id:'height',kind:'paint'},top]}
  },[true,false].map(mask=>({id:top.id,mask}))).entries.map(item=>item.key);
  const before=keys(1),after=keys(2);
  assert.deepEqual(keys(1),before);
  assert.notEqual(before[0],after[0]);
  assert.notEqual(before[1],after[1]);
});

test('layer previews select enabled channels and isolate mask and document caches',()=>{
  const layer={id:'fill',kind:'fill',channels:{color:true,roughness:true},documentMaps:{color:'drawing'}};
  const doc={id:'example',source:{files:{}},paint:{layers:[layer]}};
  const entry=(channel,mask=false,revision=1)=>planMaterialThumbnails({...doc,revision},[{id:layer.id,mask,channel}]).entries[0];
  assert.equal(entry('roughness').channel,'roughness');
  assert.equal(entry('metallic').channel,'color');
  assert.notEqual(entry('roughness').key,entry('color').key);
  assert.equal(entry('roughness',true).key,entry('color',true).key);
  assert.notEqual(entry('color').key,entry('color',false,2).key);
});

test('material thumbnails resume after painting and drop obsolete work on a revision switch',()=>{
  const layer={id:'paint',kind:'paint',maskStrokes:[],channels:{roughness:true,normal:true}};
  const doc={id:'fixture',revision:1,source:{files:{}},paint:{layers:[layer]}};
  const color={id:layer.id,mask:false},mask={...color,mask:true};
  const queue=request=>processThumbnailPreview({material:request});
  const take=(allowed=true)=>queue({take:{allowed}});
  const finish=(key,result)=>queue({finish:{key,result}});
  const {entries:[first,second]}=planMaterialThumbnails(doc,[color,mask],true);
  assert.deepEqual(take(false),{wait:true});
  assert.equal(take().item.channel,'roughness');
  assert.equal(take(),null);
  const continued={...doc,revision:2};
  assert.equal(planMaterialThumbnails(continued,[color,mask],true).cancel,false);
  finish(first.key,'paused');
  assert.equal(take().item.revision,2);
  finish(first.key,'ready');
  assert.equal(take().item.key,second.key);
  assert.equal(planMaterialThumbnails(continued,[color],true).cancel,true);
  finish(second.key,'discarded');
  assert.equal(take(),null);
  assert.equal(planMaterialThumbnails(continued,[color]).entries[0].ready,true);
  queue('clear');
});
