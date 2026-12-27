import test from 'node:test';
import assert from 'node:assert/strict';
import {nativeSelectionBounds,nativeSelectionDelta,nativeSelectionMove,nativeSelectionSize,nativeSelectionStack,rememberSelectionAlpha,rememberInverseSelection,savedSelectionMask,savedSelectionStack,selectionMask} from '../public/drawing-selection-mask.mjs';

function sample({board={},layer={},request={},image={},nativeSize}={}){
  const source={id:'source',kind:'image',asset:'mark',x:.375,y:.5,scale:.5,rotation:0,stretch:[1,1],...layer};
  const canvas={width:8192,height:4096,layers:[source],...board};
  const region={rect:[.15,.4,.5,.6],outline:{},coverage:'stable',nativeSize};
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

test('coverage remains authoritative for altered masks, empty crops and unsupported sources',()=>{
  for(const options of [
    {request:{operation:'add'}},{request:{operation:'intersect'}},{request:{operation:'subtract'}},
    {request:{source:'visibleAlpha'}},{request:{source:'mask'}},{board:{width:4096}},
    {layer:{x:-.5}},{layer:{warp:{}}},{layer:{embedded:{}}},{layer:{kind:'pixel'}},
    {layer:{styles:{shadow:{enabled:true}}}},
    {image:{width:2048,height:1024}}
  ])assert.equal(sample(options).mask().action,'createMask',JSON.stringify(options));
});

test('explicit inverse complements the saved raster and default, never the current layer or a feathered selection',()=>{
  const {source,canvas,region,assets,mask}=sample();
  source.x=.7;
  const inverse={...region,outline:{},coverage:'inverse'},again={...region,outline:{}};
  rememberInverseSelection(inverse,region);
  assert.deepEqual(selectionMask(inverse,true,canvas,assets),mask(false));
  assert.deepEqual(selectionMask(inverse,false,canvas,assets),mask(true));
  rememberInverseSelection(again,inverse);
  assert.deepEqual(selectionMask(again,true,canvas,assets),mask(true));
  const feathered={...inverse,outline:{}};
  rememberInverseSelection(feathered,{...region,feather:2});
  assert.equal(selectionMask(feathered,true,canvas,assets).action,'createMask');
});

test('a native bitmap selection remembers covered and outside values even at 16-bit depth below 4K',()=>{
  const raster={asset:'mark',rect:[.375,.375,.625,.625],channel:'gray',inverted:true};
  const layer={kind:'pixel',maskRaster:raster,maskBase:1,maskEnabled:false,visible:false};
  const fromMask=extra=>sample({request:{source:'mask'},board:{width:2048,height:2048,bitDepth:16},
    layer:{...layer,...extra},image:{width:1024,height:1024}});
  const {source,mask}=fromMask();
  source.maskRaster={};source.maskBase=0;
  assert.deepEqual(mask().patch,{maskEnabled:true,maskBase:1,maskRaster:raster});
  assert.deepEqual(mask(false).patch,{maskEnabled:true,maskBase:0,
    maskRaster:{asset:'mark',rect:raster.rect,channel:'gray'}});
  for(const edit of [{maskFeather:2},{maskDensity:0},{maskTransform:[1,0,0,1,1,1]},
    {maskWarpSteps:[{}]},{maskGradient:{}},{maskStrokes:[{}]}])
    assert.equal(fromMask(edit).mask().action,'createMask');
});

test('rotation, reflection and nonuniform scaling retain the original local alpha and frozen pose',()=>{
  const {source,mask}=sample({layer:{rotation:90,stretch:[-1,.6]},image:{width:1024,height:512}});
  const patch=mask().patch;
  assert.deepEqual(patch.maskRaster,{asset:'mark',rect:[0,0,1,1],channel:'alpha'});
  const pose=patch.maskTransform;
  for(const [i,n] of [0,-.5,-.15,0,.45,.75].entries())assert.ok(Math.abs(pose[i]-n)<1e-12);
  source.rotation=0;source.stretch=[1,1];source.asset='changed';
  const hidden=mask(false).patch;
  assert.deepEqual(hidden.maskTransform,pose);
  assert.equal(hidden.maskBase,1);
  assert.equal(hidden.maskRaster.inverted,true);
  pose[0]=5;
  assert.deepEqual(mask().patch.maskTransform,hidden.maskTransform);
});

test('a transformed bitmap can be sampled again, but never leaks pixels outside the crop',()=>{
  const {mask}=sample({layer:{rotation:18,scale:.34,stretch:[.65,-1.12]}});
  const patch=mask().patch;
  const fromMask=board=>sample({request:{source:'mask'},layer:{kind:'pixel',...structuredClone(patch)},board});
  const {source,mask:copy}=fromMask();
  const retained=copy().patch;
  assert.deepEqual(retained,patch);
  source.maskTransform[4]=.8;
  assert.deepEqual(copy().patch,retained);
  assert.equal(fromMask({frame:[1440,1440,1240,1240]}).mask().action,'captureClippedMask');
  assert.equal(sample({layer:{rotation:90,stretch:[1,1]},board:{frame:[0,1200,4096,1600]}}).mask().action,'captureClippedMask');
});

test('partly visible layers request a bounded snapshot before mask transforms',()=>{
  for(const layer of [{x:.05},{rotation:45},{stretch:[-2,1]}]){
    const {mask}=sample({layer});
    assert.equal(mask().action,'captureClippedMask');
    assert.equal(mask(false).action,'captureClippedMask');
    assert.equal(mask(false).patch.maskRaster.inverted,true);
  }
});

test('only pixel-aligned original selections display their measured 8K footprint',()=>{
  const {region}=sample({nativeSize:[1,256]});
  const state={canvasRect:[0,.25,1,.75],canvasSize:[8192,4096]};
  assert.deepEqual(nativeSelectionSize(region,state),[1,256]);
  assert.equal(nativeSelectionSize(sample().region,state),undefined);
  assert.equal(nativeSelectionSize(region,{...state,canvasSize:[4096,2048]}),undefined);
  assert.equal(nativeSelectionSize(region,{...state,canvasRect:[0,0,1,.5]}),undefined);
  assert.equal(nativeSelectionSize({...region,feather:1},state),undefined);
  assert.equal(nativeSelectionSize({...region,coverage:'other'},state),undefined);
  const inverse={outline:{},coverage:'inverse'};
  rememberInverseSelection(inverse,region);
  assert.equal(nativeSelectionSize(inverse,state),undefined);
});

test('inverse keeps detached lines, and double inversion restores native dimensions only for matching coverage',()=>{
  const {region,mask,canvas,assets}=sample({nativeSize:[677,256]});
  Object.assign(region.outline,{path:'M131 248V264M132 248V264',size:512});
  const state={canvasRect:[0,.25,1,.75],canvasSize:[8192,4096]};
  const inverse={outline:{path:'fallback',size:512},coverage:'inverse',rect:state.canvasRect};
  rememberInverseSelection(inverse,region,state.canvasRect);
  assert.equal(inverse.outline.path,'M0 128H512M0 384H512M0 128V384M512 128V384'+region.outline.path);
  assert.deepEqual(selectionMask(inverse,true,canvas,assets),mask(false));
  const twice={...region,outline:{path:'coarse',size:512}};
  rememberInverseSelection(twice,inverse,state.canvasRect);
  assert.deepEqual(nativeSelectionSize(twice,state),[677,256]);
  assert.deepEqual(twice.outline,region.outline);
  const edited={...twice,coverage:'modified',outline:{path:'edited',size:512}};
  rememberInverseSelection(edited,inverse,state.canvasRect);
  assert.equal(edited.outline.path,'edited');
  assert.equal(selectionMask(edited,true,canvas,assets).action,'createMask');
  const edge={...inverse,outline:{path:'touching',size:512}};
  rememberInverseSelection(edge,{...region,rect:[0,.25,1,.5]},state.canvasRect);
  assert.equal(edge.outline.path,'touching');
  const changed={...inverse,outline:{path:'cropped',size:512}};
  rememberInverseSelection(changed,region,[0,0,1,1]);
  assert.equal(selectionMask(changed,true,canvas,assets).action,'createMask');
});

test('native nudges retain image and mask precision and never uncover an initially cropped source',()=>{
  const state={canvasRect:[0,.25,1,.75],canvasSize:[8192,4096]};
  const step=1/8192;
  const options={nativeSize:[1,256],layer:{x:.5,scale:1},image:{width:8192,height:4096}};
  const {canvas,assets,region}=sample(options);
  assert.deepEqual(nativeSelectionDelta(region,state,78.5*step,-78.5*step),[79*step,-79*step]);
  const shift=nativeSelectionMove(region,state,[step,0]);
  assert.deepEqual(shift.nativeMask.maskRaster.rect,[step,.25,1+step,.75]);
  const moved={...region,outline:{}};
  rememberSelectionAlpha(moved,shift,canvas,assets);
  assert.equal(selectionMask(moved,true,canvas,assets).action,'captureClippedMask');
  assert.deepEqual(nativeSelectionMove(moved,state,[-step,0]).nativeMask.maskRaster.rect,state.canvasRect);
  const cropped=sample({...options,layer:{x:.49,scale:1}});
  const cropMove=nativeSelectionMove(cropped.region,state,[step,0]);
  assert.deepEqual(cropMove.nativeStack[0].offset,[1,0]);
  assert.deepEqual(cropMove.nativeStack[0].mask,cropped.mask().patch);
  assert.equal(nativeSelectionMove({...region,feather:2},state,[step,0]),undefined);
  const turned=sample({...options,layer:{rotation:20,stretch:[-1,.5],scale:.27}});
  const draft=nativeSelectionMove(turned.region,state,[-step,step]);
  const matrix=turned.mask().patch.maskTransform;
  assert.deepEqual(draft.nativeMask.maskTransform,matrix.map((n,i)=>n+(i===4?-step:i===5?step:0)));
});


test('native mask combination preserves frozen transforms and applies inverse to the combined result',()=>{
  const {source,region,canvas,assets}=sample({nativeSize:[677,256]});
  const request={source:'alpha',operation:'add',layerId:'source'};
  source.x+=1/8192;
  const nativeStack=nativeSelectionStack(region,request,canvas,assets);
  assert.equal(nativeStack.length,2);
  assert.equal(nativeStack[1].mask.maskRaster.rect[0]-nativeStack[0].mask.maskRaster.rect[0],1/8192);
  const joined={...region,outline:{},nativeSize:[678,256]};
  rememberSelectionAlpha(joined,{...request,nativeStack},canvas,assets);
  const inverse={...joined,outline:{},coverage:'inverse'};
  rememberInverseSelection(inverse,joined);
  const next=nativeSelectionStack(inverse,{...request,operation:'subtract'},canvas,assets);
  assert.deepEqual(next.map(s=>[s.operation,s.invert]),[['replace',false],['add',true],['subtract',false]]);
  assert.equal(nativeStack[1].invert,false);
  const hide=selectionMask(joined,false,canvas,assets);
  assert.equal(hide.action,'captureClippedMask');
  assert.deepEqual(hide,selectionMask(inverse,true,canvas,assets));
  assert.equal(nativeSelectionStack({...region,feather:2},request,canvas,assets),undefined);
  assert.equal(nativeSelectionStack(region,request,{...canvas,width:4096},assets),undefined);
  assert.equal(nativeSelectionStack(region,request,{...canvas,width:7680},assets),undefined);
  assert.equal(nativeSelectionStack(region,{...request,source:'visibleAlpha'},canvas,assets),undefined);
  const state={canvasRect:[0,.25,1,.75],canvasSize:[8192,4096]};
  const shift=nativeSelectionMove(joined,state,[1/8192,0]);
  assert.equal(shift.nativeStack.length,2);
  assert.deepEqual(shift.nativeStack.at(-1).offset,[1,0]);
  const moved={...joined,outline:{},nativeOrigin:[1,2048]};
  rememberSelectionAlpha(moved,shift,canvas,assets);
  assert.deepEqual(nativeSelectionBounds(moved,state),[1/8192,.25,679/8192,2304/8192]);
  const back=nativeSelectionMove(moved,state,[-1/8192,0]);
  assert.equal(back.nativeStack.length,2);
  assert.deepEqual(back.nativeStack.at(-1).offset,[0,0]);
});

test('native feather remains editable without blurring the stored source or individual combined masks',()=>{
  const {region,canvas,assets,mask}=sample({nativeSize:[677,256]});
  const soft={...region,feather:2};
  const edit=selectionMask(soft,true,canvas,assets);
  assert.deepEqual(edit.patch,{...mask().patch,maskFeather:2});
  const nativeStack=nativeSelectionStack(region,{source:'alpha',layerId:'source',operation:'add'},canvas,assets);
  const joined={...soft,outline:{}};
  rememberSelectionAlpha(joined,{nativeStack},canvas,assets);
  const capture=selectionMask(joined,true,canvas,assets);
  assert.equal(capture.action,'captureClippedMask');
  assert.equal(capture.patch.maskFeather,2);
  assert.ok(capture.nativeStack.every(step=>step.mask.maskFeather===undefined));
  assert.equal(selectionMask({...soft,coverage:'other'},true,canvas,assets).action,'createMask');
});

test('named selections retain source precision only for native, unmodified board snapshots',()=>{
  const {region,canvas,assets}=sample({nativeSize:[677,256]});
  const stack=savedSelectionStack({...region,feather:4},canvas);
  assert.equal(stack.length,1);
  assert.equal(stack[0].mask.maskRaster.asset,'mark');
  assert.equal(stack[0].mask.maskFeather,undefined);
  assert.equal(savedSelectionStack({...region,coverage:'changed'},canvas),undefined);
  assert.equal(savedSelectionStack(region,{...canvas,width:4096}),undefined);
  assert.equal(savedSelectionStack(region,{...canvas,width:7680}),undefined);
  assert.equal(savedSelectionMask(region,canvas,assets),undefined);
  const asset='f'.repeat(64),frame=[0,.25,1,.75];
  const saved={...region,outline:{nativeMask:{asset,frame,coverage:region.coverage}}};
  assert.throws(()=>savedSelectionMask(saved,canvas,assets),/原精度蒙版/);
  assets[asset]={id:asset,sha256:asset,width:8192,height:4096};
  assert.deepEqual(savedSelectionMask(saved,canvas,assets),{maskRaster:{asset,channel:'gray',rect:frame}});
  assert.throws(()=>savedSelectionMask({...saved,coverage:'new'},canvas,assets),/原精度蒙版/);
  assert.throws(()=>savedSelectionMask(saved,{...canvas,frame:[0,0,4096,2048]},assets),/画布尺寸/);
  assets[asset].sha256='0'.repeat(64);
  assert.throws(()=>savedSelectionMask(saved,canvas,assets),/原精度蒙版/);
});

test('16-bit named selections keep grayscale samples even on the regular editing grid',()=>{
  const {region,canvas,mask}=sample({board:{width:4096,height:2048,bitDepth:16}});
  const soft={...region,feather:3};
  assert.deepEqual(savedSelectionStack(soft,canvas),[{operation:'replace',invert:false,mask:mask().patch}]);
  assert.equal(savedSelectionStack(soft,{...canvas,bitDepth:8}),undefined);
  assert.equal(savedSelectionStack(soft,{...canvas,width:4000}),undefined);
});
