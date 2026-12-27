import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {paintToolsPath} from '../paint-tools.mjs';
import {encodeStrokeBlock,unpackStrokeBlock} from '../stroke-compaction.mjs';
import {livePaint,stopLivePaint} from '../paint-live.mjs';
import {imageDocumentOperation,validateImageDocuments,surfaceToImageCommand,hasImageLayerMask,imageDocumentLimit,imageClippingBase,materialImageSources,standaloneImageStroke} from '../public/image-documents.mjs';
import {unifyProjectImageColors} from '../public/image-color-spaces.mjs';
import {imageDocumentInput,imageExportInput,imageLayoutProbeInput,imageMoveTilesInput,livePaintInput,materialFingerprint,paintBakeFingerprint,paintInput} from '../paint.mjs';
import {surfaceWorkerFingerprint} from '../project-model.mjs';
import {compileLibraryMaterial,compileMaterialGraph,defaultLibraryMaterial,defaultMaterialGraph} from '../public/material-graph.mjs';
import {imageAdjustments,newImageAdjustment,checkImageAdjustment,imageBlendModes,imageAdjustmentRamp,validImageAdjustmentField} from '../public/image-adjustments.mjs';
import {checkedText,textDefaults,textEffects,textLayerName,paragraphOrigin} from '../public/image-text-style.mjs';
import {mapImageMaskPoint,mapImageMaskPoints} from '../public/image-warp.mjs';
import {alignImageBounds,imageLayoutTargets,layoutBounds,placedImageBounds,unionImageBounds} from '../public/image-layout.mjs';
import {createCanvasTextDraft,createCurveSession,createGradientDraft,imageHistogramPaths,snapLayoutAxis} from '../public/uv-selection-geometry.mjs';
import {documentClip,initialFrame,previewDimensions,resizedDocument,thumbnailDimensions,validDimensions,validFrame} from '../public/image-document-size.mjs';
import {applyImageCombine,planImageCombine} from '../public/image-layer-combine.mjs';
import {restoreArchivedPaint} from '../public/paint-delivery-options.mjs';
import {imageLayersBeforeAdjustment,imageLayersThrough,prepareImageSelection} from '../public/image-layer-tree.mjs';

test('only independent pixel marks can skip refreshing other workspace controls',()=>{
  const paint={layers:[],imageDocuments:{ink:{layers:[{kind:'pixel',id:'stroke'}]}}};
  const operation={op:'image',action:'stroke',documentId:'ink',layerId:'stroke',target:'pixels',stroke:{stamps:[[.2,.5]]}};
  assert.ok(standaloneImageStroke(paint,operation));
  for(const patch of [{sourceLayerId:'photo'},{target:'mask'},{layerId:'missing'},{action:'updateLayer'},
    {stroke:{...operation.stroke,coverage:'snapshot'}},{stroke:{...operation.stroke,clone:{asset:'source'}}}]){
    assert.equal(standaloneImageStroke(paint,{...operation,...patch}),false);
  }
  const binding={documentMaps:{color:'ink'}};
  assert.equal(standaloneImageStroke({...paint,layers:[binding]},operation),false);
  assert.equal(standaloneImageStroke({...paint,textureSets:{side:{layers:[binding]}}},operation),false);
  paint.imageDocuments.parent={layers:[{embedded:{documentId:'ink'}}]};
  assert.equal(standaloneImageStroke(paint,operation),false);
});

test('image selection resolves the clipped base, masked ancestors and raw edge pixels',()=>{
 const layers=[
   {id:'folder',kind:'group',visible:true,opacity:.7,maskEnabled:true,blend:'passThrough',brushSources:['group-tip']},
   {id:'base',kind:'pixel',parentId:'folder',visible:true,opacity:.8,raster:'base-pixels'},
   {id:'logo',kind:'image',parentId:'folder',visible:true,opacity:.45,clipped:true,blend:'multiply',
    asset:'logo-src',selectionSources:['mask-coverage'],
    maskEnabled:true,styles:{},blendIf:{},edgeDecontaminate:{}}
 ];
 const {layers:[logo],base:[base],ancestors,assets}=prepareImageSelection(layers,'visibleAlpha','logo');
 assert.deepEqual(ancestors,[layers[0]]);
 assert.equal(logo.opacity,.45);
 assert.equal(logo.maskEnabled,true);
 assert.equal(logo.clipped,false);
 assert.equal(logo.blend,'normal');
 assert.equal(logo.blendIf,undefined);
 assert.equal(base.id,'base');
 assert.equal(base.parentId,undefined);
 assert.deepEqual(assets,['logo-src','mask-coverage','base-pixels','group-tip']);
 const mask=prepareImageSelection(layers,'mask','logo');
 assert.equal(mask.maskId,'logo');
 assert.deepEqual(mask.assets,['mask-coverage']);
 assert.equal(mask.layers[0].asset,undefined);
 const hidden=[...layers.slice(0,2),{...layers[2],visible:false,opacity:0}];
 assert.deepEqual(prepareImageSelection(hidden,'visibleAlpha','logo').layers,[]);
 const [raw]=prepareImageSelection(hidden,'alpha','logo').layers;
 assert.equal(raw.visible,true);
 assert.equal(raw.opacity,1);
 assert.equal(raw.maskEnabled,false);
 const [edge]=prepareImageSelection(hidden,'edge','logo').layers;
 assert.equal(edge.styles,undefined);
 assert.equal(edge.edgeDecontaminate,undefined);
 assert.deepEqual(layers[2].edgeDecontaminate,{});
 const coverage=prepareImageSelection(layers,'edgeView',undefined,'coverage');
 assert.deepEqual([coverage.direct,coverage.layers,coverage.assets],[true,[],[]]);
 assert.throws(()=>prepareImageSelection(layers,'edgeView','missing','mask'),/请选择要修边/);
});

test('layout distributes overlapping bounds stably and snaps within the exclusive guide distance',()=>{
 const layers=[
   {id:'wide',bounds:[.125,.25,.625,.75]},
   {id:'narrow',bounds:[.25,.125,.5,.5]},
   {id:'fixed',bounds:[.8125,.125,.9375,.375]}
 ];
 assert.deepEqual(alignImageBounds(layers,'spaceX').map(t=>[t.layerIds[0],t.offset]),[['narrow',[.34375,0]]]);
 assert.deepEqual(alignImageBounds(layers,'startY').map(t=>[t.layerIds[0],t.offset]),[['wide',[0,-.125]]]);
 assert.deepEqual(unionImageBounds([[-.4,-.3,-.2,-.1],[1.2,1.3,1.4,1.5]]),[-.4,-.3,1.4,1.5]);
 assert.deepEqual(layoutBounds([.25,.25,.375,.5],{pivot:[0,0],offset:[.125,-.25],scale:2,angle:0}),
   [.625,.25,.875,.75]);
 const bounds=[.25,.25,.375,.5],guides=[.21875,.28125];
 assert.deepEqual(snapLayoutAxis(bounds,guides,[],0,.0625),[.21875,-.03125]);
 assert.equal(snapLayoutAxis(bounds,guides,[],0,.03125),null);
 assert.deepEqual(snapLayoutAxis(bounds,guides,[[.3828125,.2,.49,.8]],0,.0625),[.3828125,.0078125]);
});

test('joint layout resolves group masks and rejects overlapping transform targets before editing',()=>{
 const group={id:'folder',kind:'group',maskEnabled:true};
 const pose={x:.25,y:.5,scale:.5,rotation:0};
 const logo={id:'logo',kind:'shape',parentId:'folder',maskEnabled:true,maskLinked:false,...pose};
 const tone={id:'tone',kind:'adjustment',parentId:'folder',maskStrokes:[]};
 const ink={id:'ink',kind:'pixel',parentId:'folder'};
 const fill={id:'fill',kind:'gradient',parentId:'folder',gradientTransform:[1,0,0,1,.25,0]};
 const title={id:'title',kind:'image',maskGradient:{},...pose};
 const layers=[group,logo,tone,ink,fill,title];
 const shift=(...layerIds)=>({layerIds,pivot:[0,0],offset:[.125,0],scale:1,angle:0});
 assert.deepEqual(imageLayoutTargets(layers,['logo','folder']),{
   roots:[group],targets:[logo,ink,fill],masks:[group,tone]
 });
 const apply=transforms=>edit({imageDocuments:{doc:{layers}}},'layoutLayers',{transforms});
 assert.throws(()=>apply([shift('folder'),shift('logo')]),/同一图层只能变换一次/);
 assert.equal(logo.x,pose.x);
 assert.equal(ink.strokes,undefined);
 assert.throws(()=>imageLayoutTargets([{...group,locked:true},logo,tone,title],['logo']),{status:423});
 assert.throws(()=>imageLayoutTargets(layers,['tone']),/请将调整层和素材成组/);
 assert.throws(()=>apply([{...shift('title'),scale:0}]),/图层变换参数无效/);
 apply([shift('folder'),shift('title')]);
 assert.equal(logo.x,.375);assert.equal(title.x,.375);
 assert.equal(logo.maskTransform,undefined);
 for(const layer of [group,tone,title])assert.deepEqual(layer.maskTransform,[1,0,0,1,.125,0]);
 assert.deepEqual(fill.gradientTransform,[1,0,0,1,.375,0]);
 assert.deepEqual(ink.strokes,[{transformUV:{rect:[0,0,1,1],pivot:[0,0],offset:[.125,0],
   scale:[1,1],angle:0,interpolation:'linear'}}]);
});

test('independent layout axes transform ink, masks, gradients and rotated artwork in canvas space',()=>{
 const group={kind:'group',id:'group',maskEnabled:true};
 const shape={kind:'shape',id:'art',parentId:'group',shape:{width:256,height:128},
   x:.5,y:.5,rotation:30,scale:.25,stretch:[1,1]};
 const ink={kind:'pixel',id:'ink',parentId:'group'};
 const gradient={kind:'gradient',id:'bg',parentId:'group'};
 const layers=[group,shape,ink,gradient],before=placedImageBounds(shape,{});
 const resize=scale=>edit({imageDocuments:{doc:{layers}}},'layoutLayers',{transforms:[
   {layerIds:['group'],pivot:[.5,.5],offset:[0,0],scale,angle:0}
 ]});
 for(const invalid of [[1,0],[9,1],[1],[1,2,3]])assert.throws(()=>resize(invalid),/图层变换参数无效/);
 resize([1.5,.75]);
 assert.deepEqual(ink.strokes[0].transformUV.scale,[1.5,.75]);
 assert.deepEqual(group.maskTransform,[1.5,0,0,.75,-.25,.125]);
 assert.deepEqual(gradient.gradientTransform,group.maskTransform);
 const after=placedImageBounds(shape,{});
 for(const [i,x] of before.entries())assert.ok(Math.abs((x-.5)*(i%2?.75:1.5)+.5-after[i])<1e-9);
 assert.ok(shape.warp);
});

test('odd document dimensions preserve anchored pixels and cropped content through a resize',()=>{
 assert.equal(validDimensions('2049',513),false);
 assert.equal(validDimensions(2049,513.5),false);
 assert.equal(validFrame([0,0,'1024',512]),false);
 const doc={width:2049,height:513,frame:initialFrame(2049,513)};
 assert.deepEqual(doc.frame,[1023,1791,2049,513]);
 const wide=resizedDocument(doc,'resizeCanvas',{width:2305,height:514,anchor:0});
 assert.deepEqual(wide.frame,[1023,1791,2305,514]);
 const cut=resizedDocument(wide,'cropCanvas',{width:2177,height:513,left:128,top:1});
 assert.deepEqual(cut.frame,[1151,1792,2177,513]);
 assert.deepEqual(resizedDocument(cut,'resizeCanvas',{width:2305,height:514,anchor:8}),wide);
 const half=resizedDocument(cut,'resizeImage',{width:1089,height:257});
 assert.deepEqual(half.frame,cut.frame);
 assert.deepEqual(documentClip(half),[1151,1792,3328,2305].map(pixel=>pixel/4096));
 assert.deepEqual(previewDimensions(half,4096),[1089,257]);
 assert.deepEqual(previewDimensions(half,1024),[544,128]);
 assert.deepEqual(thumbnailDimensions({width:512,height:257},256),[256,129]);
 assert.throws(()=>resizedDocument(wide,'cropCanvas',{width:2178,height:513,left:128,top:1}),/裁切框/);
});

