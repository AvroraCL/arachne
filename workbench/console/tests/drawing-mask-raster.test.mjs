import test from 'node:test';
import assert from 'node:assert/strict';
import {imageDocumentOperation,validateImageDocuments,hasImageLayerMask,imageLayerAssets} from '../public/image-documents.mjs';
import {prepareImageSelection,prepareImagePreview,prepareImageSample} from '../public/image-layer-tree.mjs';
import {layeredImagePlan} from '../public/drawing-layered-plan.mjs';
import {imageLayoutTargets,maskLayoutBounds,maskLayoutTransform} from '../public/image-layout.mjs';
import {processThumbnailPreview as thumbnail,mapLayoutPoints} from '../public/uv-selection-geometry.mjs';
import {restoreArchivedPaint} from '../public/paint-delivery-options.mjs';

const asset='a'.repeat(64),photo='b'.repeat(64),rect=[-.2,.05,.7,1.01];
const edit=(paint,action,fields={})=>imageDocumentOperation(paint,{op:'image',documentId:'sheet',action,...fields});
const validate=paint=>validateImageDocuments(paint,{checkStroke:s=>assert.ok(s.uv)});
function fixture(){
  const paint={layers:[],workingColorSpace:'display-p3',assets:{
    [asset]:{file:'paint-'+asset+'.png',width:800,height:96},
    [photo]:{file:'paint-'+photo+'.png',width:1024,height:512}
  }};
  edit(paint,'create');
  edit(paint,'addLayer',{layerId:'logo',kind:'image',patch:{
    asset:photo,maskRaster:{asset,rect},maskBase:.25,maskEnabled:true,maskDensity:.8,maskFeather:1
  }});
  return paint;
}

test('mask coverage may extend outside the editing grid and round-trips through project restore',()=>{
  const paint=fixture();
  validate(paint);
  const restored=restoreArchivedPaint(paint);
  validate(restored);
  const [layer]=restored.imageDocuments.sheet.layers;
  assert.deepEqual(layer.maskRaster,{asset,rect});
  assert.deepEqual(imageLayerAssets(layer),[photo,asset]);
  assert.equal(hasImageLayerMask(layer),true);
});

test('drawing validation rejects missing mask data and damaged coverage metadata',()=>{
  for(const patch of [{asset:'../missing.png'},{asset:'c'.repeat(64)},{rect:[0,0,1,0]},{rect:[0,0,1,33]},
    {rect:[0,0,1]},{rect:[1,0,.5,1]},{rect:[0,0,'1',1]},{inverted:1},{channel:'r'},{channel:null},{extra:true}]){
    const paint=fixture();
    Object.assign(paint.imageDocuments.sheet.layers[0].maskRaster,patch);
    assert.throws(()=>validate(paint),/蒙版底图/);
  }
  const paint=fixture();
  for(const width of [0,.5,8193]){
    paint.assets[asset].width=width;
    assert.throws(()=>validate(paint),/蒙版底图/);
  }
});

test('bitmap mask editing preserves strokes, gradients, default coverage and disabled masks',()=>{
  const paint=fixture(),layerId='logo',layer=paint.imageDocuments.sheet.layers[0];
  edit(paint,'updateLayer',{layerId,patch:{maskEnabled:false}});
  assert.equal(layer.maskStrokes,undefined);
  assert.ok(hasImageLayerMask(layer));
  assert.throws(()=>edit(paint,'createMask',{layerId,reveal:true}),/已有蒙版/);
  edit(paint,'updateLayer',{layerId,patch:{maskGradient:{
    kind:'linear',start:[.2,.5],end:[.8,.5],colors:['#000000','#cccccc'],alpha:[1,.7]
  }}});
  edit(paint,'stroke',{layerId,target:'mask',stroke:{uv:true,rect:[.1,.2,.5,.6],value:.25,opacity:1}});
  assert.equal(layer.maskEnabled,true);
  const original=structuredClone(layer);
  edit(paint,'invertMask',{layerId});
  assert.deepEqual(layer.maskRaster,{asset,rect,inverted:true});
  assert.equal(layer.maskBase,.75);
  assert.equal(layer.maskStrokes[0].value,.75);
  assert.deepEqual(layer.maskGradient.colors,['#ffffff','#333333']);
  validate(paint);
  edit(paint,'invertMask',{layerId});
  assert.deepEqual(layer,original);
  edit(paint,'removeMask',{layerId});
  assert.equal(hasImageLayerMask(layer),false);
  assert.deepEqual(imageLayerAssets(layer),[photo]);
  validate(paint);
});

