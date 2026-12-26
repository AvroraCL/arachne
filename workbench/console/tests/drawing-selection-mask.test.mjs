import test from 'node:test';
import assert from 'node:assert/strict';
import {rememberSelectionAlpha,selectionMask} from '../public/drawing-selection-mask.mjs';

function sample({board={},layer={},request={},image={}}={}){
  const source={id:'source',kind:'image',asset:'mark',x:.375,y:.5,scale:.5,rotation:0,stretch:[1,1],...layer};
  const canvas={width:8192,height:4096,layers:[source],...board};
  const region={rect:[.15,.4,.5,.6],outline:{},coverage:'stable'};
  const assets={mark:{width:4096,height:2048,...image}};
  rememberSelectionAlpha(region,{source:'alpha',layerId:source.id,operation:'replace',...request},canvas,assets);
  return {source,canvas,region,assets,mask:(reveal=true)=>selectionMask(region,reveal,canvas,assets)};
}

test('a layer selection remembers its own alpha asset and placement, independently of the current layer',()=>{
  const {source,canvas,assets,mask}=sample();
  const raster={asset:'mark',channel:'alpha',rect:[.125,.375,.625,.625]};
  assert.deepEqual(mask(),{action:'updateLayer',patch:{maskEnabled:true,maskBase:0,maskRaster:raster}});
  source.x=.7;source.asset='other';
  canvas.layers=[];
  assert.deepEqual(mask(false),{action:'updateLayer',patch:{maskEnabled:true,maskBase:1,maskRaster:{...raster,inverted:true}}});
  delete assets.mark;
  assert.deepEqual(mask(),{action:'createMask',reveal:true,rect:[.15,.4,.5,.6],coverage:'stable'});
});

test('resampling, a different selection with identical 4K coverage, and canvas changes invalidate the alpha shortcut',()=>{
  const {canvas,assets,region,mask}=sample();
  assert.equal(selectionMask({...region,outline:{}},true,canvas,assets).action,'createMask');
  assert.equal(selectionMask({...region,feather:1},true,canvas,assets).action,'createMask');
  assert.equal(selectionMask({...region,coverage:'new'},true,canvas,assets).action,'createMask');
  canvas.frame=[512,1024,3584,2048];
  assert.equal(mask().action,'createMask');
  assert.deepEqual(selectionMask(null,false,canvas,assets),{action:'createMask',reveal:false});
});

test('coverage remains authoritative for altered masks, partial crops and unsupported sources',()=>{
  for(const options of [
    {request:{operation:'add'}},{request:{operation:'intersect'}},{request:{operation:'subtract'}},
    {request:{source:'visibleAlpha'}},{request:{source:'mask'}},{board:{width:4096}},
    {layer:{x:.05}},{layer:{warp:{}}},{layer:{embedded:{}}},{layer:{kind:'pixel'}},
    {layer:{rotation:5}},{layer:{stretch:[-1,1]}},{layer:{styles:{shadow:{enabled:true}}}},
    {image:{width:2048,height:1024}}
  ])assert.equal(sample(options).mask().action,'createMask',JSON.stringify(options));
});