test('sparse replay keeps opacity, erasing, and transform order across batch flushes',()=>{
 const script=`import numpy as np
from tests.python_reference.image_documents import ImageSurface, composite_document

def dab(x,y,color,opacity=.55,erase=False):
 return dict(uv=True,stamps=[[x,y],[x+.008,y+.004]],radius=.024,hardness=.6,opacity=opacity,color=color,erase=erase)

strokes=[dab(.15+(i%20)*.035,.16+(i//20)*.07,'#ba5c2b') for i in range(180)]
strokes += [
 dab(.325,.3,'#e2c875',.9,True),
 dict(clearUV=[.25,.2,.45,.42],feather=8),
 dict(transformUV=dict(rect=[.1,.1,.7,.55],offset=[.1,-.08],scale=[.84,.91],angle=12,copy=False,interpolation='linear')),
 dab(.37,.42,'#2381b4',.7),
 {**dab(.39,.44,'#c8b82e',.8),'preserveAlpha':True},
]
layer=dict(id='paint',kind='pixel',visible=True,opacity=.83,blend='normal',maskEnabled=False,strokes=strokes)
doc=dict(colorSpace='srgb',layers=[layer])
baseline=composite_document(doc,{},256)
ImageSurface.paint_batch_size=8
ImageSurface.paint_batch_pixels=0
assert np.array_equal(baseline,composite_document(doc,{},256))
ImageSurface.paint_batch_size=128
ImageSurface.paint_batch_pixels=2000
assert np.array_equal(baseline,composite_document(doc,{},256))
assert baseline[:,:,3].max()>100 and baseline[:,:,3].min()==0
`;
 const result=spawnSync(process.env.ARACHNE_PYTHON||'python',['-B','-c',script],{cwd:new URL('../',import.meta.url),encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);
});
const defaults=()=>({layers:[],assets:{}}),options={requireUnlocked:()=>{}},checks={checkStroke:s=>{assert.equal(s.uv,true);assert.ok(s.rect||s.stamps);},checkedUVTransform:t=>assert.ok(t.rect)};
const edit=(paint,action,extra={})=>imageDocumentOperation(paint,{op:'image',documentId:'doc',action,...extra},options);
test('a first brush dab inserts one pixel layer above editable content without touching locked groups or masks',()=>{
 const paint=defaults();
 edit(paint,'create');
 edit(paint,'addLayer',{layerId:'folder',kind:'group'});
 edit(paint,'addLayer',{layerId:'source',kind:'shape',parentId:'folder',patch:{maskEnabled:true,maskBase:0,
   shape:{kind:'rectangle',width:32,height:16,fill:'#ba4477',stroke:null,strokeWidth:0,cornerRadius:0}}});
 edit(paint,'addLayer',{layerId:'other',kind:'pixel'});
 const command={target:'pixels',sourceLayerId:'source',layerId:'ink',stroke:{uv:true,stamps:[[.4,.5]],color:'#113355',radius:.02,
   hardness:.5,opacity:.8,flow:.2,spacing:.18,erase:false}};
 const doc=paint.imageDocuments.doc;
 for(const props of [{locked:true},{visible:false}]){
   for(const layer of doc.layers.slice(0,2)){
     const saved={...layer};Object.assign(layer,props);
     assert.throws(()=>edit(paint,'stroke',command),/锁定/);
     Object.assign(layer,saved);
   }
 }
 const before=structuredClone(doc);
 for(const patch of [{target:'mask'},{layerId:'other'},{sourceLayerId:'missing'},{sourceLayerId:'other'},
    ...[{erase:true},{clone:{}},{opacity:0},{stamps:[]}].map(fields=>({stroke:{...command.stroke,...fields}}))]){
   assert.throws(()=>edit(paint,'stroke',{...command,...patch}));
   assert.deepEqual(doc,before);
 }
 edit(paint,'stroke',command);
 validateImageDocuments(paint,checks);
 const {layers}=doc;
 assert.deepEqual(layers.map(l=>l.id),['folder','source','ink','other']);
 assert.equal(layers[2].parentId,'folder');assert.equal(layers[2].kind,'pixel');
 assert.equal(layers[2].strokes[0].color,command.stroke.color);
 assert.deepEqual(layers.filter(l=>l.id!=='ink'),before.layers);
});

test('a linked mask follows repeated perspective and mesh edits, retaining the canvas space of newer strokes',()=>{
 const paint=defaults(),layerId='shape';
 const shape={kind:'rectangle',width:1024,height:1024,fill:'#ed6a25',stroke:null,strokeWidth:0,cornerRadius:0};
 const perspective={mode:'perspective',points:[[.22,.04],[.92,.12],[1,1],[0,1]]};
 const mesh={mode:'mesh',points:[[0,0],[.5,0],[1,0],[0,.5],[.72,.61],[1,.5],[0,1],[.5,1],[1,1]]};
 const mark=(rect,value)=>edit(paint,'stroke',{layerId,target:'mask',stroke:{uv:true,rect,opacity:1,value}});
 const update=patch=>edit(paint,'updateLayer',{layerId,patch});
 const source=[.5,.5],gradient={kind:'linear',start:[.32,.32],end:[.67,.68],colors:['#cccccc','#ffffff'],alpha:[1,1]};
 edit(paint,'create');
 edit(paint,'addLayer',{layerId,kind:'shape',patch:{shape,scale:.6,maskGradient:gradient,maskEnabled:true}});
 mark([.46,.46,.54,.54],0);
 update({warp:perspective});
 const layer=paint.imageDocuments.doc.layers[0],firstPoint=mapImageMaskPoint(layer,layer.maskStrokes[0],source);
 assert.ok(Math.hypot(firstPoint[0]-.537615,firstPoint[1]-.477064)<1e-5);
 mark([firstPoint[0]-.012,firstPoint[1]-.012,firstPoint[0]+.012,firstPoint[1]+.012],1);
 update({warp:mesh});
 update({x:.53});
 const first=mapImageMaskPoint(layer,layer.maskStrokes[0],source);
 const second=mapImageMaskPoint(layer,layer.maskStrokes[1],firstPoint);
 assert.ok(Math.hypot(first[0]-.662,first[1]-.566)<1e-8);
 assert.ok(Math.hypot(first[0]-second[0],first[1]-second[1])<1e-8);
 const back=mapImageMaskPoint(layer,layer.maskStrokes[0],first,true);
 assert.ok(Math.hypot(back[0]-.5,back[1]-.5)<1e-8);
 const authored=[source,[.528,.5],[.1,.1]];
 const sampled=mapImageMaskPoints(layer,layer.maskStrokes[0],authored);
 assert.deepEqual(sampled,authored.map(point=>mapImageMaskPoint(layer,layer.maskStrokes[0],point)));
 assert.ok(Math.hypot(sampled[2][0]-.13,sampled[2][1]-.1)<1e-8);
 const backPoints=mapImageMaskPoints(layer,layer.maskStrokes[0],sampled,true);
 for(const [i,point] of backPoints.entries())
   assert.ok(Math.hypot(point[0]-authored[i][0],point[1]-authored[i][1])<1e-8);
 const guide=mapImageMaskPoint(layer,layer.maskGradient,gradient.start);
 const beforeReset=structuredClone(paint.imageDocuments.doc);
 update({warp:null});
 const restored=mapImageMaskPoint(layer,layer.maskStrokes[0],source);
 assert.ok(Math.hypot(restored[0]-.53,restored[1]-.5)<1e-8);
 validateImageDocuments(paint,checks);
 const script=`import json, sys
from tests.python_reference.image_documents import composite_document
before, after, probes, restored, guide = json.load(sys.stdin)
def at(image, point, channel):
 x,y = point
 return int(image[int(y*512),int(x*512),channel])
first = composite_document(before,{},512)
second = composite_document(after,{},512)
assert at(first,probes[0],3)==255 and at(first,probes[1],3)==0
assert at(second,restored,3)==255
mask = composite_document(before,{},512,'shape')
assert abs(at(mask,guide,0)-204)<=1, at(mask,guide,0)
`;
 const result=spawnSync(process.env.ARACHNE_PYTHON||'python',['-B','-c',script],{
   cwd:new URL('../',import.meta.url),encoding:'utf8',input:JSON.stringify([beforeReset,paint.imageDocuments.doc,sampled,restored,guide])
 });
 assert.equal(result.status,0,result.stderr);
});
test('alpha locking is recorded per pixel stroke without restricting independent mask edits',()=>{
 const paint=defaults(),layerId='pixels',stroke={uv:true,rect:[0,0,1,1],opacity:1,color:'#114477',erase:false};
 edit(paint,'create');
 edit(paint,'addLayer',{layerId,kind:'pixel',patch:{alphaLocked:true}});
 edit(paint,'stroke',{layerId,target:'pixels',stroke});
 edit(paint,'stroke',{layerId,target:'mask',stroke:{uv:true,rect:[0,0,1,1],opacity:1,value:.5}});
 assert.throws(()=>edit(paint,'stroke',{layerId,target:'pixels',stroke:{...stroke,erase:true}}),/解锁透明像素/);
 assert.throws(()=>edit(paint,'clear',{layerId,rect:stroke.rect}),/解锁透明像素/);
 edit(paint,'updateLayer',{layerId,patch:{alphaLocked:false}});
 edit(paint,'stroke',{layerId,target:'pixels',stroke});
 const layer=paint.imageDocuments.doc.layers[0];
 assert.deepEqual(layer.strokes.map(item=>item.preserveAlpha),[true,undefined]);
 assert.equal(layer.maskStrokes[0].preserveAlpha,undefined);
 validateImageDocuments(paint,checks);
});
test('cropped drawing clips brush and fill commands while recording linked mask placement',()=>{
 const paint=defaults(),layerId='pixels',tipAsset='a'.repeat(64),sample='b'.repeat(64);
 paint.assets[tipAsset]={file:'tip.png',width:64,height:64};
 paint.assets[sample]={file:'sample.png',width:4096,height:4096};
 edit(paint,'create',{patch:{width:2048,height:1024}});
 edit(paint,'addLayer',{layerId,kind:'pixel'});
 edit(paint,'createMask',{layerId,reveal:true});
 const transform={rect:[0,0,1,1],offset:[.125,0],scale:[1,1],angle:0};
 edit(paint,'transform',{layerId,transform:{...transform,copy:true}});
 const layer=paint.imageDocuments.doc.layers[0];
 assert.equal(layer.maskTransform,undefined);
 edit(paint,'transform',{layerId,transform});
 assert.deepEqual(layer.maskTransform,[1,0,0,1,.125,0]);
 edit(paint,'stroke',{layerId,target:'mask',stroke:{uv:true,rect:[.1,.45,.5,.8],opacity:1,value:0}});
 assert.deepEqual(layer.maskStrokes[0],{
   uv:true,rect:[.25,.45,.5,.625],opacity:1,value:0,maskSpace:[1,0,0,1,.125,0]
 });
 const brush={uv:true,stamps:[[.4,.5,.5]],radius:.02,hardness:.5,opacity:.8,flow:.2,spacing:.18,
   color:'#227799',erase:false,clone:{asset:sample,offset:[.1,0]},
   tip:{tipAsset,textureAsset:tipAsset,angle:0,roundness:1,scatter:0,grain:0,seed:5}};
 edit(paint,'stroke',{layerId,target:'pixels',stroke:brush});
 assert.deepEqual(layer.strokes.at(-1),{...brush,clip:[.25,.375,.75,.625]});
 assert.deepEqual(layer.cloneSources,[sample]);
 assert.deepEqual(layer.brushSources,[tipAsset]);
 assert.throws(()=>edit(paint,'stroke',{layerId,target:'pixels',stroke:{...brush,maskWarpIndex:0}}),/笔触参数/);
 assert.throws(()=>edit(paint,'stroke',{layerId,target:'pixels',stroke:{...brush,tip:{...brush.tip,tipAsset:sample}}}),/笔刷图片/);
 const rect=[.4,.4,.5,.5];
 edit(paint,'cutPixels',{layerId,rect});
 assert.deepEqual(layer.strokes.at(-1),{clearUV:rect,cut:true});
 validateImageDocuments(paint,checks);
});

test('clipping groups follow adjacent layers and hidden bases cannot clip against another visible layer',()=>{
 const paint=defaults();
 edit(paint,'create');
 for(const layerId of ['other','base','color','detail'])edit(paint,'addLayer',{layerId,kind:'pixel'});
 assert.throws(()=>edit(paint,'setClipping',{layerId:'other',clipped:true}),/下方的底层/);
 for(const layerId of ['color','detail'])edit(paint,'setClipping',{layerId,clipped:true});
 const layers=paint.imageDocuments.doc.layers;
 assert.equal(imageClippingBase(layers,3).id,'base');
 edit(paint,'addLayer',{layerId:'between',kind:'pixel',index:3});
 assert.equal(layers[3].clipped,true);
 edit(paint,'duplicateLayer',{layerId:'base',patch:{id:'copy'}});
 assert.equal(layers.at(-1).id,'copy');
 edit(paint,'updateLayer',{layerId:'base',patch:{visible:false}});
 validateImageDocuments(paint,checks);
 const doc={id:'clipping',revision:7,paint};
 assert.deepEqual(imageDocumentInput(doc,{documentId:'doc',revision:7}).paint.imageDocuments.doc.layers.map(layer=>layer.id),['other','copy']);
 const isolated=imageDocumentInput(doc,{documentId:'doc',revision:7,isolatedImageLayer:'color'});
 assert.equal(isolated.paint.imageDocuments.doc.layers[0].clipped,false);
 edit(paint,'setClipping',{layerId:'between',clipped:false});
 assert.equal(layers[2].clipped,true);
 assert.equal(layers[3].clipped,undefined);
 assert.equal(layers[4].clipped,undefined);
 edit(paint,'removeLayer',{layerId:'base'});
 assert.equal(layers[1].clipped,undefined);
 validateImageDocuments(paint,checks);
});
test('image adjustments have independent masks and validate exact parameters without altering pixel layers',()=>{
 for(const kind of Object.keys(imageAdjustments))checkImageAdjustment(newImageAdjustment(kind));
 const paint=defaults();
 edit(paint,'create');
 edit(paint,'addLayer',{layerId:'pixels',kind:'pixel'});
 const levels={...newImageAdjustment('levels'),inputBlack:16,inputWhite:218,gamma:1.25,channel:'blue'};
 edit(paint,'addLayer',{layerId:'levels',kind:'adjustment',patch:{adjustment:levels,blend:'softLight'}});
 validateImageDocuments(paint,checks);
 const [pixels,layer]=paint.imageDocuments.doc.layers;
 assert.deepEqual(layer.adjustment,levels);
 assert.equal(layer.maskEnabled,true);
 assert.equal(layer.maskBase,1);
 assert.equal(pixels.adjustment,undefined);
 assert.throws(()=>checkImageAdjustment({...levels,inputWhite:16}),/黑场/);
 assert.throws(()=>checkImageAdjustment({...levels,invalid:4}),/参数无效/);
 assert.throws(()=>checkImageAdjustment({...levels,gamma:0}),/中间调/);
 layer.adjustment={...levels,inputBlack:218};
 assert.throws(()=>validateImageDocuments(paint,checks),/黑场/);
 layer.adjustment=levels;
 const curves=newImageAdjustment('curves');
 curves.points.red.splice(1,0,[128,180]);
 checkImageAdjustment(curves);
 assert.equal(newImageAdjustment('curves').points.red.length,2);
 assert.throws(()=>checkImageAdjustment({...curves,points:{...curves.points,red:[[0,0],[0,1],[255,255]]}}),/控制点/);
 assert.throws(()=>edit(paint,'stroke',{layerId:'levels',target:'pixels',stroke:{}}),/像素层/);
 assert.equal(new Set(imageBlendModes).size,20);
 checkImageAdjustment({type:'hueSaturation',hue:0,saturation:0,lightness:0});
 assert.throws(()=>checkImageAdjustment({...newImageAdjustment('hueSaturation'),width:0}),/范围半宽/);
 const hue={...newImageAdjustment('hueSaturation'),range:'custom',center:360,width:10,falloff:20};
 const hueRamp=imageAdjustmentRamp(hue);
 assert.ok(hueRamp.includes('rgb(0 0 0 / 0.122) 4.166666666666666%'));
 assert.ok(hueRamp.startsWith('linear-gradient(90deg,rgb(0 0 0 / 0.000) 0%')&&hueRamp.endsWith('rgb(0 0 0 / 0.000) 100%)'));
 assert.equal(imageAdjustmentRamp({...newImageAdjustment('gradientMap'),midpoint:30,reverse:true}),
   'linear-gradient(90deg,#ffffff,#808080 70%,#000000)');
 assert.equal(validImageAdjustmentField('gradientMap','middle','#55aaBB'),true);
 assert.equal(validImageAdjustmentField('gradientMap','middle','#55aaB'),false);
 const balance=newImageAdjustment('colorBalance');
 balance.tones.midtones.red=25;
 assert.equal(newImageAdjustment('colorBalance').tones.midtones.red,0);
 assert.throws(()=>checkImageAdjustment({...balance,tones:{midtones:balance.tones.midtones}}),/分区参数/);
});
test('curve editing keeps endpoints and neighbors ordered and preserves histogram SVG heights',()=>{
 const points=[[0,10],[96,110],[192,175],[255,255]];
 const defaultPoints=[[0,0],[255,255]],all={rgb:points,red:defaultPoints,green:defaultPoints,blue:defaultPoints};
 const curve=createCurveSession({points:all,channel:'rgb',selected:1});
 try{
   const graph=curve.view();
   assert.deepEqual(graph.limits,[1,191]);
   assert.equal(graph.path.match(/ C/g)?.length,3);
   assert.ok(graph.path.startsWith('M0 245')&&graph.path.endsWith('255 0'));
   curve.edit({action:'press',point:[96.1,165]});
   assert.equal(curve.view().selected,1);
   assert.deepEqual(curve.preview().rgb,points);
   curve.edit({action:'move',point:[220,170.5]});
   assert.deepEqual(curve.preview().rgb[1],[191,171]);
   assert.equal(curve.finish(false),null);
   assert.deepEqual(curve.preview(),all);
   curve.edit({action:'press',hit:0,point:[0,10]});
   curve.edit({action:'move',point:[100,22]});
   assert.deepEqual(curve.finish(true).rgb[0],[0,22]);
   assert.equal(curve.edit({action:'remove',hit:3}),0);
   curve.edit({action:'remove',hit:2});
   assert.deepEqual(curve.finish(true).rgb,[[0,22],[96,110],[255,255]]);
   curve.edit({action:'press',point:[150.5,202.5]});
   assert.deepEqual(curve.finish(true).rgb[2],[151,203]);
   curve.edit({action:'channel',channel:'red'});
   assert.equal(curve.view().selected,-1);
   curve.edit({action:'press',point:[100,99]});
   curve.edit({action:'nudge',delta:[0,1],coarse:true});
   const changed=curve.finish(true);
   assert.deepEqual(changed.red,[[0,0],[100,109],[255,255]]);
   assert.deepEqual(changed.rgb,[[0,22],[96,110],[151,203],[255,255]]);
 }finally{curve.close();}
 const samples=[.15,.25,.75,12.25,255,123.456],buffer=new ArrayBuffer(4*256*8),pixels=new DataView(buffer);
 for(let i=0;i<1024;i++)pixels.setFloat64(i*8,samples[i%samples.length],true);
 const paths=imageHistogramPaths(buffer);
 for(const [c,path] of paths.entries()){
   const expected=Array.from({length:256},(_,x)=>` L${x} ${pixels.getFloat64((c*256+x)*8,true).toFixed(1)}`).join('');
   assert.equal(path,'M0 255'+expected+' L255 255Z');
 }
});
test('image documents and pixel layers are independent of material layers, binding is explicit and deletion protected',()=>{
 const paint=defaults();edit(paint,'create',{patch:{name:'独立贴图'}});edit(paint,'addLayer',{layerId:'pixel',kind:'pixel'});assert.equal(paint.layers.length,0);assert.equal(paint.imageDocuments.doc.layers[0].kind,'pixel');
 edit(paint,'bind',{channel:'roughness',newLayerId:'material'});assert.equal(paint.layers.length,1);assert.deepEqual(paint.layers[0].documentMaps,{roughness:'doc'});assert.equal(paint.layers[0].channels.roughness,true);assert.throws(()=>edit(paint,'remove'),/仍被材质/);
 const material=paint.layers[0];
 material.maps={color:'a'.repeat(64)};material.locked=true;
 assert.throws(()=>edit(paint,'bind',{channel:'color',materialLayerId:material.id}),{status:423});
 assert.ok(material.maps.color);
 delete material.locked;
 edit(paint,'bind',{channel:'color',materialLayerId:material.id});
 assert.deepEqual(material.documentMaps,{roughness:'doc',color:'doc'});
 assert.equal(material.channels.color,true);assert.deepEqual(material.maps,{});
 edit(paint,'duplicate',{newDocumentId:'alternate'});
 edit(paint,'bind',{documentId:'alternate',channel:'color',materialLayerId:material.id});
 assert.deepEqual(material.documentMaps,{roughness:'doc',color:'alternate'});
 assert.deepEqual(Object.keys(materialImageSources(paint.imageDocuments,[material,material])),['alternate','doc']);
 edit(paint,'stroke',{layerId:'pixel',target:'pixels',stroke:{uv:true,rect:[0,0,1,1],color:'#112233',opacity:1,erase:false}});validateImageDocuments(paint,checks);assert.equal(paint.layers[0].strokes,undefined);assert.equal(paint.imageDocuments.doc.layers[0].strokes.length,1);
 edit(paint,'updateLayer',{layerId:'pixel',patch:{locked:true}});assert.throws(()=>edit(paint,'stroke',{layerId:'pixel',target:'pixels',stroke:{}}),/锁定/);
});
test('document commands cannot smuggle PBR channels, surface stamps or invalid references into RGBA layers',()=>{
 const paint=defaults();edit(paint,'create');edit(paint,'addLayer',{layerId:'pixel',kind:'pixel'});
 for(const stroke of [{uv:true,stamps:[[.5,.5]],radius:.02,color:'#112233',channels:{roughness:true}},{uv:false,stamps:[[0,0,0,0,0,1]],color:'#112233'}]){const next=structuredClone(paint);edit(next,'stroke',{layerId:'pixel',target:'pixels',stroke});assert.throws(()=>validateImageDocuments(next,checks),/二维 RGB/);}
 edit(paint,'bind',{channel:'color',newLayerId:'material'});paint.layers[0].documentMaps.color='missing';assert.throws(()=>validateImageDocuments(paint,checks),/绑定/);
 const wrapped=surfaceToImageCommand({op:'stroke',id:'pixel',target:'material',stroke:{uv:true,values:{color:'#112233',roughness:.8},channels:{color:true},erase:false,rect:[0,0,1,1],opacity:1}},'doc');assert.equal(wrapped.target,'pixels');assert.equal(wrapped.stroke.color,'#112233');assert.equal(wrapped.stroke.values,undefined);assert.equal(wrapped.stroke.channels,undefined);
});
test('duplicated image documents retain editable data without copying their material bindings',()=>{
 const paint=defaults();
 edit(paint,'create',{patch:{name:'独立贴图',colorSpace:'linear'}});
 const gradient={kind:'linear',start:[.2,.5],end:[.8,.5],colors:['#000000','#ffffff'],alpha:[1,1]};
 edit(paint,'addLayer',{layerId:'pixels',kind:'pixel',patch:{maskEnabled:true,maskGradient:gradient}});
 edit(paint,'stroke',{layerId:'pixels',target:'pixels',stroke:{uv:true,rect:[0,0,1,1],color:'#112233',opacity:1}});
 edit(paint,'stroke',{layerId:'pixels',target:'mask',stroke:{uv:true,rect:[.1,.1,.2,.2],value:0,opacity:1}});
 edit(paint,'bind',{channel:'roughness',newLayerId:'material'});
 const original=structuredClone(paint.imageDocuments.doc);
 edit(paint,'duplicate',{newDocumentId:'copy'});
 edit(paint,'duplicate',{newDocumentId:'another'});
 assert.deepEqual(paint.imageDocuments.copy,{...original,name:'独立贴图 副本'});
 assert.equal(paint.imageDocuments.another.name,'独立贴图 副本 2');
 edit(paint,'invertMask',{documentId:'copy',layerId:'pixels'});
 assert.notDeepEqual(paint.imageDocuments.copy.layers,original.layers);
 assert.deepEqual(paint.imageDocuments.doc,original);
 assert.deepEqual(paint.layers[0].documentMaps,{roughness:'doc'});
 assert.throws(()=>edit(paint,'duplicate',{newDocumentId:'copy'}),/编号无效/);
 for(let i=Object.keys(paint.imageDocuments).length;i<imageDocumentLimit;i++)
  edit(paint,'duplicate',{newDocumentId:'copy-'+i});
 assert.throws(()=>edit(paint,'duplicate',{newDocumentId:'overflow'}),/最多包含/);
 validateImageDocuments(paint,checks);
});
test('mask inversion preserves soft brush coverage and deletion resets only the mask',()=>{
 const paint=defaults();edit(paint,'create');edit(paint,'addLayer',{layerId:'pixel',kind:'pixel'});
 const layer=paint.imageDocuments.doc.layers[0],origin={layerId:'pixel'};
 const stroke={uv:true,stamps:[[.25,.75]],radius:.02,opacity:.5,hardness:.25,value:.25};
 edit(paint,'stroke',{...origin,target:'mask',stroke});
 edit(paint,'updateLayer',{...origin,patch:{maskEnabled:false,maskBase:.75}});
 edit(paint,'invertMask',origin);
 assert.equal(layer.maskEnabled,false);
 assert.equal(layer.maskBase,.25);
 assert.deepEqual(layer.maskStrokes,[{...stroke,value:.75}]);
 validateImageDocuments(paint,checks);
 edit(paint,'updateLayer',{...origin,patch:{locked:true}});
 assert.throws(()=>edit(paint,'removeMask',origin),/锁定/);
 edit(paint,'updateLayer',{...origin,patch:{locked:false}});
 edit(paint,'removeMask',origin);
 assert.equal(hasImageLayerMask(layer),false);
 assert.equal(layer.maskBase,1);
 assert.throws(()=>edit(paint,'invertMask',origin),/没有蒙版/);
});
test('masks can be created from a selection and transferred without aliasing the source',()=>{
 const paint=defaults();edit(paint,'create');
 edit(paint,'addLayer',{layerId:'first',kind:'pixel'});edit(paint,'addLayer',{layerId:'second',kind:'pixel'});
 const [first,second]=paint.imageDocuments.doc.layers;
 const rect=[.1,.1,.8,.7],polygon=[[.1,.1],[.8,.1],[.5,.7]];
 edit(paint,'createMask',{layerId:'first',reveal:true,rect,polygon});
 assert.equal(first.maskBase,0);assert.deepEqual(first.maskStrokes,[{uv:true,rect,polygon,opacity:1,value:1}]);
 edit(paint,'createMask',{layerId:'second',reveal:false});
 assert.equal(second.maskBase,0);assert.equal(second.maskStrokes,undefined);
 edit(paint,'updateLayer',{layerId:'first',patch:{locked:true}});
 assert.throws(()=>edit(paint,'transferMask',{layerId:'second',sourceLayerId:'first',copy:false}),/锁定/);
 edit(paint,'transferMask',{layerId:'second',sourceLayerId:'first',copy:true});
 assert.deepEqual(second.maskStrokes,first.maskStrokes);
 edit(paint,'invertMask',{layerId:'second'});
 assert.equal(first.maskStrokes[0].value,1);assert.equal(second.maskStrokes[0].value,0);
 edit(paint,'updateLayer',{layerId:'first',patch:{locked:false}});
 edit(paint,'transferMask',{layerId:'second',sourceLayerId:'first',copy:false});
 assert.equal(hasImageLayerMask(first),false);
 assert.equal(second.maskStrokes[0].value,1);
 validateImageDocuments(paint,checks);
});
test('independent mask transforms and inversion retain compacted stroke bytes',async t=>{
 const paint=defaults(),layerId='pixel';
 edit(paint,'create');edit(paint,'addLayer',{layerId,kind:'pixel'});
 const layer=paint.imageDocuments.doc.layers[0];
 const stroke={uv:true,rect:[.15,.2,.35,.4],value:.25,opacity:.5};
 const block=encodeStrokeBlock([stroke]);
 layer.maskStrokes=[{...block}];
 const transform={pivot:[.5,.5],offset:[.125,-.125],scale:[1,1],angle:0};
 assert.throws(()=>edit(paint,'transformMask',{layerId,transform}),/解除蒙版/);
 edit(paint,'updateLayer',{layerId,patch:{maskLinked:false}});
 edit(paint,'transformMask',{layerId,transform});
 assert.deepEqual(layer.maskTransform,[1,0,0,1,.125,-.125]);
 assert.deepEqual(mapImageMaskPoint(layer,stroke,[.25,.25]),[.375,.125]);
 edit(paint,'invertMask',{layerId});
 assert.deepEqual(layer.maskStrokes,[{...block,inverted:true}]);
 assert.deepEqual(unpackStrokeBlock(layer.maskStrokes[0],{mask:true}),[stroke]);
 if(existsSync(paintToolsPath())){
   t.after(stopLivePaint);
   const render=()=>livePaint(imageDocumentInput({id:'packed-mask',revision:1,paint},{
     revision:1,documentId:'doc',resolution:256,inspectMask:layerId
   }));
   const packed=await render(),original=layer.maskStrokes;
   layer.maskStrokes=[{...stroke,value:.75}];
   const unpacked=await render();
   assert.equal(packed.length,256*256*4);
   assert.ok(packed.some((byte,index)=>index%4===0&&byte>0));
   assert.deepEqual(packed,unpacked);
   layer.maskStrokes=original;
 }
 edit(paint,'invertMask',{layerId});
 assert.deepEqual(layer.maskStrokes,[block]);
 validateImageDocuments(paint,{...checks,unpackStrokeBlock});
});

test('gradient masks preserve brush strokes and invert the entire mask',()=>{
 const paint=defaults();edit(paint,'create');edit(paint,'addLayer',{layerId:'pixel',kind:'pixel'});
 const layer=paint.imageDocuments.doc.layers[0],origin={layerId:'pixel'};
 const gradient={kind:'linear',start:[.2,.5],end:[.8,.5],colors:['#000000','#cccccc'],alpha:[1,.7]};
 edit(paint,'updateLayer',{...origin,patch:{maskGradient:gradient,maskEnabled:true,maskBase:.6}});
 edit(paint,'stroke',{...origin,target:'mask',stroke:{uv:true,rect:[.1,.1,.2,.2],opacity:.5,value:.2}});
 validateImageDocuments(paint,checks);
 for(const [patch,error] of [[{colors:['#123456','#ffffff']},/渐变方向或颜色/],
     [{maskWarpIndex:1},/蒙版变形/],[{clip:[.1,.1,.1,.3]},/选区填充/]]){
   const invalid=structuredClone(paint);
   Object.assign(invalid.imageDocuments.doc.layers[0].maskGradient,patch);
   assert.throws(()=>validateImageDocuments(invalid,checks),error);
 }
 edit(paint,'invertMask',origin);
 assert.deepEqual(layer.maskGradient.colors,['#ffffff','#333333']);
 assert.deepEqual(layer.maskGradient.alpha,[1,.7]);
 assert.equal(layer.maskBase,.4);
 assert.equal(layer.maskStrokes[0].value,.8);
 const doc={id:'gradient-mask',revision:3,paint},isolated=imageDocumentInput(doc,{revision:3,documentId:'doc',inspectMask:'pixel'});
 assert.deepEqual(isolated.paint.imageDocuments.doc.layers[0].maskGradient,layer.maskGradient);
 edit(paint,'updateLayer',{...origin,patch:{maskGradient:null}});
 assert.equal(layer.maskGradient,undefined);
 assert.equal(layer.maskStrokes.length,1);
});
test('editable gradient layers validate endpoints and insertion without changing pixel layers',()=>{
 const paint=defaults();edit(paint,'create');edit(paint,'addLayer',{layerId:'pixel',kind:'pixel'});
 const gradient={kind:'linear',start:[.2,.5],end:[.8,.5],colors:['#d08022','#2d63c0'],alpha:[1,0],clip:[.15,.15,.85,.85]};
 edit(paint,'addLayer',{layerId:'ramp',kind:'gradient',index:0,patch:{gradient}});
 validateImageDocuments(paint,checks);
 assert.deepEqual(paint.imageDocuments.doc.layers.map(layer=>layer.id),['ramp','pixel']);
 const updated={...gradient,kind:'radial',alpha:[0,1]};
 edit(paint,'updateLayer',{layerId:'ramp',patch:{gradient:updated}});
 validateImageDocuments(paint,checks);
 assert.deepEqual(paint.imageDocuments.doc.layers[0].gradient,updated);
 assert.throws(()=>edit(paint,'stroke',{layerId:'ramp',target:'pixels',stroke:{}}),/像素层/);
 const doc={id:'rgba-gradient',revision:3,paint};
 const invalid={op:'image',action:'updateLayer',documentId:'doc',layerId:'ramp',patch:{gradient:{...updated,end:updated.start}}};
 assert.throws(()=>imageDocumentInput(doc,{revision:3,documentId:'doc',operation:invalid}),/渐变方向/);
 const withoutClip={...invalid,patch:{gradient:{...updated,clip:undefined,feather:8}}};
 assert.throws(()=>imageDocumentInput(doc,{revision:3,documentId:'doc',operation:withoutClip}),/选区填充/);
 const unowned={...invalid,patch:{gradient:{...updated,coverage:'a'.repeat(64)}}};
 const copied=structuredClone(paint);
 copied.imageDocuments.doc.layers[0].gradient=unowned.patch.gradient;
 assert.throws(()=>validateImageDocuments(copied,checks),/渐变选区覆盖图/);
 assert.deepEqual(paint.imageDocuments.doc.layers[0].gradient,updated);
});
test('gradient handles preserve authored coordinates through linked mask warps',()=>{
 const identity=[1,0,0,1,0,0],maskSpace=[.95,0,0,.9,.025,.04];
 const from={mode:'distort',points:[[0,0],[1,.04],[.95,1],[.02,.96]]};
 const to={mode:'distort',points:[[.03,.02],[.94,0],[1,.95],[0,1]]};
 const history=[{space:identity,placement:identity,to:from},{space:identity,placement:identity,from,to}];
 const previous={kind:'linear',start:[.25,.35],end:[.73,.54],colors:['#000000','#ffffff'],alpha:[1,1],
   clip:[.1,.1,.9,.9],maskSpace:identity,maskWarpIndex:1};
 const layer={maskTransform:maskSpace,maskWarpSteps:history};
 const [start,end]=mapImageMaskPoints(layer,previous,[previous.start,previous.end]);
 const target={documentId:'doc',layerId:'photo',mask:true,maskSpace,maskWarps:history.length};
 const request={target,settings:{kind:'linear',fade:false,flip:false},colors:{foreground:'#000000',background:'#ffffff'},
   grabbed:'end',point:end,width:950,history,previous};
 const draft=createGradientDraft(request);
 try{
   assert.deepEqual(draft.view().end,end);
   assert.equal(draft.operation(true),null);
   const moved=[end[0]+.03,end[1]+.02];
   const view=draft.move(moved,false);
   assert.deepEqual(view.start,start);
   assert.ok(Math.hypot(view.end[0]-moved[0],view.end[1]-moved[1])<1e-9);
   const operation=draft.operation(true);
   assert.deepEqual(operation,draft.operation(false));
   assert.deepEqual(operation.patch.maskGradient,{...previous,end:mapImageMaskPoint(layer,previous,moved,true)});
   assert.equal(operation.patch.maskEnabled,true);
 }finally{draft.close();}
 const replacement=createGradientDraft({...request,grabbed:null,point:[.1,.2]});
 try{
   assert.equal(replacement.operation(false),null);
   replacement.move([.4,.3],false);
   const {maskGradient}=replacement.operation(true).patch;
   assert.deepEqual(maskGradient.maskSpace,maskSpace);
   assert.equal(maskGradient.maskWarpIndex,history.length);
 }finally{replacement.close();}
 const added=createGradientDraft({...request,target:{documentId:'doc',layerId:'ramp',mask:false,maskWarps:0},
   previous:null,history:[],grabbed:null,insertion:{index:1},point:[.2,.3],selection:{clip:[.1,.1,.8,.8]}});
 try{
   assert.equal(added.operation(true),null);
   added.move([.7,.34],true);
   const operation=added.operation(true);
   assert.equal(operation.action,'addLayer');
   assert.equal(operation.kind,'gradient');
   assert.equal(operation.index,1);
   assert.equal(operation.patch.gradient.end[1],.3);
   assert.deepEqual(operation.patch.gradient.clip,[.1,.1,.8,.8]);
 }finally{added.close();}
});
test('RGBA live input includes only the layers and assets required for the requested pixels',()=>{
 const paint=defaults(),visibleAsset='1'.repeat(64),hiddenAsset='2'.repeat(64),otherAsset='3'.repeat(64);
 for(const id of [visibleAsset,hiddenAsset,otherAsset])paint.assets[id]={file:'paint-'+id+'.png'};
 edit(paint,'create');
 edit(paint,'addLayer',{layerId:'pixel',kind:'pixel'});
 edit(paint,'addLayer',{layerId:'photo',kind:'image',patch:{asset:visibleAsset,maskEnabled:true,maskBase:.25}});
 edit(paint,'addLayer',{layerId:'hidden',kind:'image',patch:{asset:hiddenAsset,visible:false}});
 edit(paint,'addLayer',{layerId:'transparent',kind:'image',patch:{asset:otherAsset,opacity:0}});
 paint.imageDocuments.other={...paint.imageDocuments.doc,layers:[{...paint.imageDocuments.doc.layers[1],asset:otherAsset}]};
 const doc={id:'rgba-preview-project',revision:3,paint},input=(patch={})=>imageDocumentInput(doc,{documentId:'doc',revision:3,...patch});
 const composite=input();
 assert.deepEqual(Object.keys(composite.paint.imageDocuments),['doc']);
 assert.deepEqual(composite.paint.imageDocuments.doc.layers.map(layer=>layer.id),['pixel','photo']);
 assert.deepEqual(Object.keys(composite.assets),[visibleAsset]);
 assert.equal(composite.source,undefined);
 const thumbnail=input({resolution:64,isolatedImageLayer:'pixel'});
 assert.deepEqual(thumbnail.paint.imageDocuments.doc.layers.map(layer=>layer.id),['pixel']);
 assert.deepEqual(thumbnail.assets,{});
 for(const [id,asset] of [['hidden',hiddenAsset],['transparent',otherAsset]]){
   const original=structuredClone(paint.imageDocuments.doc);
   const tile=input({resolution:64,isolatedImageLayer:id,documentView:true});
   assert.equal(tile.imageThumbnail,true);
   assert.deepEqual(tile.paint.imageDocuments.doc.layers.map(l=>[l.id,l.visible,l.opacity]),[[id,true,1]]);
   assert.deepEqual(Object.keys(tile.assets),[asset]);
   assert.deepEqual(input({resolution:64,isolatedImageLayer:id}).paint.imageDocuments.doc.layers,[]);
   assert.deepEqual(input({resolution:256,isolatedImageLayer:id,documentView:true}).assets,{});
   assert.deepEqual(paint.imageDocuments.doc,original);
 }
 const mask=input({resolution:64,isolatedImageLayer:'photo',inspectMask:'photo'});
 assert.deepEqual(mask.paint.imageDocuments.doc.layers,[{id:'photo',maskBase:.25,maskStrokes:undefined}]);
 assert.deepEqual(mask.assets,{});
 assert.deepEqual(input({inspectMask:'hidden'}).paint.imageDocuments.doc.layers.map(l=>l.id),['hidden']);
 const window=[0,0,256],movePlane={ids:['hidden','photo'],plane:'content'};
 const lifted=input({window,movePlane}),behind=input({window,movePlane:{...movePlane,plane:'background'}});
 assert.deepEqual(lifted.paint.imageDocuments.doc.layers.map(l=>[l.id,l.maskBase]),[['photo',.25]]);
 assert.deepEqual(Object.keys(lifted.assets),[visibleAsset]);
 assert.deepEqual(behind.paint.imageDocuments.doc.layers.map(l=>l.id),['pixel']);
 assert.deepEqual(behind.assets,{});
 // Even when the selection is passed top first, the underlay ends at the
 // lowest selected layer. A visible stationary layer above it must be excluded.
 paint.imageDocuments.doc.layers.find(l=>l.id==='transparent').opacity=1;
 const under=input({window,movePlane:{...movePlane,plane:'underlay'}});
 assert.deepEqual(under.paint.imageDocuments.doc.layers.map(l=>l.id),['pixel']);
 assert.deepEqual(under.assets,{});
 assert.throws(()=>input({window,movePlane:{ids:['photo','missing'],plane:'content'}}),/移动图层预览选择无效/);
 assert.throws(()=>input({isolatedImageLayer:'missing'}),/图像图层不存在/);
 assert.throws(()=>input({inspectMask:'missing'}),/图像蒙版不存在/);
 const photo=paint.imageDocuments.doc.layers.find(layer=>layer.id==='photo');
 Object.assign(photo,{cloneSources:[otherAsset],selectionSources:[hiddenAsset],brushSources:[hiddenAsset],maskFeather:0,maskDensity:0});
 const maskThumbnail=input({resolution:64,isolatedImageLayer:'photo',inspectMask:'photo',documentView:true});
 assert.equal(maskThumbnail.imageThumbnail,true);
 assert.deepEqual(maskThumbnail.imageViewSize,[64,64]);
 assert.deepEqual(Object.keys(maskThumbnail.assets),[hiddenAsset]);
 assert.deepEqual(maskThumbnail.paint.imageDocuments.doc.layers,[{
   id:'photo',maskBase:.25,maskStrokes:undefined,selectionSources:[hiddenAsset],brushSources:[hiddenAsset],maskFeather:0,maskDensity:0
 }]);
 assert.deepEqual(Object.keys(input({isolatedImageLayer:'photo'}).assets),[visibleAsset,otherAsset,hiddenAsset]);
});
test('live requests validate mixed stroke targets, image windows and material preview modes',()=>{
 const paint={...defaults(),base:{color:'#262a30',metallic:0,roughness:.46}};
 edit(paint,'create');
 for(const layerId of ['ink','mask'])edit(paint,'addLayer',{layerId,kind:'pixel'});
 const doc={id:'live-requests',revision:3,source:{material:'demo',files:{}},paint};
 const image=options=>imageDocumentInput(doc,{revision:3,documentId:'doc',...options});
 const material=options=>livePaintInput(doc,{revision:3,...options});
 const ink={op:'image',action:'stroke',documentId:'doc',layerId:'ink',target:'pixels',
   stroke:{uv:true,rect:[.1,.1,.2,.2],color:'#dd2255',opacity:1,erase:false}};
 const mask={...ink,layerId:'mask',target:'mask',stroke:{uv:true,rect:[.2,.2,.3,.3],value:.25,opacity:1}};
 const batch=image({operations:[ink,mask],window:[0,0,512],windowOnly:true});
 assert.equal(batch.paint.imageDocuments.doc.layers[0].strokes[0].color,'#dd2255');
 assert.equal(batch.paint.imageDocuments.doc.layers[1].maskStrokes[0].value,.25);
 assert.equal(paint.imageDocuments.doc.layers[0].strokes,undefined);
 const path={uv:true,stamps:[[.15,.15,.4],[.2,.2,1]],breaks:[1],radius:.01,hardness:.45,opacity:.8,
   color:'#dd2255',erase:false,flow:.2,spacing:.18,tip:{angle:15,roundness:.8,scatter:0,grain:.3,seed:4}};
 assert.deepEqual(image({operation:{...ink,stroke:path}}).paint.imageDocuments.doc.layers[0].strokes[0].stamps,path.stamps);
 assert.throws(()=>image({operation:{...ink,stroke:{...path,breaks:[2]}}}),/表面笔触参数无效/);
 assert.throws(()=>image({operations:[ink,{...mask,documentId:'other'}]}),/同一文档/);
 assert.throws(()=>image({operation:ink,operations:[mask]}),/笔触批次无效/);
 assert.throws(()=>image({operations:Array(17).fill(ink)}),/笔触批次无效/);
 assert.throws(()=>image({window:[3585,0,512]}),/局部预览范围无效/);
 assert.deepEqual(image({brushTile:{layerId:'ink',window:[3584,0,512]}}).imageBrushTile.window,[3584,0,512]);
 assert.deepEqual(image({brushTile:{layerId:'ink',window:[3840,0,256]}}).imageBrushTile.window,[3840,0,256]);
 assert.throws(()=>image({brushTile:{layerId:'ink',window:[3841,0,256]}}),/笔刷局部底图范围无效/);
 assert.throws(()=>image({operation:ink,brushTile:{layerId:'ink',window:[0,0,512]}}),/笔刷局部底图范围无效/);
 assert.throws(()=>image({histogram:true}),/图像直方图采样参数无效/);
 const surface={op:'stroke',id:'fill',target:'material',stroke:{}};
 assert.throws(()=>material({operations:[surface,{...surface,target:'mask'}]}),/同一图层和目标/);
 assert.equal(material({operation:{op:'base',patch:{color:'#334455'}}}).paint.base.color,'#334455');
 assert.throws(()=>material({operation:{op:'base',patch:{color:'#334455'}},resolution:4096}),/4K 实时预览仅接受/);
 assert.throws(()=>material({rawLayer:true,pickUv:[.5,.5]}),/图层缩略图/);
 assert.deepEqual(material({pickUv:[.5,1]}).pickUv,[.5,1]);
 const channels={color:true,metallic:false,roughness:true};
 paint.layers.push({id:'surface',kind:'paint',name:'片材',visible:true,opacity:1,values:paint.base,channels});
 const hit=[0,0,0,0,0,1],stamps=[[...hit,.65]];
 const world={op:'stroke',id:'surface',target:'material',
   stroke:{radius:.05,hardness:.8,opacity:1,channels,values:paint.base,erase:false,stamps,mirrorX:true}};
 assert.deepEqual(material({operation:world}).paint.layers[0].strokes[0].stamps,stamps);
 assert.throws(()=>material({operation:{...world,stroke:{...world.stroke,values:{...paint.base,roughness:2}}}}),
   /表面笔触参数无效/);
 const region={...world,target:'mask',stroke:{region:'polygon',hit,value:.6,opacity:.8}};
 assert.equal(material({operation:region}).paint.layers[0].maskStrokes[0].value,.6);
 assert.throws(()=>material({operation:{...region,stroke:{...region.stroke,hit:Array(6).fill(0)}}}),
   /蒙版填充区域无效/);
});
test('local image drafts keep saved and embedded documents intact and match the committed pixels',async t=>{
 const paint={...defaults(),base:{color:'#262a30',metallic:0,roughness:.46}},layerId='ink';
 edit(paint,'create');
 edit(paint,'addLayer',{layerId:'label',kind:'shape',patch:{x:.43,y:.43,scale:.25,
   shape:{kind:'rectangle',width:360,height:400,fill:'#ce8034',stroke:null,strokeWidth:0,cornerRadius:0}}});
 edit(paint,'embedLayer',{layerId:'label',newDocumentId:'source'});
 edit(paint,'addLayer',{layerId,kind:'pixel'});
 const ink={uv:true,rect:[.39,.4,.48,.48],color:'#347adb',opacity:.85,erase:false};
 const mask={uv:true,rect:[.42,.41,.46,.47],value:.2,opacity:.8};
 edit(paint,'stroke',{layerId,target:'pixels',stroke:ink});
 edit(paint,'updateLayer',{layerId,patch:{maskFeather:5}});
 paint.imageDocuments.doc.layers.at(-1).strokes=[encodeStrokeBlock([ink])];
 const doc={id:'isolated-drawing-draft',revision:1,paint};
 const request={revision:1,documentId:'doc',resolution:256,window:[1536,1536,512],windowOnly:true};
 const operations=[
   {op:'image',action:'stroke',documentId:'doc',layerId,target:'mask',stroke:mask},
   {op:'image',action:'stroke',documentId:'doc',layerId,target:'pixels',stroke:{...ink,rect:[.45,.45,.49,.49]}}
 ];
 const snapshot=structuredClone(doc);
 const draft=imageDocumentInput(doc,{...request,operations});
 const committed=structuredClone(doc);
 for(const operation of operations)imageDocumentOperation(committed.paint,operation);
 const saved=imageDocumentInput(committed,request);
 assert.deepEqual(doc,snapshot);
 assert.deepEqual(draft,saved);
 assert.deepEqual(Object.keys(draft.embeddedDocuments),['source']);
 if(!existsSync(paintToolsPath()))return;
 t.after(stopLivePaint);
 const originalPixels=await livePaint(imageDocumentInput(doc,request));
 const draftPixels=await livePaint(draft),savedPixels=await livePaint(saved);
 assert.deepEqual(draftPixels,savedPixels);
 assert.notDeepEqual(draftPixels,originalPixels);
});
test('paired move snapshot keeps individual native pixels and layer order',async t=>{
 const paint=defaults();edit(paint,'create');
 for(const [layerId,x,fill] of [['mark',.48,'#dc7a35'],['label',.51,'#a7d3e1']]){
   edit(paint,'addLayer',{layerId,kind:'shape',patch:{x,y:.5,scale:.16,opacity:.56,
     shape:{kind:'rectangle',width:128,height:82,fill,stroke:null,strokeWidth:0,cornerRadius:0}}});
 }
 const doc={id:'move-planes',revision:3,paint};
 const parts=[{id:'mark',window:[1800,1920,256]},{id:'label',window:[1800,1900,512]}];
 const request={documentId:'doc',revision:3,moveTiles:{parts,interleaved:false}};
 const input=imageMoveTilesInput(doc,request);
 assert.deepEqual(input.imageMoveTiles.map(pair=>pair.map(tile=>tile.paint.imageDocuments.doc.layers.map(l=>l.id))),
   [[['label'],['mark']],[['mark'],['label']]]);
 const interleaved=imageMoveTilesInput(doc,{...request,moveTiles:{parts,interleaved:true}});
 assert.deepEqual(interleaved.imageMoveTiles.map(pair=>pair.map(tile=>tile.paint.imageDocuments.doc.layers.map(l=>l.id))),
   [[[],['mark']],[[],['label']]]);
 assert.throws(()=>imageMoveTilesInput(doc,{...request,moveTiles:{...request.moveTiles,parts:[parts[0],{...parts[1],window:[0,0,1536]}]}}),
   /移动图层准备参数无效/);
 assert.throws(()=>imageMoveTilesInput(doc,{...request,moveTiles:{...request.moveTiles,parts:[parts[0],{...parts[1],window:[4000,0,256]}]}}),
   /局部预览范围无效/);
 t.after(stopLivePaint);
 const expected=[];
 for(const config of input.imageMoveTiles.flat()){
   const tile=await livePaint(config);
   assert.equal(tile[0],87);
   assert.ok(tile.subarray(1).some(byte=>byte!==0));
   expected.push(tile.subarray(1));
 }
 assert.deepEqual(gunzipSync(await livePaint(input)),Buffer.concat(expected));
});

test('small native brush tiles match a crop of all five full tile planes',async t=>{
 const paint=defaults();edit(paint,'create');
 for(const [layerId,x] of [['under',.47],['ink',.52],['over',.56]]){
   edit(paint,'addLayer',{layerId,kind:'shape',patch:{x,y:.5,scale:1,
     shape:{kind:'rectangle',width:280,height:190,fill:'#438caf',stroke:null,strokeWidth:0,cornerRadius:0}}});
 }
 edit(paint,'createMask',{layerId:'ink',rect:[.49,.47,.55,.53],reveal:true});
 edit(paint,'updateLayer',{layerId:'ink',patch:{maskFeather:8}});
 const doc={id:'brush-tile-sizes',revision:1,paint};
 const read=async window=>gunzipSync(await livePaint(imageDocumentInput(doc,{documentId:'doc',revision:1,
   brushTile:{layerId:'ink',window}})));
 t.after(stopLivePaint);
 const full=await read([1792,1792,512]),small=await read([1920,1920,256]);
 assert.equal(full.readUInt32LE(0),15);assert.equal(small.readUInt32LE(0),15);
 let largeOffset=4,smallOffset=4;
 for(const lanes of [4,4,4,1,1]){
   const bytes=lanes*4;
   for(let y=0;y<256;y++){
     const src=largeOffset+((y+128)*512+128)*bytes,dst=smallOffset+y*256*bytes;
     assert.deepEqual(small.subarray(dst,dst+256*bytes),full.subarray(src,src+256*bytes));
   }
   largeOffset+=512*512*bytes;smallOffset+=256*256*bytes;
 }
 assert.equal(largeOffset,full.length);assert.equal(smallOffset,small.length);
});

test('rectangular move planes keep native mask pixels across tile seams and grid edges',async t=>{
 const paint=defaults();edit(paint,'create');
 for(const [layerId,fill,scale] of [['base','#bc5730',1],['band','#5797bd',.52]]){
   edit(paint,'addLayer',{layerId,kind:'shape',patch:{x:.81,y:.81,scale,opacity:.68,
     shape:{kind:'rectangle',width:1200,height:980,fill,stroke:null,strokeWidth:0,cornerRadius:0}}});
 }
 edit(paint,'createMask',{layerId:'band',rect:[.64,.64,.91,.96],reveal:true});
 edit(paint,'updateLayer',{layerId:'band',patch:{maskFeather:33}});
 const doc={id:'move-strips',revision:3,paint};
 const input=(window,fields={isolatedImageLayer:'band'})=>
   imageDocumentInput(doc,{documentId:'doc',revision:3,window,windowOnly:true,...fields});
 t.after(stopLivePaint);
 for(const [left,top,width,height] of [[2450,3710,1646,386],[3710,2450,386,1646]]){
   const window=[left,top,width,height];
   const actual=await livePaint(input(window));
   assert.equal(actual.length,1+width*height*4);
   assert.equal(actual[0],87);
   const expected=Buffer.alloc(width*height*4);
   for(let row=0;row<height;row+=1024)for(let col=0;col<width;col+=1024){
     const x=Math.min(left+col,3072),y=Math.min(top+row,3072);
     const tile=await livePaint(input([x,y,1024]));
     assert.equal(tile[0],87);
     for(let j=0;j<Math.min(height-row,1024);j++){
       const start=1+4*((top+row-y+j)*1024+left+col-x);
       tile.copy(expected,4*((row+j)*width+col),start,start+4*Math.min(width-col,1024));
     }
   }
   assert.ok(expected.some((value,index)=>index%4===3&&value>0&&value<174));
   assert.deepEqual(actual.subarray(1),expected);
 }
 assert.throws(()=>input([2451,3710,1646,386]),/局部预览范围无效/);
 assert.throws(()=>input([0,0,2048,1025]),/局部预览范围无效/);
 assert.throws(()=>input([2450,3710,1646,386],{windowOnly:false}),/局部预览范围无效/);
});

test('full detail preview and PNG export honor a rectangular document through the native process',async t=>{
 const paint=defaults();
 edit(paint,'create',{patch:{width:96,height:64}});
 edit(paint,'addLayer',{layerId:'mark',kind:'shape',patch:{x:.5,y:.5,scale:.04,opacity:.7,
   shape:{kind:'rectangle',width:512,height:512,fill:'#dc7a35',stroke:null,strokeWidth:0,cornerRadius:0}}});
 const doc={id:'detail-preview',revision:3,paint},request={revision:3,documentId:'doc'};
 t.after(stopLivePaint);
 const rgba=await livePaint(imageDocumentInput(doc,{...request,resolution:4096,documentView:true}));
 assert.equal(rgba.length,96*64*4);
 assert.ok(rgba.some(byte=>byte!==0));
 const exportInput=await imageExportInput(doc,request);
 const png=await livePaint(exportInput);
 assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
 assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[96,64]);
 const scratch=mkdtempSync(path.join(tmpdir(),'arachne-image-output-test-'));
 t.after(()=>rmSync(scratch,{recursive:true,force:true}));
 const outputFile=path.join(scratch,'output.png');
 assert.equal(await livePaint(exportInput,{outputFile}),png.length);
 assert.deepEqual(readFileSync(outputFile),png);
});