test('copying a bitmap mask to a group and copying the whole group keep metadata independent',()=>{
  const paint=fixture(),layers=paint.imageDocuments.sheet.layers;
  edit(paint,'groupLayers',{layerId:'folder',layerIds:['logo']});
  edit(paint,'transferMask',{sourceLayerId:'logo',layerId:'folder',copy:true});
  const group=layers.find(l=>l.id==='folder'),logo=layers.find(l=>l.id==='logo');
  edit(paint,'invertMask',{layerId:'folder'});
  assert.deepEqual(logo.maskRaster,{asset,rect});
  assert.deepEqual(group.maskRaster,{asset,rect,inverted:true});
  edit(paint,'duplicateLayers',{layerIds:['folder'],copyIds:['copy']});
  edit(paint,'invertMask',{layerId:'copy'});
  assert.equal(group.maskRaster.inverted,true);
  assert.deepEqual(paint.imageDocuments.sheet.layers.find(l=>l.id==='copy').maskRaster,{asset,rect});
  edit(paint,'transferMask',{sourceLayerId:'folder',layerId:'logo',copy:false});
  assert.equal(hasImageLayerMask(group),false);
  assert.equal(logo.maskRaster.inverted,true);
  validate(paint);
});

test('disabled bitmap masks follow linked transforms and warp, and can move independently',()=>{
  const paint=fixture(),layerId='logo',layers=paint.imageDocuments.sheet.layers,layer=layers[0];
  const patch=patch=>edit(paint,'updateLayer',{layerId,patch});
  patch({maskEnabled:false});
  assert.deepEqual(imageLayoutTargets(layers,[layerId]).masks,[layer]);
  patch({x:.625});
  assert.deepEqual(layer.maskTransform,[1,0,0,1,.125,0]);
  patch({warp:{mode:'distort',points:[[0,0],[1,.04],[.95,1],[.02,.96]]}});
  assert.equal(layer.maskWarpSteps.length,1);
  patch({maskLinked:false,x:.25});
  assert.deepEqual(imageLayoutTargets(layers,[layerId]).masks,[]);
  assert.deepEqual(layer.maskTransform,[1,0,0,1,.125,0]);
  edit(paint,'transformMask',{layerId,transform:{pivot:[.5,.5],offset:[0,.25],angle:0,scale:[1,1]}});
  assert.deepEqual(layer.maskTransform,[1,0,0,1,.125,.25]);
  assert.deepEqual(layer.maskRaster,{asset,rect});
  validate(paint);
});

test('preview, selection and cached thumbnails resolve the correct mask assets',()=>{
  const paint=fixture(),layers=paint.imageDocuments.sheet.layers,layer=layers[0];
  const input={hasBefore:false,moving:false,resolution:64,view:[4096,4096,4096,4096],isolated:'logo'};
  assert.deepEqual(prepareImagePreview(layers,input).assets,[photo,asset]);
  const inspect=prepareImagePreview(layers,{...input,inspect:'logo'});
  assert.deepEqual(inspect.assets,[asset]);
  assert.deepEqual(inspect.layers[0].maskRaster,{asset,rect});
  const key=mask=>thumbnail({plan:{projectId:'project',documentId:'sheet',layerId:'logo',
    layer,revision:2,mask,colorSpace:'display-p3',displaySpace:'srgb'}}).key;
  const before=[key(false),key(true)];
  edit(paint,'invertMask',{layerId:'logo'});
  assert.notEqual(before[0],key(false));
  assert.notEqual(before[1],key(true));
  const after=key(true);
  layer.maskRaster.rect=[0,0,.5,.5];
  assert.notEqual(after,key(true));
  edit(paint,'updateLayer',{layerId:'logo',patch:{maskEnabled:false}});
  const selected=prepareImageSelection(layers,'mask','logo');
  assert.deepEqual(selected.assets,[asset]);
  assert.deepEqual(selected.layers[0].maskRaster,layer.maskRaster);
  const cut=prepareImageSample([{...layer,kind:'pixel',asset:undefined,raster:photo}],
    {kind:'clipboard',target:'logo',targetSpecified:true,merged:false,cut:true});
  assert.deepEqual(cut.assets,[photo]);
  assert.equal(cut.layers[0].maskRaster,undefined);
});