test('document export plans keep linear data, profile proofs and float EXR distinct',async t=>{
 const paint=defaults();
 edit(paint,'create',{patch:{width:96,height:64,colorSpace:'display-p3'}});
 const doc={id:'export-plan',revision:3,paint},request={revision:3,documentId:'doc'};
 const exr=await imageExportInput(doc,{...request,exr:{space:'lin_p3d65_scene',bitDepth:16}});
 assert.equal(exr.exportExr.sourceMatrix,null);
 assert.equal(exr.exportExr.inverseSource,false);
 assert.deepEqual(exr.exportExr.primaries.slice(0,2),[.68,.32]);
 const profile=Buffer.alloc(132);
 profile.writeUInt32BE(profile.length);profile.write('CMYK',16);profile.write('Lab ',20);profile.write('acsp',36);
 const outputProfile={data:profile.toString('base64'),intent:'relative'};
 const prepare=settings=>{
   const scratch=mkdtempSync(path.join(tmpdir(),'arachne-export-profile-test-'));
   t.after(()=>rmSync(scratch,{recursive:true,force:true}));
   return imageExportInput(doc,{...request,outputProfile,...settings},{scratch});
 };
 const tiff=await prepare({});
 assert.equal(tiff.imageTiff,true);
 assert.deepEqual(readFileSync(tiff.exportProfile.file),profile);
 const proof={space:'srgb',paper:false,point:[95,63]};
 const point=await prepare({proof});
 assert.deepEqual(point.imageViewSize,[1,1]);
 assert.deepEqual(point.imageProof,{point:[95,63]});
 await assert.rejects(prepare({proof:{...proof,point:[96,0]}}),/图像范围/);
 await assert.rejects(prepare({outputSpace:'srgb'}),/单个颜色转换目标/);
});

test('image folders preserve sibling order, clipping ownership, nested masks and inherited locks',()=>{
 const paint=defaults();edit(paint,'create');
 for(const layerId of ['base','clip','other'])edit(paint,'addLayer',{layerId,kind:'pixel'});
 edit(paint,'setClipping',{layerId:'clip',clipped:true});
 assert.throws(()=>edit(paint,'groupLayers',{layerId:'folder',layerIds:['clip']}),/对应底层一起成组/);
 edit(paint,'groupLayers',{layerId:'folder',layerIds:['base','clip']});
 edit(paint,'createMask',{layerId:'folder',reveal:false});
 edit(paint,'addLayer',{layerId:'nested',kind:'group',parentId:'folder'});
 edit(paint,'moveLayer',{layerId:'other',anchorId:'nested',placement:'inside'});
 assert.throws(()=>edit(paint,'moveLayer',{layerId:'folder',anchorId:'nested',placement:'inside'}),/移入自身/);
 edit(paint,'updateLayer',{layerId:'folder',patch:{locked:true,visible:false}});
 assert.throws(()=>edit(paint,'updateLayer',{layerId:'other',patch:{opacity:.5}}),/上级组已锁定/);
 const doc={id:'image-folders',revision:1,paint};
 assert.deepEqual(imageDocumentInput(doc,{documentId:'doc',revision:1}).paint.imageDocuments.doc.layers,[]);
 edit(paint,'updateLayer',{layerId:'folder',patch:{locked:false,visible:true}});
 edit(paint,'duplicateLayer',{layerId:'folder',patch:{id:'duplicate'}});
 validateImageDocuments(paint,checks);
 const layers=paint.imageDocuments.doc.layers,copy=layers.find(layer=>layer.id==='duplicate');
 assert.equal(copy.maskBase,0);
 const nested=layers.find(layer=>layer.parentId==='duplicate'&&layer.kind==='group');
 assert.ok(nested&&nested.id!=='nested'&&layers.some(layer=>layer.parentId===nested.id&&layer.id!=='other'));
 const isolated=imageDocumentInput(doc,{documentId:'doc',revision:1,isolatedImageLayer:'other'});
 assert.equal(isolated.paint.imageDocuments.doc.layers[0].parentId,undefined);
 edit(paint,'ungroupLayer',{layerId:'folder'});
 assert.equal(paint.imageDocuments.doc.layers.find(layer=>layer.id==='nested').parentId,undefined);
 validateImageDocuments(paint,checks);
});
test('single edits keep new folders out of a clipping run and repair clips after moving their base',()=>{
 const paint=defaults();edit(paint,'create');
 edit(paint,'addLayer',{layerId:'parent',kind:'group'});
 for(const layerId of ['base','clip','glaze','floating'])
   edit(paint,'addLayer',{layerId,kind:'pixel',parentId:'parent'});
 for(const layerId of ['clip','glaze'])edit(paint,'setClipping',{layerId,clipped:true});
 edit(paint,'createMask',{layerId:'base',reveal:false,rect:[.25,.25,.75,.75]});
 edit(paint,'addLayer',{layerId:'folder',kind:'group',parentId:'parent',index:2});
 const layers=paint.imageDocuments.doc.layers;
 assert.deepEqual(layers.map(l=>l.id),['parent','base','clip','glaze','folder','floating']);
 edit(paint,'moveLayer',{layerId:'floating',anchorId:'clip',placement:'below'});
 assert.equal(imageClippingBase(layers,2).id,'base');
 assert.equal(layers[2].clipped,true);
 const mask=structuredClone(layers[1].maskStrokes);
 edit(paint,'moveLayer',{layerId:'base',anchorId:'folder',placement:'inside'});
 assert.deepEqual(layers.slice(1,4).map(l=>[l.id,l.clipped]),[['floating',undefined],['clip',undefined],['glaze',undefined]]);
 assert.deepEqual(layers.find(l=>l.id==='base').maskStrokes,mask);
 validateImageDocuments(paint,checks);
});