test('PSD layer and group masks retain their own offset in top-down grid coordinates',()=>{
  const paint=fixture(),documentId='psd';
  const mask={file:'mask.png',x:0,y:5,base:0,density:.9,feather:.5,enabled:true};
  const common={blend:'normal',visible:true,opacity:1};
  const stack={width:18,height:14,layers:[{...common,mask:{...mask,x:-1,enabled:false},
    children:[{...common,x:-2,y:4,file:'color.png',mask}]}]};
  paint.assets[photo].width=11;paint.assets[photo].height=7;
  paint.assets[asset].width=6;paint.assets[asset].height=4;
  const assets={'mask.png':{...paint.assets[asset],id:asset},'color.png':{...paint.assets[photo],id:photo}};
  const {ops}=layeredImagePlan({documentId,stack,assets,name:'Offset mask',working:paint.workingColorSpace});
  for(const op of ops)imageDocumentOperation(paint,op);
  validate(paint);
  const [group,child]=paint.imageDocuments[documentId].layers;
  assert.deepEqual(child.maskRaster.rect.map(v=>v*4096),[2039,2046,2045,2050]);
  assert.deepEqual(group.maskRaster.rect.map(v=>v*4096),[2038,2046,2044,2050]);
  assert.equal(group.maskEnabled,false);
  assert.equal(child.maskDensity,.9);
  assert.equal(child.maskFeather,.5);
  assert.ok(hasImageLayerMask(group));
});

test('reusing a source image as gray or alpha coverage shares the asset and invalidates both previews',()=>{
  const paint=fixture(),layers=paint.imageDocuments.sheet.layers,layer=layers[0];
  const set=channel=>edit(paint,'updateLayer',{layerId:'logo',patch:{maskRaster:{asset:photo,channel,rect}}});
  const key=mask=>thumbnail({plan:{projectId:'project',documentId:'sheet',layerId:'logo',
    layer,revision:1,mask,colorSpace:'display-p3',displaySpace:'srgb'}}).key;
  set('gray');validate(paint);
  const imageKey=key(false),maskKey=key(true);
  set('alpha');validate(paint);
  assert.notEqual(key(false),imageKey);
  assert.notEqual(key(true),maskKey);
  assert.deepEqual(prepareImagePreview(layers,{hasBefore:false,moving:false,resolution:256}).assets,[photo]);
  const restored=restoreArchivedPaint(paint);
  assert.deepEqual(restored.imageDocuments.sheet.layers[0].maskRaster,{asset:photo,channel:'alpha',rect});
});

test('transfer preserves the complete disabled mask and refuses to change a locked destination',()=>{
  const paint=fixture(),layerId='logo';
  edit(paint,'addLayer',{layerId:'paper',kind:'pixel',patch:{locked:true}});
  edit(paint,'updateLayer',{layerId,patch:{maskGradient:{
    kind:'linear',start:[.2,.5],end:[.8,.5],colors:['#000000','#cccccc'],alpha:[1,.7]
  }}});
  edit(paint,'stroke',{layerId,target:'mask',stroke:{uv:true,rect:[.1,.2,.5,.6],value:.25,opacity:1}});
  edit(paint,'updateLayer',{layerId,patch:{maskEnabled:false,maskLinked:false}});
  const transfer={sourceLayerId:layerId,layerId:'paper',copy:false};
  const [source,target]=paint.imageDocuments.sheet.layers;
  const fields=layer=>Object.fromEntries(Object.entries(layer).filter(([key])=>key.startsWith('mask')));
  const expected=structuredClone(fields(source));
  assert.equal(expected.maskEnabled,false);
  assert.equal(expected.maskLinked,false);
  assert.ok(expected.maskRaster&&expected.maskGradient&&expected.maskStrokes.length);
  assert.throws(()=>edit(paint,'transferMask',transfer),/锁定/);
  assert.deepEqual(fields(source),expected);
  edit(paint,'updateLayer',{layerId:'paper',patch:{locked:false}});
  edit(paint,'transferMask',transfer);
  assert.deepEqual(fields(target),expected);
  assert.equal(hasImageLayerMask(source),false);
  validate(paint);
});

test('mask handles track the bitmap, including transformed and off-board masks',()=>{
  const image={width:512,height:256,frame:[0,0,512,256]};
  const layer={maskRaster:{rect:[.25,.125,.75,.625]},maskTransform:[0,1,-1,0,.5,.125]};
  assert.deepEqual(maskLayoutBounds(layer,image),[-.125,.375,.375,.875]);
  const edit={pivot:[-.5,1.2],offset:[.25,.15],scale:[.7,1.2],angle:33};
  const rebased=maskLayoutTransform(edit);
  assert.deepEqual(rebased.pivot,[0,1]);
  const points=[[.1,.25],[.3,.4],[.5,.6]];
  const actual=mapLayoutPoints(points,rebased).flat(),expected=mapLayoutPoints(points,edit).flat();
  assert.ok(actual.every((v,i)=>Math.abs(v-expected[i])<1e-12));
  for(const remainder of [{maskStrokes:[{}]},{maskGradient:{}},{maskWarpSteps:[{}]}])
    assert.deepEqual(maskLayoutBounds({...layer,...remainder},image),[0,0,.125,.0625]);
});