test('layer bake and sampling retain pass-through backdrops and the outermost rasterize lock',()=>{
 const layer=(id,change={})=>({id,name:id,kind:'pixel',visible:true,opacity:1,blend:'normal',...change});
 const group=(id,change={})=>layer(id,{kind:'group',blend:'passThrough',...change});
 const layers=[layer('background'),group('outer',{name:'锁定外组'}),layer('paper',{parentId:'outer'}),
   group('effects',{parentId:'outer'}),layer('levels',{kind:'adjustment',parentId:'effects'}),layer('line',{parentId:'outer'})];
 assert.throws(()=>planImageCombine(layers,'mergeSelected',['effects','line']),/依赖下方的颜色/);
 const ids=layers=>layers.map(layer=>layer.id);
 const underlay=imageLayersBeforeAdjustment(layers,'levels');
 assert.deepEqual(ids(underlay),['background','paper']);
 assert.ok(underlay.every(layer=>layer.parentId===undefined));
 const paint={assets:{},imageDocuments:{doc:{width:2048,height:512,colorSpace:'srgb',layers}}};
 const input=imageDocumentInput({id:'preview',revision:1,paint},{documentId:'doc',revision:1,beforeImageLayer:'levels'});
 assert.deepEqual(input.paint.imageDocuments.doc.layers,underlay);
 assert.deepEqual(ids(imageLayersThrough(layers,'levels')),['background','outer','paper','effects','levels']);
 layers[3].styles={shadow:{enabled:true}};
 const merge=planImageCombine(layers,'mergeSelected',['line','effects']);
 assert.deepEqual(ids(merge.render),['effects','levels','line']);
 assert.deepEqual(merge.render.map(layer=>layer.parentId),[undefined,'effects',undefined]);
 layers[1].locked=true;
 layers[4].locked=true;
 assert.throws(()=>planImageCombine(layers,'rasterize',['effects']),{status:423,message:'「锁定外组」已锁定'});
});

test('baked layer edits preserve clipping appearance and leave original stroke buffers in place',()=>{
 const pixels={id:'base',name:'底板',kind:'pixel',visible:true,opacity:.61,blend:'multiply',
   blendIf:{source:[0,0,147,255],backdrop:[0,8,192,255]},strokes:[{uv:true,value:.35}]};
 const clipped={id:'clip',name:'色带',kind:'pixel',visible:true,opacity:.7,blend:'screen',clipped:true};
 const top={id:'top',name:'保留层',kind:'pixel',visible:true,opacity:1,blend:'normal',clipped:true};
 const layers=[pixels,clipped,top];
 const merge=planImageCombine(layers,'mergeDown',['clip'],{persist:true});
 const merged=applyImageCombine(layers,merge,'baked');
 assert.equal(merge.render[0].blend,'normal');
 assert.equal(merge.render[0].blendIf,undefined);
 assert.equal(merge.render[0].strokes,pixels.strokes);
 assert.deepEqual(merged.map(layer=>layer.id),['base','top']);
 assert.deepEqual(merged[0].blendIf,pixels.blendIf);
 assert.equal(merged[0].opacity,.61);
 assert.equal(merged[0].blend,'multiply');
 assert.equal(merged[0].raster,'baked');
 assert.equal(merged[1],top);
 assert.equal(clipped.visible,true);

 const stamp=planImageCombine(layers,'stampVisible',[],{persist:true,newId:'stamp'});
 const stamped=applyImageCombine(layers,stamp,'stamped');
 assert.deepEqual(stamped.map(layer=>layer.visible),[false,false,false,true]);
 assert.equal(stamped[0].strokes,pixels.strokes);
 assert.equal(stamped[3].raster,'stamped');
 assert.throws(()=>planImageCombine(layers,'stampVisible',[],{persist:true,newId:'base'}),/盖印图层编号无效/);
});

test('independent compositor preserves transparency, mask edits, layer order, linear blending and transform',()=>{
 const script=`import numpy as np
from PIL import Image
from tests.python_reference.image_documents import composite_document,png_bytes
from tests.python_reference.paint_worker import sample_document
field=np.array([[[255,0,0,255],[0,0,0,0]]],dtype=np.uint8);v,a=sample_document(field,np.array([.5]),np.array([.5]),'color');assert np.allclose(v,[1,0,0]) and np.allclose(a,.5)
gray=np.full((1,1,4),128,dtype=np.uint8);gray[:,:,3]=255;v,a=sample_document(gray,np.array([.5]),np.array([.5]),'color',linear=True);assert np.allclose(v,128/255)
base=dict(id='p',kind='pixel',name='pixel',visible=True,locked=False,opacity=1,blend='normal',maskEnabled=True,maskBase=1,strokes=[dict(uv=True,rect=[.1,.1,.9,.9],color='#ff0000',opacity=1,erase=False)],maskStrokes=[dict(uv=True,rect=[.1,.1,.4,.9],value=0,opacity=1)])
doc=dict(name='doc',width=4096,height=4096,colorSpace='srgb',layers=[base]);p=composite_document(doc,{},64)
assert p[32,16,3]==0 and list(p[32,32])==[255,0,0,255] and p[0,0,3]==0
blue={**base,'id':'b','maskEnabled':False,'maskStrokes':[],'opacity':.5,'strokes':[dict(uv=True,rect=[0,0,1,1],color='#0000ff',opacity=1,erase=False)]};doc['layers'].append(blue);p=composite_document(doc,{},64)
assert np.max(np.abs(p[32,32,:3].astype(int)-[188,0,188]))<=1 and p[32,32,3]==255
assert list(p[0,0,:3])==[0,0,255] and abs(int(p[0,0,3])-128)<=1
base['maskEnabled']=False;base['strokes'].append(dict(transformUV=dict(rect=[0,0,1,1],offset=[.5,0],scale=[1,1],angle=0,copy=False,interpolation='nearest')));doc['layers']=[base];p=composite_document(doc,{},64)
assert p[32,16,3]==0 and p[32,48,3]==255
gradient=dict(kind='linear',start=[.25,.5],end=[.75,.5],colors=['#ff0000','#0000ff'],alpha=[1,0],clip=[.1,.1,.9,.9])
layer=dict(id='gradient',kind='gradient',visible=True,opacity=1,blend='normal',maskEnabled=False,gradient=gradient)
doc['layers']=[layer];p=composite_document(doc,{},64)
assert list(p[32,12])==[255,0,0,255] and p[32,52,3]==0 and p[0,12,3]==0
assert list(p[32,31,:3])==[255,0,0] and abs(int(p[32,31,3])-131)<=1
layer['gradientTransform']=[1,0,0,1,.125,.0625]
shifted=composite_document(doc,{},64)
assert np.array_equal(p[:-4,:-8],shifted[4:,8:])
assert not shifted[:4,:,3].any() and not shifted[:,:8,3].any()
layer['gradientTransform']=[1,0,0,1,2,0]
assert not composite_document(doc,{},64).any()
unclipped={k:v for k,v in gradient.items() if k!='clip'}
layer['gradient']=unclipped
assert composite_document(doc,{},64)[:,:,3].min()==255
layer['gradient']=gradient
del layer['gradientTransform']
from pathlib import Path
from tempfile import TemporaryDirectory
with TemporaryDirectory() as root:
 selection=Path(root)/'selection.png'
 coverage=np.zeros((4096,4096),dtype=np.uint8)
 coverage[1024:3072,1024:2048]=128
 coverage[1024:3072,2048:3072]=255
 Image.fromarray(coverage).save(selection)
 layer['gradient']={**gradient,'clip':[.25,.25,.75,.75],'coverage':'soft','alpha':[1,1]}
 assets={'soft':str(selection)}
 before=composite_document(doc,assets,64)
 assert before[25,22,3]==128 and before[25,42,3]==255
 layer['gradientTransform']=[0,1,-1,0,1,0]
 rotated=composite_document(doc,assets,64)
 assert np.array_equal(rotated,np.rot90(before,-1))
 layer['gradient']=gradient
 del layer['gradientTransform']
gradient.update(kind='radial',start=[.5,.5],end=[.75,.5],alpha=[1,1],polygon=[[.1,.1],[.9,.1],[.1,.9]])
q=composite_document(doc,{},64)
assert q[32,31,3]==0 and q[30,30,0]>q[30,30,2]
assert list(q[9,12])==[0,0,255,255]
mask=dict(kind='linear',start=[.25,.5],end=[.75,.5],colors=['#000000','#ffffff'],alpha=[1,1])
layer['maskGradient']=mask;layer['maskBase']=1;layer['maskEnabled']=True
layer['maskStrokes']=[dict(uv=True,rect=[.4,.4,.6,.6],value=0,opacity=1)]
q=composite_document(doc,{},64,inspect_mask='gradient')
assert list(q[32,8])==[0,0,0,255] and list(q[32,55])==[255,255,255,255]
assert q[32,32,0]==0 and abs(int(q[8,32,0])-131)<=1
bottom={**base,'strokes':[dict(uv=True,rect=[0,0,1,1],color='#ff0000',opacity=1,erase=False)]}
folder=dict(id='folder',kind='group',visible=True,opacity=1,blend='passThrough',maskEnabled=False,maskBase=1)
invert=dict(id='invert',kind='adjustment',parentId='folder',visible=True,opacity=1,blend='normal',maskEnabled=False,adjustment={'type':'invert'})
doc['layers']=[bottom,invert,folder]
assert list(composite_document(doc,{},64)[32,32])==[0,255,255,255]
folder['blend']='normal'
assert list(composite_document(doc,{},64)[32,32])==[255,0,0,255]
folder.update(blend='passThrough',opacity=.5,maskEnabled=True,maskStrokes=[dict(uv=True,rect=[0,0,.5,1],value=0,opacity=1)])
grouped=composite_document(doc,{},64)
assert list(grouped[32,16])==[255,0,0,255] and list(grouped[32,48])==[188,188,188,255]
from io import BytesIO
for color_space,key,value in [('linear','gamma',1),('srgb','srgb',0)]:
 with Image.open(BytesIO(png_bytes(p,color_space))) as encoded:
  assert encoded.info[key] == value
  assert np.array_equal(np.asarray(encoded),p)
import tempfile
from pathlib import Path
with tempfile.TemporaryDirectory() as folder:
 file=Path(folder)/'asset.png';Image.new('RGBA',(32,16),(0,220,40,180)).save(file)
 image=dict(id='image',kind='image',name='asset',visible=True,locked=False,opacity=1,blend='normal',maskEnabled=False,maskBase=1,asset='png',x=.5,y=.5,scale=1,rotation=0,stretch=[1,1])
 doc['layers']=[image];p=composite_document(doc,{'png':str(file)},512)
 assert p.shape==(512,512,4) and p[128,256,3]==180 and p[384,256,3]==0
`;const result=spawnSync(process.env.ARACHNE_PYTHON||'python',['-c',script],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
});

test('canvas anchors retain the selected source edge; nonuniform resize keeps path and selection coordinates',()=>{
 for(let anchor=0;anchor<9;anchor++){
   const paint=defaults();
   edit(paint,'create',{patch:{width:512,height:1024}});
   const doc=paint.imageDocuments.doc;
   const region={name:'页边',rect:[.46,.42,.51,.52]};
   const path={id:'cutline',name:'裁线',geometry:{closed:false,anchors:[{point:[.48,.45]},{point:[.51,.52]}]}};
   edit(paint,'saveSelection',{patch:region});edit(paint,'savePath',{patch:path});
   edit(paint,'resizeCanvas',{patch:{width:612,height:984,anchor}});
   assert.deepEqual(doc.frame,[1792-50*(anchor%3),1536+20*Math.floor(anchor/3),612,984]);
   const frame=[...doc.frame];
   edit(paint,'resizeImage',{patch:{width:700,height:77}});
   assert.deepEqual(doc.frame,frame);
   assert.deepEqual([doc.width,doc.height],[700,77]);
   assert.deepEqual(doc.selections,[region]);assert.deepEqual(doc.paths,[path]);
   assert.throws(()=>edit(paint,'cropCanvas',{patch:{width:700,height:77,left:5,top:0}}));
   assert.deepEqual(doc.frame,frame);
 }
});

test('inverting a coverage selection on a banner only selects visible document pixels',{
 skip:!existsSync(paintToolsPath())&&'build the Rust workbench tools'
},()=>{
 const request={size:64,frame:[1024,1792,2048,512],assets:{},selection:{
   source:'refine',operation:'invert',previous:{rect:[.375,.46875,.5,.5]}
 }};
 const coverage=spawnSync(paintToolsPath(),['image-selection'],{input:JSON.stringify(request),windowsHide:true});
 assert.equal(coverage.status,0,coverage.stderr.toString());
 const script=`import sys, struct
from io import BytesIO
import numpy as np
from PIL import Image
out=sys.stdin.buffer.read()
offset=4+struct.unpack('>I',out[:4])[0]
mask=np.asarray(Image.open(BytesIO(out[offset:])))
expected=np.zeros((64,64),dtype=np.uint8)
expected[28:36,16:48]=255
expected[30:32,24:32]=0
assert np.array_equal(mask,expected)`;
 const result=spawnSync(process.env.ARACHNE_PYTHON||'python',['-B','-c',script],{
   cwd:new URL('../',import.meta.url),encoding:'utf8',input:coverage.stdout
 });
 assert.equal(result.status,0,result.stderr);
});

test('saved drawing validates flood, repair source ownership and authored mask coordinates',()=>{
 const paint=defaults(),layerId='ink',asset='a'.repeat(64),backdrop='b'.repeat(64);
 for(const id of [asset,backdrop])paint.assets[id]={file:id+'.png',width:4096,height:4096};
 edit(paint,'create');
 edit(paint,'addLayer',{layerId,kind:'pixel'});
 const flood={uv:true,flood:{point:[.5,.5],tolerance:25,contiguous:true},color:'#446688',opacity:1,erase:false};
 const heal={uv:true,stamps:[[.5,.5,1]],radius:.01,hardness:.8,opacity:.6,color:'#446688',erase:false,
   clone:{kind:'heal',asset,backdrop,offset:[.2,0]}};
 edit(paint,'stroke',{layerId,target:'pixels',stroke:flood});
 edit(paint,'stroke',{layerId,target:'pixels',stroke:heal});
 edit(paint,'stroke',{layerId,target:'mask',stroke:{uv:true,rect:[.2,.2,.7,.7],opacity:1,value:.25}});
 validateImageDocuments(paint,checks);
 const invalid=change=>{
   const next=structuredClone(paint);
   change(next.imageDocuments.doc.layers[0]);
   return ()=>validateImageDocuments(next,checks);
 };
 assert.throws(invalid(layer=>layer.strokes[0].flood.tolerance=256),/油漆桶填充/);
 assert.throws(invalid(layer=>layer.cloneSources.pop()),/仿制源偏移/);
 assert.throws(invalid(layer=>delete layer.strokes[1].clone.backdrop),/仿制源偏移/);
 assert.throws(invalid(layer=>layer.maskStrokes[0].maskWarpIndex=1),/蒙版笔触变形位置/);
});

test('drawing snapshot validation rejects invalid geometry, material bindings and asset dimensions',()=>{
 const paint=defaults(),layerId='ink',source='a'.repeat(64);
 paint.assets[source]={file:'source.png',width:4096,height:4096};
 edit(paint,'create',{patch:{width:1024,height:512}});
 edit(paint,'addLayer',{layerId,kind:'pixel'});
 edit(paint,'bind',{channel:'color',newLayerId:'linked'});
 const layer=paint.imageDocuments.doc.layers[0];
 layer.raster=source;
 validateImageDocuments(paint,checks);
 const invalid=change=>{
   const next=structuredClone(paint);
   change(next,next.imageDocuments.doc,next.imageDocuments.doc.layers[0]);
   return ()=>validateImageDocuments(next,checks);
 };
 assert.throws(invalid((_,doc)=>doc.frame=[3500,0,1024,512]),/图像文档无效/);
 assert.throws(invalid((_,doc,layer)=>layer.clipped=true),/剪贴蒙版/);
 assert.throws(invalid((_,doc,layer)=>layer.maskTransform=[1,0,1,0,0,0]),/蒙版链接或变换/);
 assert.throws(invalid(next=>next.assets[source].width=2048),/栅格图层底稿尺寸/);
 assert.throws(invalid(next=>next.layers[0].documentMaps={madeUp:'doc'}),/图像文档引用无效/);
 assert.throws(invalid(next=>next.layers[0].documentMaps={color:'missing'}),/只能绑定/);
});

test('canvas text draft keeps its anchor when resizing and discards a cancelled resize',()=>{
 const box={width:1536,height:1536},point=[.25,.125];
 const draft=createCanvasTextDraft({point:[.625,.5],fontSize:120});
 try{
   assert.equal(draft.command({action:'draw',point,distance:4}),false);
   assert.equal(draft.command({action:'draw',point,distance:100}),true);
   assert.deepEqual(draft.command({action:'placement'}),{point,box});
   const {transform}=draft.command({action:'layout',canvas:[1024,0,0,1024,9,21],stage:[1200,900],scroll:40});
   assert.equal(transform,'matrix(0.25,0,0,0.25,265,149)');
   assert.deepEqual(draft.command({action:'commit',content:'维修 071'}),{action:'save',content:'维修 071',box,point});
 }finally{draft.close();}
 const editing=createCanvasTextDraft({point,fontSize:120,paragraph:box,original:'维修 071'});
 try{
   const resize=(action,point)=>editing.command({action,point,client:[0,0]});
   assert.equal(resize('resizeStart',[.625,.5]),true);
   resize('resize',[.5,.625]);
   assert.deepEqual(editing.command({action:'placement'}).box,{width:1024,height:2048});
   editing.command({action:'resizeEnd',keep:false});
   assert.deepEqual(editing.command({action:'commit',content:'维修 071'}),{action:'close'});
   assert.deepEqual(editing.command({action:'commit',content:'\uFEFF  '}),{action:'empty'});
 }finally{editing.close();}
});
test('drawing snapshots validate editable text and layer appearance with the editor defaults',()=>{
 const paint=defaults(),asset='a'.repeat(64),font='b'.repeat(64),layerId='title';
 paint.assets[asset]={file:'title.png',width:232,height:112};
 paint.textFonts={[font]:{weights:[[530,'Medium']]}};
 edit(paint,'create');
 edit(paint,'addLayer',{layerId,kind:'image',patch:{asset}});
 const defaultsFor=id=>Object.fromEntries(Object.entries(textEffects[id].fields).map(([field,spec])=>[field,spec.value]));
 const outline=defaultsFor('outline'),shadow={...defaultsFor('shadow'),x:-16};
 const layer=paint.imageDocuments.doc.layers[0];
 const text=checkedText({...textDefaults,font,weight:530,content:'\uFEFF  设备 04\r\n维修\r记录',box:{width:160,height:64},
   effects:{outline,shadow}},paint.textFonts);
 assert.equal(text.content,'\uFEFF  设备 04\n维修\n记录');
 assert.equal(textLayerName(text),'文字 · 设备 04');
 assert.equal(textLayerName({content:'a'.repeat(79)+'🛠'}),'文字 · '+'a'.repeat(79));
 assert.throws(()=>checkedText({...text,weight:400},paint.textFonts),/字体、字距或行距/);
 layer.text=text;
 layer.textOrigin=paragraphOrigin(text);
 assert.deepEqual(layer.textOrigin,[48,20]);
 edit(paint,'updateLayer',{layerId,patch:{styles:{outline:{...outline,enabled:true,position:'inside'}},
   blendIf:{source:[0,0,210,240],backdrop:[16,64,255,255]},edgeDecontaminate:{color:'#ffffff',amount:.35}}});
 validateImageDocuments(JSON.parse(JSON.stringify(paint)),checks);
 const invalid=change=>{
   const next=structuredClone(paint);
   change(next.imageDocuments.doc.layers[0]);
   return ()=>validateImageDocuments(next,checks);
 };
 assert.throws(invalid(layer=>layer.text.content+='\r\n'),/图像文字/);
 assert.throws(invalid(layer=>layer.styles.outline.position='invalid'),/图层样式/);
 assert.throws(invalid(layer=>layer.blendIf.backdrop=[16,12,255,255]),/明暗混合/);
 assert.throws(invalid(layer=>layer.edgeDecontaminate.amount=1.1),/边缘去杂色/);
});

test('named selections and paths keep their payloads through replacement and deletion',()=>{
 const paint=defaults();
 edit(paint,'create');
 const doc=paint.imageDocuments.doc;
 const named={name:'  机身区域  ',rect:[.1,.2,.6,.8],feather:3};
 edit(paint,'saveSelection',{patch:named});
 assert.deepEqual(doc.selections,[{...named,name:'机身区域'}]);
 assert.throws(()=>edit(paint,'saveSelection',{patch:{...named,name:'机身区域'}}),/同名选区/);
 const coverage='a'.repeat(64),outline={size:512,path:'M1 1H2 M1 2V3 '.repeat(1800)};
 paint.assets[coverage]={width:4096,height:4096};
 edit(paint,'saveSelection',{patch:{...named,name:'软边',coverage,outline}});
 validateImageDocuments(paint,checks);
 assert.deepEqual(doc.selections[1].outline,outline);
 for(const path of [outline.path+'<',outline.path+'😀','😀','']){
   doc.selections[1].outline={size:512,path};
   assert.throws(()=>validateImageDocuments(paint,checks),/已存选区轮廓无效/);
 }
 doc.selections[1].outline=outline;
 paint.assets[coverage].width=2048;
 assert.throws(()=>validateImageDocuments(paint,checks),/选区覆盖图不存在/);
 edit(paint,'deleteSelection',{patch:{name:'软边'}});
 const path={id:'path',name:'机身轮廓',geometry:{closed:true,anchors:[
   {point:[.1,.2],outgoing:[.2,0]},{point:[.6,.8],incoming:[-.1,.2]}
 ]}};
 edit(paint,'savePath',{patch:path});
 const other={...path,id:'other',name:'另外一条路径'};
 edit(paint,'savePath',{patch:other});
 const untouched=doc.paths[1];
 const modified={...path,geometry:{...path.geometry,anchors:[...path.geometry.anchors,{point:[.5,.3]}]}};
 edit(paint,'savePath',{patch:modified});
 assert.deepEqual(doc.paths,[modified,other]);
 assert.equal(doc.paths[1],untouched);
 assert.throws(()=>edit(paint,'savePath',{patch:{...path,geometry:{...path.geometry,anchors:[{point:[.1,.2]}]}}}),/路径参数无效/);
 assert.deepEqual(doc.paths,[modified,other]);
 edit(paint,'deleteSelection',{patch:{name:named.name}});
 edit(paint,'deletePath',{patch:{id:path.id}});
 assert.equal(doc.paths[0],untouched);
 edit(paint,'deletePath',{patch:{id:other.id}});
 assert.ok(!('paths' in doc)&&!('selections' in doc));
 assert.throws(()=>edit(paint,'deletePath',{patch:{id:path.id}}),/路径不存在/);
});

test('project working space is inherited, with raw data kept separate',()=>{
 const paint={...defaults(),workingColorSpace:'display-p3'};
 edit(paint,'create');
 assert.equal(paint.imageDocuments.doc.colorSpace,'display-p3');
 assert.throws(()=>edit(paint,'create',{documentId:'other',patch:{colorSpace:'srgb'}}),/工程工作色彩空间/);
 assert.throws(()=>edit(paint,'update',{patch:{colorSpace:'linear'}}),/由工程设定/);
 assert.throws(()=>edit(paint,'linkedColorCopy',{newDocumentId:'proof',newLayerId:'proof-ink',patch:{colorSpace:'srgb'}}),/导出时/);
 edit(paint,'create',{documentId:'raw',patch:{colorSpace:'linear'}});
 edit(paint,'duplicate',{newDocumentId:'copy'});
 const restored=restoreArchivedPaint(paint);
 assert.equal(restored.workingColorSpace,'display-p3');
 assert.deepEqual(Object.values(restored.imageDocuments).map(doc=>doc.colorSpace),['display-p3','linear','display-p3']);
});

test('legacy project conversion preserves layered previews and truly exports in the shared profile',async t=>{
 if(!existsSync(paintToolsPath()))return t.skip('Rust drawing tool is unavailable');
 const paint=defaults();
 edit(paint,'create',{patch:{width:32,height:16}});
 edit(paint,'addLayer',{layerId:'ink',kind:'shape',patch:{shape:{kind:'rectangle',width:32,height:16,fill:'#ba4477',stroke:null,strokeWidth:0,cornerRadius:0}}});
 edit(paint,'addLayer',{layerId:'inverse',kind:'adjustment',patch:{adjustment:{type:'invert'}}});
 edit(paint,'linkedColorCopy',{newDocumentId:'proof',newLayerId:'proof-ink',patch:{colorSpace:'display-p3'}});
 edit(paint,'create',{documentId:'raw',patch:{colorSpace:'linear'}});
 const project={id:'legacy-colors',revision:3,paint};
 const preview=()=>livePaint(imageDocumentInput(project,{revision:3,documentId:'doc',resolution:256}));
 const exported=async outputSpace=>livePaint(await imageExportInput(project,{revision:3,documentId:'doc',outputSpace}));
 t.after(stopLivePaint);
 const prior=await preview(),priorSrgb=await exported(),converted=await exported('display-p3');
 assert.notDeepEqual(priorSrgb,converted);
 unifyProjectImageColors(paint);
 assert.deepEqual(Object.values(paint.imageDocuments).map(({colorSpace,compositionColorSpace})=>[colorSpace,compositionColorSpace]),
   [['display-p3','srgb'],['display-p3',undefined],['linear',undefined]]);
 assert.deepEqual(await preview(),prior);
 assert.deepEqual(await exported('srgb'),priorSrgb);
 assert.deepEqual(await exported(),converted);
 edit(paint,'embedLayer',{layerId:'ink',newDocumentId:'source'});
 assert.equal(paint.imageDocuments.source.compositionColorSpace,'srgb');
 const restored=restoreArchivedPaint(paint);
 assert.deepEqual(restored.imageDocuments,paint.imageDocuments);
});

test('linked profile copies keep cropped source documents editable and protected',()=>{
 const paint=defaults();
 edit(paint,'create',{patch:{width:2048,height:512,name:'横幅'}});
 edit(paint,'addLayer',{layerId:'ink',kind:'pixel'});
 edit(paint,'cropCanvas',{patch:{width:1024,height:512,left:128,top:0}});
 const source=paint.imageDocuments.doc, layer=source.layers[0];
 edit(paint,'linkedColorCopy',{newDocumentId:'proof',newLayerId:'proof-ink',patch:{colorSpace:'display-p3'}});
 const proof=paint.imageDocuments.proof;
 assert.deepEqual([proof.width,proof.height,proof.colorSpace],[1024,512,'display-p3']);
 assert.deepEqual(proof.layers[0].embedded,{documentId:'doc',width:1024,height:512});
 assert.deepEqual([proof.layers[0].x,proof.layers[0].y,proof.layers[0].scale],[.5,.5,.25]);
 assert.equal(source.layers[0],layer);
 assert.deepEqual(source.frame,[1152,1792,1024,512]);
 assert.throws(()=>edit(paint,'remove'),/仍被内嵌实例引用/);
 edit(paint,'remove',{documentId:'proof'});
 edit(paint,'remove');
 assert.deepEqual(paint.imageDocuments,{});
});

test('nested embedded edits invalidate a bound material and referenced sources survive removal attempts',()=>{
 const paint=defaults();
 edit(paint,'create',{patch:{width:512,height:128}});
 edit(paint,'addLayer',{layerId:'below',kind:'pixel'});
 edit(paint,'addLayer',{layerId:'ink',kind:'pixel'});
 edit(paint,'addLayer',{layerId:'above',kind:'pixel'});
 edit(paint,'groupLayers',{layerId:'folder',layerIds:['ink']});
 const originals=Object.fromEntries(paint.imageDocuments.doc.layers.map(layer=>[layer.id,layer]));
 edit(paint,'embedLayer',{layerId:'folder',newDocumentId:'groupSource'});
 assert.deepEqual(paint.imageDocuments.doc.layers.map(layer=>layer.id),['below','folder','above']);
 assert.equal(paint.imageDocuments.doc.layers[0],originals.below);
 assert.equal(paint.imageDocuments.doc.layers[2],originals.above);
 assert.deepEqual(paint.imageDocuments.groupSource.layers.map(layer=>layer.id),['folder','ink']);
 assert.equal(paint.imageDocuments.groupSource.layers[1],originals.ink);
 edit(paint,'removeLayer',{layerId:'folder'});
 edit(paint,'remove',{documentId:'groupSource'});
 edit(paint,'addLayer',{layerId:'ink',kind:'pixel'});
 edit(paint,'embedLayer',{layerId:'ink',newDocumentId:'inner'});
 edit(paint,'embedLayer',{layerId:'ink',newDocumentId:'outer'});
 edit(paint,'bind',{channel:'color',newLayerId:'banner'});
 edit(paint,'create',{documentId:'unused'});
 const project={revision:1,source:{material:'demo',files:{}},paint};
 const original=materialFingerprint(project);
 edit(paint,'updateLayer',{documentId:'inner',layerId:'ink',patch:{opacity:.375}});
 assert.notEqual(materialFingerprint(project),original);
 const config=imageDocumentInput(project,{revision:1,documentId:'doc'});
 assert.deepEqual(Object.keys(config.embeddedDocuments),['inner','outer']);
 assert.deepEqual(Object.keys(materialImageSources(paint.imageDocuments,paint.layers)),['doc','inner','outer']);
 const material=paintInput(project);
 assert.deepEqual(Object.keys(material.paint.imageDocuments),['doc','inner','outer']);
 assert.equal(material.paint.imageDocuments.inner.layers[0].opacity,.375);
 assert.equal(material.materialFingerprint,materialFingerprint(project));
 assert.ok(paint.imageDocuments.unused);
 assert.equal(config.embeddedDocuments.inner.layers[0].opacity,.375);
 assert.throws(()=>edit(paint,'remove',{documentId:'inner'}),/仍被内嵌实例引用/);
 validateImageDocuments(paint,checks);
 const invalid=structuredClone(paint);
 invalid.imageDocuments.outer.layers[0].embedded.documentId='doc';
 assert.throws(()=>validateImageDocuments(invalid,checks),/循环引用/);
 delete paint.imageDocuments.inner;
 assert.throws(()=>validateImageDocuments(paint,checks),/找不到内嵌对象源稿/);
});

test('batch material plans preserve cached fingerprints and compile reused library graphs once per stack',()=>{
 const materialGraph=defaultMaterialGraph(),optional=['normal','height','emission','alpha','ao'];
 const pbr=materialGraph.nodes.find(node=>node.type==='pbr');
 for(const channel of optional)delete pbr.params[channel];
 materialGraph.links=materialGraph.links.filter(link=>!optional.includes(link.to.port));
 const paint={...defaults(),base:{color:'#262a30',metallic:0,roughness:.46},materialGraph};
 edit(paint,'create');
 edit(paint,'addLayer',{layerId:'ink',kind:'pixel'});
 edit(paint,'bind',{channel:'color',newLayerId:'bound'});
 paint.materials={z:{graph:defaultLibraryMaterial({color:'#124584'})},a:{graph:defaultLibraryMaterial({color:'#df7549'})}};
 paint.layers[0].materialId='z';
 paint.layers.push({id:'copy',materialId:'z',channels:{normal:true}},{id:'second',materialId:'a',channels:{alpha:true}});
 const doc={id:'paint-plans',revision:1,source:{material:'demo',files:{}},paint};
 const output=compileMaterialGraph(paint.materialGraph,paint.assets);
 const fills=Object.fromEntries(['a','z'].map(id=>[id,compileLibraryMaterial(paint.materials[id].graph,paint.assets)]));
 const bindings=paint.layers.filter(layer=>Object.keys(layer.documentMaps??{}).length)
   .map(({id,documentMaps})=>({id,documentMaps}));
 const oldFingerprint=createHash('sha256').update(JSON.stringify({output,fills,bindings,
   imageDocuments:materialImageSources(paint.imageDocuments,paint.layers)})).digest('hex');
 const input=paintInput(doc);
 assert.deepEqual(input.materialPlan,output);
 assert.deepEqual(input.fillMaterialPlans,fills);
 assert.deepEqual(input.activeChannels,['color','metallic','roughness','normal','alpha']);
 assert.equal(input.materialFingerprint,oldFingerprint);
 assert.equal(materialFingerprint(doc),oldFingerprint);
 const legacyHash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 assert.equal(materialFingerprint({...doc,paint:{...paint,layers:[]}}),legacyHash(output));
 assert.equal(materialFingerprint({...doc,paint:{...paint,layers:[],materialGraph:undefined}}),undefined);
 assert.equal(materialFingerprint({...doc,paint:{...paint,layers:[{id:'fill',materialId:'a'}]}}),
   legacyHash({output,fills:{a:fills.a}}));
 const lossless={...paint,base:{...paint.base,roughness:1e-7},
   imageDocuments:{...paint.imageDocuments,quoted:{name:'引号 " 和换行\n'}}};
 const annotated={...lossless,objectNames:{old:'新名'},renderCamera:{eye:[1,2,3]},
   renderVisibility:{old:false},renderBookmarks:[],textureSets:{Other:{layers:[]}},sourceMaterials:{Other:{metallic:1}}};
 assert.equal(paintBakeFingerprint({...doc,paint:annotated},'same-binding'),
   legacyHash([surfaceWorkerFingerprint(),'same-binding',lossless]));
});

test('dragging a pixel layer outside the canvas preserves off-canvas ink and extended bounds',async t=>{
 t.after(stopLivePaint);
 const paint=defaults();
 edit(paint,'create');
 edit(paint,'addLayer',{layerId:'ink',kind:'pixel'});
 edit(paint,'stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.25,.25,.75,.75],color:'#cc2244',opacity:1,erase:false}});
 const doc={id:'off-canvas-move',revision:1,paint};
 const render=()=>livePaint(imageDocumentInput(doc,{documentId:'doc',revision:doc.revision,resolution:64,documentView:true}));
 const bounds=()=>livePaint(imageLayoutProbeInput(doc,{documentId:'doc',revision:doc.revision,layerIds:['ink']})).then(b=>JSON.parse(b.toString('utf8')).bounds.ink);
 const before=await render();
 assert.equal(before.length,64*64*4);
 // Move halfway off the right edge of the canvas.
 edit(paint,'layoutLayers',{transforms:[{layerIds:['ink'],pivot:[.5,.5],offset:[.5,0],scale:1,angle:0}]});
 doc.revision++;
 const offBounds=await bounds();
 assert.ok(offBounds[2]>1.2,'extended right bound reaches beyond canvas edge: '+JSON.stringify(offBounds));
 // Move back to the original spot: zero pixels should be cropped.
 edit(paint,'layoutLayers',{transforms:[{layerIds:['ink'],pivot:[1,.5],offset:[-.5,0],scale:1,angle:0}]});
 doc.revision++;
 const restored=await render();
 assert.deepEqual(restored,before);
 // Move off canvas again, paint a new stroke on the visible portion, then drag back: both survive.
 edit(paint,'layoutLayers',{transforms:[{layerIds:['ink'],pivot:[.5,.5],offset:[.5,0],scale:1,angle:0}]});
 edit(paint,'stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.75,.4,.85,.6],color:'#22cc66',opacity:1,erase:false}});
 edit(paint,'layoutLayers',{transforms:[{layerIds:['ink'],pivot:[1,.5],offset:[-.5,0],scale:1,angle:0}]});
 doc.revision++;
 const afterMixed=await render();
 // Original right side (around x=44, y=32 in 64x64) that had gone off-canvas is still opaque red.
 const redPx=(32*64+44)*4;
 assert.ok(afterMixed[redPx]>180&&afterMixed[redPx+3]===255,'off-canvas original ink survived intervening stroke');
 // Intervening green stroke shifted left by -0.5 -> sits near x=19, y=32.
 const greenPx=(32*64+19)*4;
 assert.ok(afterMixed[greenPx+1]>180&&afterMixed[greenPx+3]===255,'intervening stroke moved back with layer');
});

test('RGBA channel preview preserves the cached non-premultiplied image and validates plane writes',async()=>{
 const {previewRGBAChannel}=await import('../public/uv-selection-geometry.mjs');
 const data=Uint8Array.from([17,38,97,0,218,82,33,161]),preview=new Uint8ClampedArray(8);
 const original=data.slice();
 const paint=defaults(),layerId='plane';
 edit(paint,'create');edit(paint,'addLayer',{layerId,kind:'pixel',patch:{writeChannel:'r'}});
 for(const [index,key] of ['r','g','b','a'].entries()){
   previewRGBAChannel(data,preview,key);
   const first=data[index],second=data[index+4];
   assert.deepEqual([...preview],[first,first,first,255,second,second,second,255]);
   assert.deepEqual(data,original);
   edit(paint,'updateLayer',{layerId,patch:{writeChannel:key}});
   validateImageDocuments(paint,checks);
   const plan=await imageExportInput({id:'drawing',revision:4,paint},{documentId:'doc',revision:4,imageChannel:key});
   assert.equal(plan.imageChannel,index);
   assert.equal(plan.exportDocument,true);
 }
 paint.imageDocuments.doc.layers[0].writeChannel='color';
 assert.throws(()=>validateImageDocuments(paint,checks),/单通道/);
 assert.throws(()=>previewRGBAChannel(data,preview,'color'),/通道/);
});

test('position lock allows drawing, protects transforms and mirrors around an off-centre pivot',()=>{
 const paint=defaults(),layerId='ink';
 edit(paint,'create');
 edit(paint,'addLayer',{layerId,kind:'pixel'});
 const layers=paint.imageDocuments.doc.layers;
 const update=patch=>edit(paint,'updateLayer',{layerId,patch});
 update({positionLocked:true,colorTag:'orange'});
 edit(paint,'stroke',{layerId,target:'pixels',stroke:{uv:true,rect:[.1,.2,.3,.4],opacity:1,color:'#000000'}});
 const flip=()=>edit(paint,'layoutLayers',{transforms:[
   {layerIds:[layerId],pivot:[.4,.5],offset:[0,0],scale:[-1,1],angle:0}
 ]});
 assert.throws(flip,{status:423});
 assert.throws(()=>update({x:.2}),{status:423});
 assert.throws(()=>imageLayoutTargets([{kind:'group',id:'g',positionLocked:true},{id:'s',parentId:'g',kind:'pixel'}],['s']),{status:423});
 update({positionLocked:false});
 flip();
 assert.deepEqual(layers[0].strokes.at(-1).transformUV.scale,[-1,1]);
 assert.equal(layers[0].colorTag,'orange');
 validateImageDocuments(paint,checks);
});

test('solo keeps clipped base, ancestor groups and the original child visibility',async()=>{
 const {soloVisibility}=await import('../public/image-layer-display.mjs');
 const layers=[{id:'other'},{id:'group'},{id:'base',parentId:'group'},
   {id:'clip',parentId:'group',clipped:true},{id:'sibling',parentId:'group'},
   {id:'hidden',parentId:'group',visible:false}].map(layer=>({visible:true,...layer}));
 assert.deepEqual([...soloVisibility(layers,'clip').values()],[false,true,true,true,false,false]);
 assert.deepEqual([...soloVisibility(layers,'group').values()],[false,true,true,true,true,false]);
});
