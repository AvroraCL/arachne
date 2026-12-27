import test from 'node:test';
import assert from 'node:assert/strict';
import {createLiveView,sampleMaterialFrame} from '../public/paint-live-view.mjs';
import {canvasCoordinates,canvasMatrix,orientImageCanvas} from '../public/image-canvas-coordinates.mjs';
import {imageLivePatchPlan,layoutDamage,placedImageBounds,savedLayerDamage,unionImageBounds} from '../public/image-layout.mjs';
import {imageOpacityPlan} from '../public/image-opacity-plan.mjs';
import {prepareImageSample} from '../public/image-layer-tree.mjs';
import {planImageCombine} from '../public/image-layer-combine.mjs';
import {moveSource} from '../public/image-move-preview.mjs';
import {encodeStrokeBlock} from '../stroke-compaction.mjs';
import {warpPreviewTriangles,createMoveFramePlan,imageLayoutGesture,imageLayoutGuide,imageLayoutNudge,liveTileRows,opacityPreviewSize,planImageFrameHandoff,planLiveFrameRequest,prepareImageOpacityPacket,shapeDragBounds,shapeDragPlacement,snapCanvasAngle} from '../public/uv-selection-geometry.mjs';
import {brushTileCacheChoice,decodeBrushTileReply,processThumbnailPreview as thumbnail} from '../public/uv-selection-geometry.mjs';

test('GPU mesh reprojects saved UVs with perspective, mesh and smooth geometry',()=>{
  const placement=[.4,.2,1,0,.5,.5];
  const quad={mode:'perspective',points:[[0,0],[1,0],[.8,1],[.2,1]]};
  const vertices=warpPreviewTriangles(placement,null,quad);
  assert.equal(vertices.length,30);
  const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,[a,b].join(' vs '));
  // The two triangles share the same diagonal. At the UV center, projection
  // shifts y towards the shorter edge; exchanging the two maps inverts w.
  const inverse=warpPreviewTriangles(placement,quad,null);
  for(let i=0;i<vertices.length;i+=5){
    near(vertices[i+4]*inverse[i+4],1);
    near(vertices[i],inverse[i+2]);near(vertices[i+1],inverse[i+3]);
  }
  const w=vertices[14];
  near((vertices[1]+w*vertices[11])/(1+w),.525);
  const points=[0,.5,1].flatMap(y=>[0,.5,1].map(x=>[x,y]));
  points[4]=[.6,.55];
  const mesh=warpPreviewTriangles(placement,null,{mode:'mesh',points});
  assert.equal(mesh.length,8*3*5);near(mesh[10],.54);near(mesh[11],.51);
  const curved=warpPreviewTriangles(placement,null,{mode:'smooth',points,u:[0,.5,1],v:[0,.5,1]});
  assert.equal(curved.length,32*32*6*5);
  assert.ok(curved.every(Number.isFinite));
  near(curved[(15*32+15)*30+10],.54);
});

test('transformed bounds include new stationary foreground and clip to a cropped document',()=>{
  const front={id:'glass',bounds:[100,110,130,130],blend:'normal'};
  const frame=createMoveFramePlan({parts:[{bounds:[16,16,40,40],front:[front]}],
    front:new Map([['glass',front]]),obstacles:[front.bounds],interleaved:false});
  const viewport=[10,10,110,110];
  try{
    frame.painted(0,[18,18,38,38]);
    assert.equal(frame.transformed([10,8,122,125],viewport),null);
    frame.ready('glass');
    const [hit]=frame.transformed([10,8,122,125],viewport);
    assert.deepEqual(hit.front,['glass']);assert.equal(hit.empty,false);
    assert.deepEqual(hit.visible,[10,10,120,120]);
    assert.deepEqual(hit.original,[8,8,20,20]);
    assert.equal(frame.transformed([5,6,88,88],viewport)[0].empty,true);
    assert.equal(frame.transformed([6,6,6,7],viewport),null);
  }finally{frame.close();}
});

test('mixed compact and plain move histories preserve ink bounds and off-canvas safeguards',()=>{
  const fill={rect:[.1,.2,.3,.4],uv:true,color:'#3366aa',opacity:1};
  const shift=x=>({transformUV:{rect:[0,0,1,1],pivot:[.5,.5],offset:[x,0],scale:[1,1],angle:0}});
  const plan=strokes=>moveSource({width:4096,height:4096,colorSpace:'srgb',layers:[
    {id:'ink',kind:'pixel',visible:true,opacity:1,blend:'normal',strokes}]},['ink'],{});
  const plain=plan([fill,shift(.125),shift(-.0625)]);
  const block=encodeStrokeBlock([fill,shift(.125)]);
  assert.deepEqual(plan([block,shift(-.0625)]).bounds,plain.bounds);
  assert.equal(plan([block,shift(-.5)]),undefined);
  assert.equal(plan([{...block,count:1}]),undefined);
  const brush={uv:true,color:'#3366aa',opacity:1,stamps:[[.2,.2,1]]};
  assert.deepEqual(plan([encodeStrokeBlock([brush])]).bounds,plan([brush]).bounds);
  assert.equal(plan([encodeStrokeBlock([brush,shift(-.5)])]),undefined);
});

test('local brush tiles retain their float planes without copying and reject malformed receipts',()=>{
  const side=2,count=side*side,buffer=new ArrayBuffer(4+count*(4+4+1+1)*4);
  const header=new DataView(buffer);
  header.setUint32(0,0b1101,true);
  const samples=new Float32Array(buffer,4);
  samples[0]=.125;samples[count*4]=.25;samples[count*8]=.5;samples[count*9]=.75;
  const {active,below,above,raw,soft}=decodeBrushTileReply(buffer,side);
  assert.deepEqual([active[0],below[0],above,raw[0],soft[0]],[.125,.25,null,.5,.75]);
  assert.ok([active,below,raw,soft].every(plane=>plane.buffer===buffer));
  assert.throws(()=>decodeBrushTileReply(buffer.slice(0,-4),side),/通道或尺寸无效/);
  assert.throws(()=>decodeBrushTileReply(buffer.slice(0,3),side),/响应不完整/);
  header.setUint32(0,0b1001,true);
  assert.throws(()=>decodeBrushTileReply(buffer,side),/通道或尺寸无效/);

  const tile={x:0,y:0},previous={x:128,y:0},loading={x:384,y:0};
  assert.equal(brushTileCacheChoice(1,0,tile,previous,loading,512),2);
  assert.equal(brushTileCacheChoice(0,0,tile,previous,loading,512),1);
  assert.equal(brushTileCacheChoice(256,0,tile,previous,loading,512),3);
  assert.equal(brushTileCacheChoice(384,256,tile,previous,loading,512),0);
  assert.equal(brushTileCacheChoice(64,64,tile,null,null,256),1);
  assert.equal(brushTileCacheChoice(128,0,tile,null,null,256),0);
});

test('layer output selects the render assets and keeps canvas clipping separate from raw cut pixels',()=>{
  const visible={visible:true,opacity:1,blend:'normal'};
  const folder={...visible,id:'folder',name:'外组',kind:'group',blend:'passThrough'};
  const base={...visible,id:'base',name:'原层',kind:'pixel',parentId:'folder',raster:'checkpoint',maskEnabled:true};
  const clipped={...visible,id:'clipped',name:'标志',kind:'image',parentId:'folder',asset:'image',clipped:true};
  const hidden={...visible,id:'hidden',name:'隐藏素材',kind:'image',visible:false,asset:'not-used'};
  const layers=[folder,base,clipped,hidden];
  const stamp=planImageCombine(layers,'stampVisible',[],{persist:true,newId:'stamp',bakeInputs:true});
  assert.deepEqual(stamp.render.map(layer=>layer.id),['folder','base','clipped']);
  assert.deepEqual(stamp.assets,['checkpoint','image']);
  const rasterize=planImageCombine(layers,'rasterize',['clipped'],{bakeInputs:true});
  assert.deepEqual(rasterize.render.map(layer=>[layer.id,layer.parentId,!!layer.clipped]),[['clipped',undefined,false]]);
  assert.deepEqual(rasterize.assets,['image']);
  const cut={kind:'clipboard',target:'base',targetSpecified:true,merged:false,cut:true};
  assert.throws(()=>prepareImageSample([{...folder,locked:true},base,clipped,hidden],cut),
    {status:423,message:'「外组」已锁定'});
  assert.throws(()=>prepareImageSample([folder,{...base,alphaLocked:true},clipped,hidden],cut),/解锁透明像素/);
  const raw=prepareImageSample(layers,cut);
  assert.equal(raw.editingGrid,true);
  assert.deepEqual(raw.assets,['checkpoint']);
  assert.deepEqual(raw.layers.map(layer=>[layer.id,layer.parentId,layer.maskEnabled]),[['base',undefined,false]]);
  const merged=prepareImageSample(layers,{...cut,targetSpecified:false,merged:true,cut:false});
  assert.deepEqual(merged.assets,stamp.assets);
  assert.equal(merged.editingGrid,false);
});

test('canvas sampling separates pixel bounds, hit-testing and the three clone sources',()=>{
  const visible={visible:true,opacity:1,blend:'normal'};
  const base={...visible,id:'base',kind:'image',asset:'underlay'};
  const group={...visible,id:'folder',kind:'group',blend:'passThrough'};
  const ink={...visible,id:'ink',kind:'pixel',parentId:'folder',raster:'checkpoint',maskEnabled:true,brushSources:['tip']};
  const top={...visible,id:'top',kind:'shape',parentId:'folder'};
  const hidden={...visible,id:'hidden',kind:'image',visible:false,asset:'hidden-photo'};
  const layers=[base,group,ink,top,hidden],ids=plan=>plan.layers.map(layer=>layer.id);
  const plan=options=>prepareImageSample(layers,options);
  const bounds=plan({kind:'layout',layerIds:['hidden','ink'],resolution:256,hasPoint:false});
  assert.deepEqual(ids(bounds),['ink','hidden']);
  assert.deepEqual(bounds.assets,['checkpoint','tip','hidden-photo']);
  assert.deepEqual(bounds.probe,{layerIds:['hidden','ink']});
  const hit=plan({kind:'layout',layerIds:[],point:[.8,0],hasPoint:true,resolution:1024});
  assert.deepEqual(ids(hit),['base','folder','ink','top']);
  assert.deepEqual(hit.assets,['underlay','checkpoint','tip']);
  assert.deepEqual(hit.probe,{point:[.8,0]});
  assert.throws(()=>plan({kind:'layout',layerIds:['ink','ink'],resolution:256,hasPoint:false}),/画布取样参数无效/);
  assert.throws(()=>plan({kind:'layout',layerIds:[],point:null,resolution:256,hasPoint:true}),/画布取样参数无效/);
  assert.throws(()=>plan({kind:'layout',layerIds:['ink'],resolution:512,hasPoint:false}),/画布取样分辨率无效/);
  const clone=mode=>plan({kind:'clone',target:'ink',mode});
  assert.deepEqual(ids(clone('visible')),ids(hit));
  assert.deepEqual(ids(clone('below')),['base','folder','ink']);
  const current=clone('current');
  assert.deepEqual(ids(current),['ink']);
  assert.equal(current.layers[0].parentId,undefined);
  assert.equal(current.layers[0].maskEnabled,false);
  assert.deepEqual(current.assets,['checkpoint','tip']);
});

test('opacity planes crop only when every layer has known ordinary bounds',()=>{
  const shape={kind:'shape',visible:true,opacity:.65,blend:'normal',x:.5,y:.5,scale:1,rotation:0,stretch:[1,1],
    shape:{kind:'rectangle',width:2048,height:2048,fill:'#354f6e'}};
  const base={...shape,id:'base'},mark={...shape,id:'mark',x:.4,scale:.25,rotation:24,stretch:[1,.6]};
  const label={...mark,id:'label',kind:'image',asset:'photo',x:.58,y:.35,rotation:-16,blend:'overlay'};
  const gradient={...mark,id:'gradient',kind:'gradient',gradient:{clip:[.2,.3,.7,.8]},gradientTransform:[.8,.15,-.1,.65,.05,.04]};
  const invert={id:'invert',kind:'adjustment',visible:true,opacity:.6,blend:'normal',adjustment:{type:'invert'}};
  const assets={photo:{width:960,height:240}};
  const image={width:4096,height:4096,colorSpace:'srgb',layers:[base,mark,gradient,label,invert]};
  const plan=imageOpacityPlan(image,'base',assets);
  assert.deepEqual(plan.planes,[
    {ids:['mark','gradient'],mode:'normal',bounds:unionImageBounds([placedImageBounds(mark,assets),placedImageBounds(gradient,assets)])},
    {ids:['label'],mode:'overlay',bounds:placedImageBounds(label,assets)},
    {ids:['invert'],mode:'invert',opacity:.6,bounds:null}
  ]);
  assert.equal(Object.hasOwn(imageOpacityPlan(image,'base').planes[0],'bounds'),false);
  const withStyle={...mark,styles:{shadow:{enabled:true}}};
  const withWarp={...label,warp:{mode:'distort'}};
  const uncropped=imageOpacityPlan({...image,layers:[base,withStyle,gradient,withWarp,invert]},'base',assets);
  assert.deepEqual(uncropped.planes.map(plane=>plane.bounds),[null,null,null]);
  assert.equal(imageOpacityPlan(image,'base',{}).planes[1].bounds,null);
});

test('layer thumbnails track visible inputs, reuse recent pixels and retry only recoverable responses',()=>{
  const layer={kind:'shape',shape:{fill:'#aaccee'},maskEnabled:true,maskBase:'mask-id',maskFeather:2};
  const plan=(patch={})=>thumbnail({plan:{projectId:'fixture',documentId:'banner',layerId:'logo',
    revision:1,colorSpace:'srgb',displaySpace:'srgb',geometry:{width:2048,height:512},
    layer,mask:false,...patch}});
  const original=plan(),mask=plan({mask:true});
  assert.deepEqual(plan({revision:2,layer:{...layer,name:'Renamed'}}),original);
  assert.notEqual(plan({geometry:{width:1024,height:512}}).key,original.key);
  assert.notEqual(plan({layer:{...layer,maskFeather:4}}).key,original.key);
  assert.deepEqual(plan({mask:true,layer:{...layer,shape:{fill:'#112233'}}}),mask);
  assert.notEqual(plan({mask:true,layer:{...layer,maskFeather:4}}).key,mask.key);
  const embedded={kind:'embedded',embedded:{documentId:'source'}};
  assert.notEqual(plan({layer:embedded}).key,plan({layer:embedded,revision:2}).key);

  const store=(slot,key)=>thumbnail({store:{slot,key}});
  const lookup=(slot,key)=>thumbnail({lookup:{slot,key}});
  store(original.slot,original.key);
  for(let i=1;i<128;i++)store('slot'+i,'key'+i);
  assert.equal(lookup(original.slot,original.key),true);
  assert.equal(store('overflow','added'),'key1');
  assert.equal(lookup('slot1','key1'),false);
  assert.equal(store(original.slot,'replaced'),original.key);
  assert.equal(lookup(original.slot,original.key),false);
  assert.equal(lookup(original.slot,'replaced'),true);

  const response=(status,revisionChanged)=>thumbnail({response:{status,revisionChanged}});
  assert.deepEqual([response(200,false),response(204,false),response(204,true),response(503,false),response(404,false)],
    ['read','drop','resubmit','retry','drop']);
  assert.equal(thumbnail({retry:{attempt:0,jitter:.5}}),150);
  assert.equal(thumbnail({retry:{attempt:8,jitter:.5}}),null);
});

test('native draft routing keeps stroke windows across revisions only on the same canvas',()=>{
  const frame={id:'fixture',revision:1,documentId:'design',size:4096,
    colorSpace:'srgb',imageGeometry:{width:2048,height:512,frame:[0,0,2048,512]}};
  const stroke={op:'image',action:'stroke',documentId:'design',layerId:'ink',target:'pixels'};
  const request={current:{...frame,revision:2},previous:frame,sameFrameKey:false,previousDraft:false,
    draft:stroke,edits:[{...stroke,stamps:true,text:false}],rgba:true,nativeCanvas:true,textureSet:false,savedWindow:false};
  const plan=planLiveFrameRequest(request);
  assert.equal(plan.size,256);
  assert.equal(plan.tryWindow,true);
  assert.equal(plan.windowKind,'stroke');
  assert.equal(plan.fullWithoutWindow,true);
  assert.equal(planLiveFrameRequest({...request,currentIntentTarget:plan.target}).continued,true);
  assert.equal(planLiveFrameRequest({...request,draft:{...stroke,target:'mask'},currentIntentTarget:plan.target}).continued,false);
  for(const changed of [{inspectMask:'ink'},{colorSpace:'display-p3'},{documentId:'other'},
    {imageGeometry:{...frame.imageGeometry,frame:[128,0,2048,512]}}]){
    assert.equal(planLiveFrameRequest({...request,current:{...request.current,...changed}}).tryWindow,false);
  }
  assert.equal(planLiveFrameRequest({...request,previousDraft:true}).tryWindow,false);
  assert.equal(planLiveFrameRequest({...request,savedWindow:true}).tryWindow,false);
});

test('saved tile rows are clipped to the document and retain each buffer stride',()=>{
  const frame=[64,16,60,33];
  assert.deepEqual([...liveTileRows([48,8,64],frame)],[2112,0,192,33,256,240]);
  assert.deepEqual([...liveTileRows([112,30,64],frame)],[0,3552,48,19,256,240]);
  assert.deepEqual([...liveTileRows([0,0,32],frame)],[0,0,0,0,0,0]);
  assert.deepEqual([...liveTileRows([48,8,96,13],frame)],[3136,0,240,5,384,240]);
  assert.deepEqual([...liveTileRows([72,8,5,48],frame)],[160,32,20,33,20,240]);
});

test('an editable cover title with a solid color overlay can use native move pixels',()=>{
  const title={id:'title',kind:'image',asset:'text',visible:true,opacity:1,blend:'normal',
    x:.8,y:.74,scale:.31640625,rotation:0,stretch:[1,1],styles:{overlay:{enabled:true,color:'#ffffff'}}};
  const image={width:4000,height:2250,colorSpace:'srgb',layers:[title]};
  const plan=()=>moveSource(image,['title'],{text:{width:1296,height:190}});
  assert.equal(plan().transferSpace,'srgb');
  title.blendSpace='srgb';
  assert.equal(plan().transferSpace,'linear','sRGB over uses the identity table on encoded PNG bytes');
  title.styles.shadow={enabled:true,blur:8};
  assert.equal(plan(),undefined);
});

test('8K drag planning requires an exact integral editing frame',()=>{
  const mark={id:'mark',kind:'image',asset:'logo',visible:true,opacity:1,blend:'normal',x:.5,y:.5,scale:.2,rotation:0,stretch:[1,1]};
  const plan=(width,height,frame)=>moveSource({width,height,frame,colorSpace:'srgb',layers:[mark]},['mark'],{logo:{width:640,height:480}});
  assert.deepEqual(plan(8192,4608).bounds,plan(4096,2304).bounds);
  assert.deepEqual(plan(7198,5120).bounds,plan(8192,4608).bounds);
  assert.equal(plan(7199,5120),undefined,'fractional crop');
  assert.equal(plan(8192,4608,[0,896.5,4096,2304]),undefined,'fractional offset');
  assert.equal(plan(6000,4500,[0,512,4096,3072]),undefined,'arbitrary canvas resize');
});

test('native drag planning preserves overlapping movers around a wide overlay',()=>{
  const mover={kind:'shape',visible:true,locked:false,blend:'normal',opacity:1,x:.45,y:.5,
    scale:.1,rotation:0,stretch:[1,1],shape:{width:200,height:160}};
  const title={...mover,id:'title'},logo={...mover,id:'logo',x:.48,maskEnabled:true,maskFeather:20};
  const band={...mover,id:'band',blend:'overlay',scale:.4,shape:{width:1600,height:400}};
  const invert={id:'invert',kind:'adjustment',adjustment:{type:'invert'},visible:true,blend:'normal',opacity:1};
  const image={width:4096,height:4096,colorSpace:'srgb',layers:[invert,title,band,logo]};
  const source=moveSource(image,['logo','title'],{});
  assert.equal(source.interleaved,true);
  const imported={...image,layers:[invert,...[title,band,logo].map(l=>({...l,blendSpace:'srgb'}))]};
  assert.equal(moveSource(imported,['logo','title'],{}).transferSpace,'linear');
  imported.layers[2]=band;
  assert.equal(moveSource(imported,['logo','title'],{}),undefined,'mixed operands require full per-layer recompositing');
  assert.deepEqual(source.parts.map(part=>part.id),['title','logo']);
  assert.deepEqual(source.stack,['title','band','logo']);
  assert.deepEqual(source.front.get('band').window,[1022,1841,1643,414]);
  assert.deepEqual(source.moveTiles,{interleaved:true,parts:source.parts.map(({id,window})=>({id,window}))});
  const [first,second]=source.parts.map(({window})=>window[2]**2*4);
  assert.deepEqual(source.moveTileOffsets,[[0,first,2*first],[2*first,2*first+second,2*(first+second)]]);

  const frame=createMoveFramePlan(source);
  try{
    const view=[1700,1840,400,300],offset=[-.5/4096,1.5/4096];
    frame.painted(0,[1650,1880,2000,2100]);
    frame.painted(1,[1700,1900,2030,2110]);
    assert.equal(frame.frame(offset,view),null);
    assert.equal(frame.waitingForFront(offset),true);
    assert.equal(frame.readyForRepeat(),false);
    frame.ready('band');
    const [under,above]=frame.frame(offset,view);
    assert.deepEqual(under,{part:0,front:['band'],destination:[1650,1882,2000,2102],
      visible:[1700,1882,2000,2102],original:[-50,40,350,220],damage:[-50,42,350,220],empty:false});
    assert.deepEqual(above.front,[]);
    assert.equal(above.empty,false);
    assert.equal(frame.waitingForFront(offset),false);
    assert.equal(frame.readyForRepeat(),true);
    assert.equal(frame.frame([2,0],view)[0].visible,null);
  }finally{frame.close();}

  const merged=moveSource({...image,layers:[invert,title,logo]},['logo','title'],{});
  assert.equal(merged.parts.length,1);
  assert.equal(merged.parts[0].separate,true);
  assert.deepEqual(merged.parts[0].members,['title','logo']);
  assert.equal(moveSource({...image,layers:[invert,title,band,{...logo,maskLinked:false}]},['logo','title'],{}),undefined);
});

test('opacity packet decoding retains texture order and rejects truncated or invalid ranges',()=>{
  const plan={fill:'#80a040',planes:[{mode:'normal'},{mode:'invert',opacity:.5},{mode:'overlay'},{mode:'screen'}]};
  const metadata=[{box:[10,50,20,80],length:3},{opacity:.5},null,{box:[200,212,3900-200,620],length:4}];
  const packet=(entries,contents)=>{
    const header=new TextEncoder().encode(JSON.stringify(entries)),bytes=new Uint8Array(4+header.length+contents.length);
    new DataView(bytes.buffer).setUint32(0,header.length,true);bytes.set(header,4);bytes.set(contents,4+header.length);
    return bytes;
  };
  const bytes=packet(metadata,[1,2,3,4,5,6,7]),start=bytes.length-7;
  const view=prepareImageOpacityPacket(plan,bytes);
  assert.deepEqual(view.uploads,[{unit:0,sampler:'t0',start,end:start+3},{unit:3,sampler:'t3',start:start+3,end:bytes.length}]);
  assert.deepEqual(view.fill,[128/255,160/255,64/255]);
  assert.ok(view.fragment.indexOf('plane(t0,xy')<view.fragment.indexOf('invertColor(result,vec4(1.0).r*0.50000000)'));
  assert.ok(view.fragment.includes('plane(t3,xy,ivec4(200,212,3700,620))'));
  assert.throws(()=>prepareImageOpacityPacket(plan,bytes.subarray(0,-1)),/图层数据无效/);
  assert.throws(()=>prepareImageOpacityPacket(plan,bytes.subarray(0,3)),/包头无效/);
  assert.throws(()=>prepareImageOpacityPacket(plan,packet([{box:[4091,50,20,80],length:3},...metadata.slice(1)],bytes.subarray(start))),/图层数据无效/);
  assert.deepEqual(opacityPreviewSize({width:503.25,height:3044},2),[1007,4096]);
});

test('live patches preserve mask and group padding on the native pixel grid',()=>{
  const layer={id:'mark',kind:'pixel',maskFeather:1.5,styles:{outline:{enabled:false,width:6}}};
  const image={width:512,height:768,frame:[64,32,512,768],layers:[layer]};
  const simple=imageLivePatchPlan(image);
  assert.equal(simple.patchable,true);
  assert.equal(simple.localEdits,true);
  assert.equal(simple.layers.get('mark').bleed,4.5);
  assert.equal(imageLivePatchPlan(image),simple);

  const group={id:'group',kind:'group',styles:{outline:{enabled:true,width:2},
    shadow:{enabled:true,x:-8,y:4,blur:3}},maskFeather:2};
  const child={...layer,parentId:group.id};
  const stack={...image,layers:[child,group]};
  const nested=imageLivePatchPlan(stack);
  assert.equal(nested.localEdits,false);
  assert.deepEqual(nested.layers.get('mark'),{layer:child,bleed:29.5});
  assert.equal(imageLivePatchPlan({...image,layers:[{...layer,maskWarpSteps:[{}]}]}).localEdits,false);
  for(const frame of [[64.5,32,512,768],[64,32,512,1024]]){
    const transformed=imageLivePatchPlan({...stack,frame});
    assert.equal(transformed.patchable,false);
    assert.equal(transformed.localEdits,false);
    assert.equal(transformed.layers.get('mark').bleed,0);
  }
});

test('saved layout renders a local window for one placed edit and for its undo',()=>{
  const shape={id:'logo',kind:'shape',visible:true,opacity:1,x:.4,y:.55,scale:.125,
    rotation:0,stretch:[1,1],shape:{width:128,height:128}};
  const ink={id:'ink',kind:'pixel',strokes:[{uv:true,stamps:[[.7,.8,1]]}]};
  const before={layers:[shape,ink]};
  const after={layers:[{...shape,x:.5,stretch:[1,1]},structuredClone(ink)]};
  const expected=layoutDamage(before.layers,{}, {action:'updateLayer',layerId:'logo',patch:{x:.5}});
  assert.ok(expected);
  assert.deepEqual(savedLayerDamage(before,after,{}),expected);
  assert.deepEqual(savedLayerDamage(after,before,{}),expected);
  assert.equal(savedLayerDamage(before,{layers:[after.layers[0],{...ink,strokes:[]}]},{}),null);
  assert.equal(savedLayerDamage(before,{layers:[...after.layers].reverse()},{}),null);
  assert.equal(layoutDamage(before.layers,{}, {action:'updateLayer',layerId:'logo',patch:{styles:{}}}),null);
});

test('drawing gestures keep square bounds, pixel rounding and clipped or free angle snaps',()=>{
  const bounds=shapeDragBounds([.75,.5],[1.1,.65],true,true);
  assert.deepEqual(bounds,[[.5,1],[.25,.75]]);
  assert.deepEqual(shapeDragPlacement(bounds),[2048,2048,.75,.5,.5]);
  assert.deepEqual(shapeDragPlacement([[0,.5/4096],[0,3.5/4096]]),[1,4,.25/4096,1.75/4096,4/4096]);
  const clipped=snapCanvasAngle([1.2,.6],[.8,.2],true),free=snapCanvasAngle([1.2,.6],[.8,.2]);
  assert.ok(Math.abs(clipped[0]-1)<1e-12&&Math.abs(clipped[1]-.4)<1e-12);
  assert.ok(Math.abs(free[0]-1.2)<1e-12&&Math.abs(free[1]-.6)<1e-12);
});

test('move gestures preserve the Shift axis lock and snap authored guides and nearby bounds',()=>{
  const base={pivot:[0,0],offset:[0,0],scale:1,angle:0,layerIds:['logo']};
  const start=[0,0],pointer=[.125,.125],snap={
    bounds:[.125,.25,.1875,.3125],tolerance:[.01,.01],
    guides:{x:[.25390625]},nearby:[[.875,.37109375,.9375,.625]]
  };
  assert.deepEqual(imageLayoutGesture(base,'move',start,pointer,false,snap),{
    transform:{...base,offset:[.12890625,.12109375]},snapped:[.25390625,.37109375]
  });
  assert.deepEqual(imageLayoutGesture(base,'move',start,pointer,true,snap),{
    transform:{...base,offset:[0,.12109375]},snapped:[null,.37109375]
  });
  assert.deepEqual(imageLayoutGesture(base,'move',start,pointer,false).transform.offset,pointer);
  const precise=[.12517,-.07113];
  assert.deepEqual(imageLayoutGesture(base,'move',start,precise,false).transform.offset,precise);
  assert.deepEqual(imageLayoutGesture(base,'movePixels',start,precise,false).transform.offset,[513/4096,-291/4096]);
  for(const axes of [[8192,8192],[7155,4978],[2048,2048]]){
    const step=[1/axes[0],-1/axes[1]];
    assert.deepEqual(imageLayoutGesture(base,'movePixels',start,step,false,null,axes).transform.offset,step);
    assert.deepEqual(imageLayoutGesture(base,'movePixels',start,[1.4/axes[0],-1.36/axes[1]],false,null,axes).transform.offset,step);
    assert.deepEqual(imageLayoutGesture({...base,offset:step},'movePixels',start,step.map(n=>-n),false,null,axes).transform.offset,[0,0]);
  }
  const guided=imageLayoutGesture(base,'movePixels',start,precise,false,{...snap,guides:{x:[.251]}});
  assert.equal(guided.snapped[0],.251);
  assert.equal(guided.transform.offset[0],.251-.125);
  assert.equal(imageLayoutGesture(base,'rotate',[1,0],[.95,.3],true).transform.angle,15);
  assert.equal(imageLayoutGesture(base,'scale',[.125,0],[2,0],false).transform.scale,8);
  assert.deepEqual(imageLayoutNudge(0,1,false),[1/4096,0]);
  assert.deepEqual(imageLayoutNudge(1,-1,true),[0,-10/4096]);
  assert.deepEqual(imageLayoutNudge(0,1,false,[1024,2048]),[1/1024,0]);
  assert.deepEqual(imageLayoutNudge(1,-1,true,[1024,2048]),[0,-10/2048]);
  assert.deepEqual(imageLayoutNudge(0,-1,false,[8192,8192]),[-1/8192,0]);
  assert.equal(imageLayoutGuide(401.5/4096),402/4096);
});

test('drawing coordinates preserve the picked point on a rotated, mirrored rectangular canvas',()=>{
  const canvas={getBoundingClientRect:()=>({left:140,top:80,width:200,height:480})};
  const near=(actual,expected)=>actual.forEach((value,i)=>assert.ok(Math.abs(value-expected[i])<1e-9));
  near(canvasCoordinates(canvas).fromClient(240,320),[.5,.5]);
  orientImageCanvas(canvas,480,90,true,200,[.3,.65]);
  const view=canvasCoordinates(canvas),project=view.toLocal({left:30,top:45});
  near(view.fromClient(280,224),[.5,.45]);
  near(view.offset([.5,.45]),[40,-96]);
  near(project([.5,.45]),[250,179]);
  near(canvasMatrix(project,100),[0,-4.8,-2,0,340,419]);
  near([view.direction(20)],[-110]);
  const ranges=view.visiblePixels({left:280,top:225,right:400,bottom:300});
  near(ranges[0],[(.3+20/480)*4096,(.3+95/480)*4096]);
  near(ranges[1],[0,.45*4096]);
  const outside=view.visiblePixels({left:660,top:225,right:700,bottom:300});
  assert.ok(outside[1][1]<outside[1][0]);
});

test('material picker interpolates color in linear light and samples scalar and normal channels directly',()=>{
  const dark=[0,0,0,0,51,0,32,64,192,51,0,0,0,204,64];
  const light=[255,255,255,255,204,0,224,192,64,204,255,255,255,51,192];
  const frame={request:{size:2},pixels:Uint8Array.from([...dark,...light,...dark,...light])};
  const values=sampleMaterialFrame(frame,.5,.5);
  assert.deepEqual(values,{color:'#bcbcbc',metallic:.5,roughness:.5,normal:'#808080',height:.5,emission:'#bcbcbc',alpha:.5,ao:128/255});
  assert.equal(sampleMaterialFrame(frame,.25,.75).color,'#000000');
  assert.equal(sampleMaterialFrame(frame,1,.5).color,'#ffffff');
  const legacy={request:{size:1},pixels:Uint8Array.from(dark.slice(0,6))};
  assert.deepEqual(sampleMaterialFrame(legacy,.5,.5),{
    color:'#000000',metallic:0,roughness:.2,normal:'#8080ff',height:.5,emission:'#000000',alpha:1,ao:1,
  });
  assert.equal(sampleMaterialFrame({...frame,request:{size:2,inspectMask:'mask'}},.5,.5),null);
  assert.equal(sampleMaterialFrame({...frame,request:{size:2,operation:{op:'stroke'}}},.5,.5),null);
  assert.equal(sampleMaterialFrame(frame,NaN,.5),null);
});

function fixture(t,detail=false,{page,canvasSpace='srgb',onDraw,...options}={}) {
  if(options.rgba){
    const previous=globalThis.ImageData;
    globalThis.ImageData=class {
      constructor(data,width,height,{colorSpace='srgb'}={}){
        Object.assign(this,{data,width,height,colorSpace});
      }
    };
    t.after(()=>{if(previous)globalThis.ImageData=previous;else delete globalThis.ImageData;});
  }
  const requests = [];
  t.mock.method(globalThis, 'fetch', (_url, {body,signal}) => new Promise((resolve,reject) => {
    requests.push({data: JSON.parse(body), resolve,reject,signal});
  }));
  let state = {id:'fixture',revision:1,key:'fixture:1',channel:'color',preview3D:true,detail};
  const drawn = [],statuses=[];let drawFailure=false;
  const canvas = draw => ({ownerDocument:page,getContext:()=>({
    getContextAttributes:()=>({colorSpace:canvasSpace}),
    createImageData:(width,height,{colorSpace='srgb'}={})=>({data:new Uint8ClampedArray(width*height*4),width,height,colorSpace}),
    putImageData:image=>{if(drawFailure)throw new TypeError('画布不可用');draw(image);},
    clearRect(){}
  })});
  const view = createLiveView({
    viewport:{showLivePaint(){},setUnlit(){}},
    canvas:canvas(image=>{drawn.push(image.data[0]);onDraw?.(image);}),guide:canvas(()=>{}),
    context:()=>state,onStatus:(text,error,detail)=>statuses.push({text,error,...detail}),...options
  });
  return {
    view, requests, drawn, statuses,
    revise(revision){state={...state,revision,key:'fixture:'+revision};},
    configure(update){state={...state,...update};view.preferencesChanged();},setDrawFailure(value){drawFailure=value;},
    async fail(index,status=500){
      requests[index].resolve(Response.json({error:'暂时不可用'},{status}));
      await new Promise(resolve=>setImmediate(resolve));
    },
    async networkFail(index){requests[index].reject(new TypeError('网络暂时不可用'));await new Promise(resolve=>setImmediate(resolve));},
    async busyWithoutJson(index){requests[index].resolve(new Response('temporary failure',{status:503}));await new Promise(resolve=>setImmediate(resolve));},
    async finish(index,color,size=256){
      requests[index].resolve(new Response(new Uint8Array(size*size*(options.rgba?4:6)).fill(color)));
      await new Promise(resolve=>setImmediate(resolve));
    }
  };
}
async function waitRequests(requests,count,timeout=1500){const end=Date.now()+timeout;while(Date.now()<end&&requests.length<count)await new Promise(resolve=>setTimeout(resolve,5));assert.equal(requests.length,count);}

test('a mismatched preview receipt never reads the body or replaces the displayed revision',async t=>{
  const {view,requests,drawn,statuses,finish,revise}=fixture(t);
  t.after(()=>view.dispose());
  view.refresh();await finish(0,19);
  revise(2);view.refresh();
  let read=false;
  requests[1].resolve({ok:true,headers:new Headers({'X-Paint-Resolution':'256','X-Paint-Revision':'1'}),
    arrayBuffer:async()=>{read=true;return new ArrayBuffer(0);}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(read,false);
  assert.deepEqual(drawn,[19]);
  assert.equal(view.getFrame().request.revision,1);
  assert.equal(statuses.at(-1).message,'实时贴图修订或尺寸不一致');
  view.retryDetail();await finish(2,48);
  assert.deepEqual(drawn,[19,48]);
  assert.equal(view.getFrame().request.revision,2);
});

test('polling preserves the latest draft and cancel restores the committed frame immediately', async t => {
  const {view,requests,drawn,finish}=fixture(t);
  view.refresh();
  view.refresh();
  assert.equal(requests.length,1);
  await finish(0,1);

  view.update({op:'stroke',id:'layer',step:1});
  view.update({op:'stroke',id:'layer',step:2});
  view.refresh();
  await finish(1,5);
  assert.equal(requests[2].data.operation.step,2);
  assert.equal(drawn.at(-1),5);

  view.update(null);
  assert.equal(drawn.at(-1),1);
  await finish(2,9);
  assert.equal(drawn.at(-1),1);
  assert.equal(requests.length,3);
});

test('a native property draft becomes the saved frame only for the matching next revision',async t=>{
  const {view,requests,drawn,configure,finish,revise}=fixture(t,false,{rgba:true});
  const layer={id:'logo',kind:'shape',opacity:1};
  const geometry={width:512,height:512,frame:[1792,1792,512,512]};
  configure({nativeCanvas:true,documentId:'art',imageGeometry:geometry,imageDocument:{layers:[layer]}});
  view.refresh();
  assert.equal(requests[0].data.resolution,4096);
  await finish(0,21,512);
  const edit={op:'image',action:'updateLayer',documentId:'art',layerId:'logo',patch:{opacity:.5}};
  view.update(edit);
  await finish(1,11,512);
  assert.equal(view.getFrame().request.operation,edit);
  revise(2);
  configure({imageDocument:{layers:[{...layer,opacity:.5}]}});
  view.refresh();
  assert.equal(requests.length,2);
  assert.equal(view.getFrame().request.revision,2);
  assert.equal(view.getFrame().request.operation,null);
  assert.equal(drawn.at(-1),11);
  view.update({...edit,patch:{opacity:1}});
  await finish(2,21,512);
  revise(4);
  configure({imageDocument:{layers:[layer]}});
  view.refresh();
  assert.equal(requests.length,4);
  assert.equal(requests[3].data.revision,4);
  await finish(3,23,512);
  assert.equal(drawn.at(-1),23);
  view.clear();
});

test('a move receipt uses one local window but requests a complete frame after consecutive releases',async t=>{
  const {view,requests,drawn,configure,finish,revise}=fixture(t,false,{rgba:true});
  t.after(()=>view.dispose());
  configure({nativeCanvas:true,documentId:'art',imageGeometry:{width:512,height:512,frame:[0,0,512,512]}});
  view.refresh();
  await finish(0,10,512);
  const window=[0,0,256],saved={frame:view.getFrame(),local:false,window};
  revise(2);
  assert.equal(view.finishMove(saved,3),false);
  assert.equal(view.finishMove(saved,2),true);
  assert.deepEqual(requests[1].data.window,window);
  assert.equal(requests[1].data.resolution,256);
  requests[1].resolve(new Response(new Uint8Array(256**2*4).fill(17),{headers:{'X-Paint-Window':window.join(',')}}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(drawn.at(-1),17);
  const fresh={...saved,frame:view.getFrame()};
  revise(4);
  assert.equal(view.finishMove(fresh,4,2),true);
  assert.equal(requests[2].data.resolution,4096);
  assert.equal(requests[2].data.window,undefined);
  await finish(2,19,512);
  assert.equal(drawn.at(-1),19);
});

test('preview receipts keep repeat preparation scoped to the same selected layers and protect mask edits',()=>{
  const previous={id:'fixture',documentId:'art',revision:1,size:4096};
  const current={...previous,revision:3};
  const move={action:'move',current,previous,receiptRevision:3,steps:2,selection:['logo','title']};
  assert.deepEqual(planImageFrameHandoff({...move,nextSelection:['title','logo']}),{window:false,prepare:true});
  assert.deepEqual(planImageFrameHandoff({...move,pixelMove:true,selection:['ink'],nextSelection:['ink']}),{window:false,prepare:true});
  assert.deepEqual(planImageFrameHandoff({...move,pixelMove:true,selection:['ink'],nextSelection:['other']}),{window:false,prepare:false});
  assert.deepEqual(planImageFrameHandoff({...move,nextSelection:['logo','other']}),{window:false,prepare:false});
  assert.equal(planImageFrameHandoff({...move,current:{...current,inspectMask:'logo'}}),null);
  const stroke={action:'stroke',current:{...current,revision:2},ink:previous,base:previous,window:{
    layerId:'logo',patchLayer:'logo',hasStamps:true,clone:false,mask:true,maskEnabled:true}};
  assert.deepEqual(planImageFrameHandoff(stroke),{checkInk:true,checkPatch:false,window:true});
  assert.equal(planImageFrameHandoff({...stroke,window:{...stroke.window,maskEnabled:false}}).window,false);
  assert.equal(planImageFrameHandoff({...stroke,window:{...stroke.window,clone:true}}).window,false);
});

test('camera edits retain the committed texture across revisions and never promote a draft',async t=>{
  const {view,requests,revise,configure,finish}=fixture(t,false,{renderCanvas:false});
  view.refresh();await finish(0,23);
  const pixels=view.getFrame().pixels;
  view.update({op:'shader',graph:{}});await finish(1,95);
  assert.equal(view.getFrame().pixels[0],95);
  for(const revision of [2,3]){
    revise(revision);configure({reuseKey:'fixture:'+(revision-1)});view.refresh();
    assert.equal(view.getFrame().pixels,pixels);
    assert.equal(view.getFrame().request.revision,revision);
    assert.equal(requests.length,2);
  }
  revise(4);configure({reuseKey:undefined});view.refresh();await finish(2,43);
  assert.equal(view.getFrame().pixels[0],43);
  revise(5);configure({key:'fixture:5:mask',reuseKey:'fixture:4:mask',inspectMask:'mask'});view.refresh();
  assert.equal(requests[3].data.inspectMask,'mask');await finish(3,50);
  assert.equal(view.getFrame().pixels[0],50);
});

test('restoring a cached committed frame republishes it to independent viewports',async t=>{
  const frames=[],{view,requests,finish}=fixture(t,false,{renderCanvas:false,onFrame:frame=>frames.push(frame)});
  view.refresh();await finish(0,1);view.update({op:'shader',graph:{}});await finish(1,9);assert.ok(frames.at(-1).request.operation);
  view.update(null);assert.equal(frames.at(-1).request.operation,null);assert.equal(frames.at(-1).pixels[0],1);assert.equal(requests.length,2);view.clear();
});

test('a suspended preview cancels pending work, retains its last frame and resumes the current revision',async t=>{
  const {view,requests,drawn,finish,revise}=fixture(t);
  view.refresh();await finish(0,7);
  const previous=view.getFrame();
  revise(2);view.refresh();view.setVisible(false);
  assert.equal(requests[1].signal.aborted,true);
  revise(3);view.refresh();view.update(null);view.retryDetail();
  await finish(1,9);
  assert.equal(requests.length,2);assert.equal(view.getFrame(),previous);assert.deepEqual(drawn,[7]);
  view.setVisible(true);view.refresh();
  assert.equal(requests[2].data.revision,3);
  await finish(2,12);assert.deepEqual(drawn,[7,12]);view.clear();
});

test('hidden tabs abort 4K preview, keep the last pixels and resume only visible editors',async t=>{
  const page=Object.assign(new EventTarget(),{hidden:false});
  const setHidden=hidden=>{page.hidden=hidden;page.dispatchEvent(new Event('visibilitychange'));};
  const {view,requests,drawn,finish,revise}=fixture(t,false,{page});
  view.refresh();
  await finish(0,7);
  const previous=view.getFrame();
  view.retryDetail();
  assert.equal(requests[1].data.resolution,4096);
  setHidden(true);
  assert.equal(requests[1].signal.aborted,true);
  revise(2);
  view.refresh();
  await finish(1,9);
  assert.equal(requests.length,2);
  assert.equal(view.getFrame(),previous);
  view.setVisible(false);
  setHidden(false);
  assert.equal(requests.length,2);
  view.setVisible(true);
  view.refresh();
  assert.equal(requests[2].data.revision,2);
  await finish(2,12);
  setHidden(true);
  revise(3);
  setHidden(false);
  assert.equal(requests[3].data.revision,3);
  await finish(3,14);
  assert.deepEqual(drawn,[7,12,14]);
  view.dispose();
  revise(4);
  setHidden(true);
  setHidden(false);
  assert.equal(requests.length,4);
});

test('restoring the same revision does not republish its cached frame or read an aborted detail response',async t=>{
  const frames=[],{view,requests,finish}=fixture(t,false,{onFrame:frame=>frames.push(frame)});
  view.refresh();await finish(0,7);
  const previous=view.getFrame();
  view.retryDetail();assert.equal(requests[1].data.resolution,4096);
  view.setVisible(false);view.setVisible(true);view.refresh();
  let read=false;
  requests[1].resolve({ok:true,headers:new Headers(),arrayBuffer:async()=>{read=true;return new ArrayBuffer(0);}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(read,false);assert.equal(requests.length,2);assert.equal(view.getFrame(),previous);
  assert.deepEqual(frames,[previous]);view.clear();
});

test('a failed cached-frame publication keeps the previous frame and can be retried',async t=>{
  let fail=false;const frames=[],{view,requests,statuses,finish}=fixture(t,false,{renderCanvas:false,onFrame:frame=>{if(fail)throw Error('视口不可用');frames.push(frame);}});
  view.refresh();await finish(0,1);view.update({op:'shader',graph:{}});await finish(1,9);fail=true;view.update(null);assert.ok(view.getFrame().request.operation);assert.equal(statuses.at(-1).phase,'error');
  fail=false;view.retryDetail();assert.equal(view.getFrame().request.operation,null);assert.equal(frames.at(-1).pixels[0],1);assert.equal(requests.length,2);view.clear();
});

test('a context change during cached-frame publication cannot replace a newer view',async t=>{
  let state,change=false;state=fixture(t,false,{onFrame:frame=>{if(change&&!frame.request.operation){change=false;state.revise(2);}}});
  const {view,requests,drawn,finish}=state;view.refresh();await finish(0,1);view.update({op:'shader',graph:{}});await finish(1,9);change=true;view.update(null);assert.equal(drawn.at(-1),9);view.refresh();assert.equal(requests[2].data.revision,2);await finish(2,5);assert.equal(drawn.at(-1),5);view.clear();
});

test('a revision or source switch rejects stale responses even when the same key returns', async t => {
  const {view,requests,drawn,revise,finish}=fixture(t);
  view.refresh();
  revise(2);
  view.refresh();
  await finish(0,1);
  assert.deepEqual(drawn,[]);
  assert.equal(requests[1].data.revision,2);

  view.clear();
  view.refresh();
  await finish(1,5);
  assert.deepEqual(drawn,[]);
  await finish(2,9);
  assert.deepEqual(drawn,[9]);
});

test('a failed draft retains the last frame and a manual retry keeps its intent', async t => {
  const {view,requests,drawn,finish,fail}=fixture(t);
  view.refresh();
  await finish(0,1);
  view.update({op:'transformUV',id:'layer'});
  await fail(1);
  assert.equal(drawn.at(-1),1);
  view.retryDetail();
  assert.equal(requests[2].data.operation.op,'transformUV');
  await finish(2,7);
  assert.equal(drawn.at(-1),7);
});

test('busy fast preview automatically retries the latest revision without discarding its previous frame',async t=>{
  const {view,requests,drawn,statuses,revise,finish,fail}=fixture(t,false,{retryDelays:[8,16]});
  view.refresh();await finish(0,1);revise(2);view.refresh();await fail(1,503);
  assert.equal(drawn.at(-1),1);assert.equal(statuses.at(-1).phase,'retrying');assert.equal(statuses.at(-1).revision,1);assert.equal(statuses.at(-1).size,256);
  for(let i=0;i<4;i++)view.refresh();await waitRequests(requests,3);assert.equal(requests[2].data.revision,2);await finish(2,7);assert.equal(drawn.at(-1),7);assert.equal(statuses.at(-1).revision,2);view.clear();
});

test('a temporary connection failure automatically retries without replacing the last frame',async t=>{
  const {view,requests,drawn,statuses,revise,finish,networkFail}=fixture(t,false,{retryDelays:[8]});
  view.refresh();await finish(0,1);revise(2);view.refresh();await networkFail(1);assert.equal(statuses.at(-1).phase,'retrying');assert.equal(drawn.at(-1),1);
  await waitRequests(requests,3);await finish(2,5);assert.equal(drawn.at(-1),5);assert.equal(statuses.at(-1).revision,2);view.clear();
});

test('busy responses without JSON retry, but errors in preview rendering do not',async t=>{
  const {view,requests,statuses,finish,busyWithoutJson}=fixture(t,false,{retryDelays:[8],onFrame:()=>{throw new TypeError('渲染器错误');}});
  view.refresh();await busyWithoutJson(0);assert.equal(statuses.at(-1).phase,'retrying');await waitRequests(requests,2);await finish(1,3);
  assert.equal(statuses.at(-1).phase,'error');assert.equal(statuses.at(-1).size,0);assert.match(statuses.at(-1).message,/渲染器错误/);await new Promise(resolve=>setTimeout(resolve,35));assert.equal(requests.length,2);view.clear();
});

test('a failed canvas update keeps the previous frame metadata until an explicit successful retry',async t=>{
  const {view,requests,statuses,drawn,revise,finish,setDrawFailure}=fixture(t,false,{retryDelays:[5]});
  view.refresh();await finish(0,1);revise(2);view.refresh();setDrawFailure(true);await finish(1,7);
  assert.equal(drawn.at(-1),1);assert.equal(statuses.at(-1).phase,'error');assert.equal(statuses.at(-1).revision,1);assert.equal(statuses.at(-1).size,256);
  await new Promise(resolve=>setTimeout(resolve,35));assert.equal(requests.length,2);setDrawFailure(false);view.retryDetail();await finish(2,7);assert.equal(statuses.at(-1).revision,2);assert.equal(drawn.at(-1),7);view.clear();
});

test('a context change during frame publication does not draw the superseded revision',async t=>{
  let fixtureState,change=true;fixtureState=fixture(t,false,{onFrame:()=>{if(change){change=false;fixtureState.revise(2);}}});
  const {view,requests,drawn,finish}=fixtureState;view.refresh();await finish(0,1);assert.deepEqual(drawn,[]);view.refresh();assert.equal(requests[1].data.revision,2);await finish(1,6);assert.deepEqual(drawn,[6]);view.clear();
});

test('changing revision, cancelling a draft, or clearing cancels scheduled busy retries',async t=>{
  const {view,requests,drawn,revise,finish,fail}=fixture(t,false,{retryDelays:[120,180]});
  view.refresh();await finish(0,1);revise(2);view.refresh();await fail(1,503);revise(3);view.refresh();assert.equal(requests[2].data.revision,3);await finish(2,3);
  await new Promise(resolve=>setTimeout(resolve,210));assert.equal(requests.length,3);assert.equal(drawn.at(-1),3);
  view.update({op:'stroke',id:'layer'});await fail(3,503);view.update(null);await new Promise(resolve=>setTimeout(resolve,210));assert.equal(requests.length,4);assert.equal(drawn.at(-1),3);
  revise(4);view.refresh();await fail(4,503);view.clear();await new Promise(resolve=>setTimeout(resolve,210));assert.equal(requests.length,5);
});

test('busy detail automatically retries while keeping the real 256 frame and respects disabling 4K',async t=>{
  const {view,requests,drawn,statuses,configure,finish,fail}=fixture(t,true,{retryDelays:[100,160]});configure({detailDelay:10});
  view.refresh();await finish(0,1);await waitRequests(requests,2);await fail(1,503);assert.equal(statuses.at(-1).phase,'retrying');assert.equal(statuses.at(-1).size,256);
  configure({detail:false});await new Promise(resolve=>setTimeout(resolve,180));assert.equal(requests.length,2);assert.equal(drawn.at(-1),1);
  configure({detail:true,detailDelay:10});await waitRequests(requests,3);await fail(2,503);await waitRequests(requests,4);assert.equal(requests[3].data.resolution,4096);await finish(3,8,4096);assert.equal(statuses.at(-1).phase,'ready');assert.equal(statuses.at(-1).size,4096);view.clear();
});

test('an explicitly requested 4K retry survives busy responses even when automatic 4K is off',async t=>{
  const {view,requests,statuses,finish,fail}=fixture(t,false,{retryDelays:[8,16]});
  view.refresh();await finish(0,1);view.retryDetail();assert.equal(requests[1].data.resolution,4096);await fail(1,503);await waitRequests(requests,3);assert.equal(requests[2].data.resolution,4096);await finish(2,8,4096);assert.equal(statuses.at(-1).phase,'ready');view.clear();
});

test('manual retry during backoff starts immediately and cancels the old timer',async t=>{
  const {view,requests,finish,fail}=fixture(t,false,{retryDelays:[120,160]});
  view.refresh();await fail(0,503);view.retryDetail();assert.equal(requests.length,2);assert.equal(requests[1].data.resolution,256);await finish(1,4);await new Promise(resolve=>setTimeout(resolve,210));assert.equal(requests.length,2);view.clear();
});

test('persistent busy errors stop after bounded retries and expose a manual fast-preview retry',async t=>{
  const {view,requests,statuses,finish,fail}=fixture(t,false,{retryDelays:[5,8]});
  view.refresh();await fail(0,503);await waitRequests(requests,2);await fail(1,503);await waitRequests(requests,3);await fail(2,503);
  assert.equal(statuses.at(-1).error,true);assert.equal(statuses.at(-1).phase,'error');assert.equal(statuses.at(-1).failedSize,256);
  for(let i=0;i<8;i++){view.refresh();await new Promise(resolve=>setTimeout(resolve,8));}assert.equal(requests.length,3);
  view.retryDetail();assert.equal(requests[3].data.resolution,256);await finish(3,5);assert.equal(statuses.at(-1).phase,'fast');view.clear();
});

test('persistent 4K busy errors retain the fast frame and allow an explicit detail retry',async t=>{
  const {view,requests,statuses,drawn,configure,finish,fail}=fixture(t,true,{retryDelays:[5]});configure({detailDelay:10});
  view.refresh();await finish(0,1);await waitRequests(requests,2);await fail(1,503);await waitRequests(requests,3);await fail(2,503);
  assert.equal(statuses.at(-1).phase,'error');assert.equal(statuses.at(-1).failedSize,4096);assert.equal(statuses.at(-1).size,256);assert.equal(drawn.at(-1),1);
  for(let i=0;i<5;i++){view.refresh();await new Promise(resolve=>setTimeout(resolve,8));}assert.equal(requests.length,3);
  view.retryDetail();assert.equal(requests[3].data.resolution,4096);await finish(3,9,4096);assert.equal(statuses.at(-1).phase,'ready');view.clear();
});

test('cancelling a failed draft restores the cached frame and clears its obsolete error',async t=>{
  const {view,requests,statuses,drawn,finish,fail}=fixture(t);
  view.refresh();await finish(0,1);view.update({op:'stroke',id:'layer'});await fail(1);
  assert.equal(statuses.at(-1).error,true);view.update(null);
  assert.equal(drawn.at(-1),1);assert.equal(statuses.at(-1).error,false);assert.equal(statuses.at(-1).phase,'fast');assert.equal(requests.length,2);view.clear();
});

test('failed 4K remains failed through polling and waits for an explicit retry',async t=>{
  const {view,requests,statuses,configure,finish,fail}=fixture(t,true);configure({detailDelay:25});
  view.refresh();await finish(0,1);
  for(let i=0;i<30&&requests.length<2;i++)await new Promise(resolve=>setTimeout(resolve,5));
  await fail(1);
  for(let i=0;i<6;i++){view.refresh();await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal(requests.length,2);assert.equal(statuses.at(-1).phase,'error');assert.equal(statuses.at(-1).size,256);
  view.retryDetail();assert.equal(requests.length,3);assert.equal(statuses.at(-1).phase,'refining');await finish(2,9,4096);assert.equal(statuses.at(-1).phase,'ready');view.clear();
});

test('idle detail remains available when a lower resolution gesture is cancelled', async t => {
  const {view,requests,drawn,finish}=fixture(t,true);
  view.refresh();
  assert.equal(requests[0].data.resolution,256);
  await finish(0,1);
  for(let i=0;i<60&&requests.length<2;i++)await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(requests[1].data.resolution,4096);
  await finish(1,9,4096);
  view.update({op:'stroke',id:'layer'});
  assert.equal(requests[2].data.resolution,256);
  await finish(2,4);
  view.update(null);
  assert.equal(drawn.at(-1),9);
  assert.equal(requests.length,3);
  view.clear();
});


test('4K failure preserves actual fast resolution and an explicit retry can succeed',async t=>{
  const {view,requests,drawn,statuses,finish,fail}=fixture(t,true);
  view.refresh();await finish(0,1);
  assert.equal(statuses.at(-1).size,256);
  for(let i=0;i<60&&requests.length<2;i++)await new Promise(resolve=>setTimeout(resolve,25));
  assert.equal(statuses.at(-1).phase,'refining');assert.equal(statuses.at(-1).size,256);
  await fail(1);assert.equal(drawn.at(-1),1);
  assert.equal(statuses.at(-1).phase,'error');assert.equal(statuses.at(-1).size,256);
  view.refresh();assert.equal(requests.length,2);
  view.retryDetail();assert.equal(requests[2].data.resolution,4096);
  await finish(2,8,4096);
  assert.equal(statuses.at(-1).size,4096);assert.equal(statuses.at(-1).phase,'ready');
  assert.equal(statuses.at(-1).revision,1);view.refresh();assert.equal(statuses.at(-1).phase,'ready');view.clear();
});

test('new strokes abort pending 4K; a late old revision never replaces their fast frame',async t=>{
  const {view,requests,drawn,statuses,finish,revise}=fixture(t,true);
  view.refresh();await finish(0,1);
  for(let i=0;i<60&&requests.length<2;i++)await new Promise(resolve=>setTimeout(resolve,25));
  view.update({op:'stroke',id:'layer'});assert.equal(requests[1].signal.aborted,true);
  assert.equal(requests[2].data.operation.op,'stroke');
  revise(2);view.refresh();await finish(1,9,4096);
  assert.equal(drawn.at(-1),1);
  await finish(2,6);
  assert.equal(drawn.at(-1),1);assert.equal(requests[3].data.revision,2);
  await finish(3,3);assert.equal(drawn.at(-1),3);
  assert.equal(statuses.at(-1).revision,2);assert.equal(statuses.at(-1).size,256);
  view.clear();
});


test('turning auto 4K off cancels pending detail, quick re-enable respects the new idle delay',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {view,requests,drawn,finish,configure}=fixture(t,true);
  configure({detailDelay:900});
  view.refresh();await finish(0,1);
  t.mock.timers.tick(900);
  configure({detail:false});assert.equal(requests[1].signal.aborted,true);
  configure({detail:true,detailDelay:300});
  await finish(1,9,4096);assert.equal(drawn.at(-1),1);
  t.mock.timers.tick(299);assert.equal(requests.length,2);
  t.mock.timers.tick(1);
  assert.equal(requests[2].data.resolution,4096);
  await finish(2,7,4096);assert.equal(drawn.at(-1),7);
  configure({detail:false});view.refresh();assert.equal(drawn.at(-1),7);
  assert.equal(requests.length,3);view.clear();
});


test('a new viewport requests detail immediately but retains the post-edit delay',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {view,requests,configure,finish,revise}=fixture(t,true);
  configure({detailDelay:900,eagerViewportDetail:true});
  view.refresh();
  t.mock.timers.tick(0);
  assert.deepEqual(requests.map(r=>r.data.resolution),[256,4096]);
  await finish(0,1);
  revise(2);view.refresh();
  assert.equal(requests[1].signal.aborted,true);
  t.mock.timers.tick(899);
  assert.equal(requests.length,3);
  t.mock.timers.tick(1);
  assert.equal(requests[3].data.resolution,4096);
  view.clear();
});

test('the saved revision counts down beside fast preview and a late fast response cannot downgrade 4K',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {view,requests,drawn,configure,finish}=fixture(t,true,{rgba:true});
  configure({detailDelay:300});
  view.refresh();
  assert.equal(requests[0].data.resolution,256);
  t.mock.timers.tick(299);
  assert.equal(requests.length,1);
  t.mock.timers.tick(1);
  assert.equal(requests[1].data.resolution,4096);
  assert.equal(requests[0].signal.aborted,false);
  await finish(1,9,4096);
  assert.equal(requests[0].signal.aborted,true);
  await finish(0,3);
  assert.deepEqual(drawn,[9]);
  view.clear();
});

test('fast preview can publish while 4K loads and a new stroke rejects its stale body',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {view,requests,drawn,statuses,configure,finish,revise}=fixture(t,true,{rgba:true});
  configure({detailDelay:300});
  view.refresh();
  t.mock.timers.tick(300);
  await finish(0,7);
  assert.equal(statuses.at(-1).phase,'refining');
  const body=Promise.withResolvers();
  requests[1].resolve({ok:true,headers:new Headers(),arrayBuffer:()=>body.promise});
  await new Promise(resolve=>setImmediate(resolve));
  view.update({op:'image',action:'stroke'});
  assert.equal(requests[1].signal.aborted,true);
  assert.equal(requests[2].data.resolution,256);
  await finish(2,8);
  t.mock.timers.tick(1200);
  assert.equal(requests.length,3);
  body.resolve(new Uint8Array(4096*4096*4).fill(9).buffer);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(drawn,[7,8]);

  revise(2);view.refresh();
  t.mock.timers.tick(300);
  assert.equal(requests[4].data.revision,2);
  await finish(3,3);await finish(4,5,4096);
  assert.deepEqual(drawn,[7,8,3,5]);
  view.clear();
});

test('a clipped local brush tile lets the fast saved frame fill the rest of the stroke',async t=>{
  const localBrush=()=>({box:[10,10,1,1],pixels:new Uint8ClampedArray([21,21,21,255]),complete:false});
  const {view,requests,drawn,finish,configure,revise}=fixture(t,true,{rgba:true,localBrush});
  t.after(()=>view.dispose());
  configure({documentId:'ink',visiblePixels:[[0,4096],[0,4096]],detailDelay:60_000});
  view.refresh();await finish(0,10);
  view.retryDetail();await finish(1,11,4096);
  const stroke={op:'image',action:'stroke',layerId:'color',target:'pixels',stroke:{radius:.001,stamps:[[.5,.5]]}};
  view.update(stroke);
  assert.equal(drawn.at(-1),21);
  revise(2);view.update(null,structuredClone(stroke));
  // The obsolete draft still owns the transport until its response settles.
  await finish(2,19);
  assert.equal(requests[3].data.revision,2);
  await finish(3,20);
  assert.equal(drawn.at(-1),20);
});

test('consecutive stroke saves show the latest composite when the native canvas is revisions behind',async t=>{
  const {view,requests,finish,configure,revise,drawn}=fixture(t,true,{rgba:true});
  t.after(()=>view.dispose());
  configure({nativeCanvas:true,documentId:'ink',patchLayer:'color',detailDelay:60_000});
  view.refresh();await finish(0,11,4096);
  const stroke={op:'image',action:'stroke',layerId:'color',target:'pixels',stroke:{radius:.001,stamps:[[.5,.5]]}};
  revise(3);view.update(null,stroke);
  assert.equal(requests[1].data.revision,3);
  assert.equal(requests[1].data.resolution,256);
  await finish(1,32);
  assert.equal(drawn.at(-1),32);
  view.retryDetail();await finish(2,33,4096);
  assert.equal(drawn.at(-1),33);
});

test('an exact stroke patch survives its matching save and yields to the next committed fast frame',async t=>{
  const {view,requests,drawn,finish,configure,revise}=fixture(t,true,{rgba:true});
  t.after(()=>view.dispose());
  configure({documentId:'ink',visiblePixels:[[0,4096],[0,4096]],detailDelay:60_000});
  view.refresh();await finish(0,10);
  view.retryDetail();await finish(1,11,4096);
  const stroke={op:'image',action:'stroke',layerId:'color',target:'pixels',stroke:{radius:.001,stamps:[[.5,.5]]}};
  view.update(stroke);
  const {window}=requests[2].data;
  requests[2].resolve(new Response(new Uint8Array(window[2]**2*4).fill(21),{headers:{'X-Paint-Window':window.join(',')}}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(drawn.at(-1),21);
  revise(2);view.update(null,structuredClone(stroke));await finish(3,20);
  assert.equal(drawn.at(-1),21);
  revise(3);view.refresh();await finish(4,30);
  assert.equal(drawn.at(-1),30);
});

test('matching display pixels share one buffer without gamut proofing mutating the saved frame',async t=>{
  let drawn;
  const {view,requests,configure}=fixture(t,false,{rgba:true,canvasSpace:'display-p3',onDraw:image=>{drawn=image;}});
  t.after(()=>view.dispose());
  configure({documentId:'p3',colorSpace:'display-p3'});
  view.refresh();
  const buffer=new ArrayBuffer(256*256*4),original=[0,255,0,73];
  new Uint8Array(buffer).set(original);
  requests[0].resolve({ok:true,headers:new Headers(),arrayBuffer:async()=>buffer});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(drawn.colorSpace,'display-p3');
  assert.equal(drawn.data.buffer,buffer);
  assert.deepEqual([...drawn.data.subarray(0,4)],original);

  configure({gamutWarning:true});view.displayChanged();
  assert.notEqual(drawn.data.buffer,buffer);
  assert.deepEqual([...drawn.data.subarray(0,4)],[243,177,80,73]);
  assert.deepEqual([...view.getFrame().pixels.subarray(0,4)],original);

  configure({gamutWarning:false});view.displayChanged();
  assert.equal(drawn.data.buffer,buffer);
  assert.deepEqual([...drawn.data.subarray(0,4)],original);
  assert.equal(requests.length,1);
});

test('a saved tile updates the shared canvas buffer and advances only its revision',async t=>{
  let drawn;
  const {view,requests,configure,revise}=fixture(t,true,{rgba:true,onDraw:image=>{drawn=image;}});
  t.after(()=>view.dispose());
  configure({nativeCanvas:true,documentId:'banner',colorSpace:'srgb',
    imageGeometry:{width:512,height:256,frame:[0,0,512,256]},
    savedBounds:()=>[0,0,.02,.02]});
  view.retryDetail();
  assert.equal(requests[0].data.resolution,4096);
  requests[0].resolve(new Response(new Uint8Array(512*256*4).fill(41)));
  await new Promise(resolve=>setImmediate(resolve));
  const initial=drawn;
  assert.equal(initial.data.buffer,view.getFrame().pixels.buffer);

  revise(2);view.refresh();
  const {window}=requests[1].data;
  assert.deepEqual(window,[0,0,256]);
  requests[1].resolve(new Response(new Uint8Array(window[2]**2*4).fill(87),
    {headers:{'X-Paint-Window':window.join(',')}}));
  await new Promise(resolve=>setImmediate(resolve));
  const frame=view.getFrame();
  assert.equal(frame.request.revision,2);
  assert.equal(initial.data.buffer,frame.pixels.buffer);
  assert.deepEqual([...initial.data.subarray(0,4)],[87,87,87,87]);
  assert.deepEqual([...initial.data.subarray(256*4,257*4)],[41,41,41,41]);
});

test('toggling the gamut warning redraws a held wide-gamut brush patch without issuing a preview request',async t=>{
  const {view,requests,drawn,finish,configure,revise}=fixture(t,true,{rgba:true});
  t.after(()=>view.dispose());
  configure({documentId:'p3',colorSpace:'display-p3',visiblePixels:[[0,4096],[0,4096]],detailDelay:60_000});
  view.refresh();await finish(0,10);
  view.retryDetail();await finish(1,11,4096);
  const stroke={op:'image',action:'stroke',layerId:'color',target:'pixels',stroke:{radius:.001,stamps:[[.5,.5]]}};
  view.update(stroke);
  const {window}=requests[2].data,pixels=new Uint8Array(window[2]**2*4);
  pixels.set([0,255,0,73]);
  requests[2].resolve(new Response(pixels,{headers:{'X-Paint-Window':window.join(',')}}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(drawn.at(-1),0);
  revise(2);view.update(null,structuredClone(stroke));await finish(3,20);
  configure({gamutWarning:true});view.displayChanged();
  assert.equal(drawn.at(-1),255);
  configure({gamutWarning:false});view.displayChanged();
  assert.equal(drawn.at(-1),0);
  assert.equal(requests.length,4);
});

test('switching layers rejects an older same-revision draft and targets the new visible region',async t=>{
  const {view,requests,drawn,finish,configure}=fixture(t,true,{rgba:true});
  t.after(()=>view.dispose());
  configure({documentId:'banner',visiblePixels:[[0,4096],[0,4096]],detailDelay:60_000,
    draftBounds:edit=>edit.layerId==='a'?[0,0,.02,.02]:[.75,.5,.78,.53]});
  view.refresh();await finish(0,7);
  view.retryDetail();await finish(1,8,4096);
  const opacity=layerId=>({op:'image',action:'updateLayer',documentId:'banner',layerId,patch:{opacity:.25}});
  view.update(opacity('a'));
  assert.deepEqual(requests[2].data.window,[0,0,256]);
  view.update(opacity('b'));
  assert.equal(requests[2].signal.aborted,true);
  await finish(2,99);
  assert.equal(drawn.at(-1),8);
  const [x,y,side]=requests[3].data.window;
  assert.ok(x<=3072 && x+side>=3195 && y<=2048 && y+side>=2171);
  assert.equal(requests[3].data.operation.layerId,'b');
});

test('native document rejects a reduced substitute for a tile and coalesces full drafts until cancel',async t=>{
  const {view,requests,drawn,configure,finish}=fixture(t,true,{rgba:true});
  t.after(()=>view.dispose());
  configure({nativeCanvas:true,documentId:'poster',draftBounds:()=>[0,0,.20,.20]});
  view.refresh();await finish(0,10,4096);
  const opacity=value=>({op:'image',action:'updateLayer',layerId:'logo',patch:{opacity:value}});
  view.update(opacity(.4));assert.deepEqual(requests[1].data.window,[0,0,1024]);
  await finish(1,99);assert.equal(drawn.at(-1),10);
  assert.equal(requests[2].data.resolution,4096);assert.equal(requests[2].data.window,undefined);
  view.update(null);await finish(2,99,4096);
  assert.equal(drawn.at(-1),10);
  configure({draftBounds:()=>null});
  view.update(opacity(.2));view.update(opacity(.3));view.update(opacity(.4));
  assert.equal(requests.length,4);
  await finish(3,23,4096);assert.equal(requests[4].data.operation.patch.opacity,.4);
  await finish(4,42,4096);assert.equal(drawn.at(-1),42);
  view.update(null);assert.equal(drawn.at(-1),10);
});

test('only the matching saved layer stack adopts a full native opacity draft',async t=>{
  const {view,requests,drawn,configure,revise,finish}=fixture(t,true,{rgba:true});
  t.after(()=>view.dispose());
  const poster=opacity=>({layers:[{id:'base',opacity},{id:'label',opacity:1}]});
  const opacity=value=>({op:'image',action:'updateLayer',layerId:'base',patch:{opacity:value}});
  configure({nativeCanvas:true,documentId:'poster',imageDocument:poster(1)});
  view.refresh();await finish(0,10,4096);
  view.update(opacity(.5));await finish(1,15,4096);
  configure({imageDocument:poster(.5)});revise(2);view.refresh();
  assert.equal(requests.length,2);assert.equal(view.getFrame().request.revision,2);
  assert.equal(view.getFrame().request.operation,null);assert.equal(drawn.at(-1),15);
  view.update(opacity(.25));await finish(2,21,4096);
  const changed=poster(.25);changed.layers[1].opacity=.8;
  configure({imageDocument:changed});revise(3);view.refresh();
  assert.equal(requests[3].data.resolution,4096);
  await finish(3,31,4096);assert.equal(drawn.at(-1),31);
});

test('8K live strokes patch aligned preview bytes without assuming 8K row strides',()=>{
  const layers=[{id:'ink',kind:'pixel'}];
  for(const [width,height] of [[8192,8192],[8192,1024],[5120,2880]]){
    const plan=imageLivePatchPlan({width,height,layers});
    assert.ok(plan.patchable&&plan.localEdits);
  }
  assert.equal(imageLivePatchPlan({width:4097,height:1024,layers}).patchable,false);
});

test('successive confirmed strokes share one complete window when a new gesture overtakes a save',async t=>{
  const localBrush=()=>({box:[10,10,1,1],pixels:new Uint8ClampedArray([21,21,21,255]),complete:true});
  const {view,requests,finish,configure,revise}=fixture(t,true,{rgba:true,localBrush});
  t.after(()=>view.dispose());
  configure({nativeCanvas:true,documentId:'ink',patchLayer:'color',detailDelay:60_000});
  view.refresh();await finish(0,11,4096);
  const mark=u=>({op:'image',action:'stroke',layerId:'color',target:'pixels',stroke:{radius:.001,stamps:[[u,.5]]}});
  revise(2);view.update(mark(.53),mark(.45));
  revise(3);view.update(null,mark(.53));
  assert.equal(requests.length,2);
  const {window,revision}=requests[1].data;
  assert.equal(revision,3);
  assert.ok(window[0]<.45*4096&&window[0]+window[2]>.53*4096);
});

test('saved strokes keep their full dirty rectangle, even across two filter tiles',async t=>{
  const {view,requests,configure,revise}=fixture(t,true,{rgba:true});
  t.after(()=>view.dispose());
  const w=2048,h=128;
  configure({nativeCanvas:true,documentId:'ink',patchLayer:'color',detailDelay:60_000,
    imageGeometry:{width:w,height:h,frame:[0,0,w,h]},strokeBleed:8});
  view.retryDetail();
  requests[0].resolve(new Response(new Uint8Array(w*h*4).fill(41)));
  await new Promise(resolve=>setImmediate(resolve));
  const stroke={op:'image',action:'stroke',layerId:'color',target:'pixels',
    stroke:{radius:3/4096,stamps:[[0,30/4096],[1800/4096,30/4096]]}};
  revise(2);view.update(null,stroke);
  const {window,windowOnly,documentView}=requests[1].data;
  assert.ok(windowOnly&&documentView);
  assert.deepEqual(window,[0,14,1816,32]);
  requests[1].resolve(new Response(new Uint8Array(window[2]*window[3]*4).fill(87),
    {headers:{'X-Paint-Window':window.join(',')}}));
  await new Promise(resolve=>setImmediate(resolve));
  const {pixels,request}=view.getFrame();
  assert.equal(request.revision,2);
  for(const [x,y,value] of [[0,13,41],[0,14,87],[1815,45,87],[1816,45,41],[0,46,41]])
    assert.equal(pixels[(y*w+x)*4],value);
});

test('dirty regions accumulate filter margins above the painted layer only',()=>{
  const filter=(id,type,radius)=>({id,kind:'adjustment',adjustment:{type,radius}});
  const image={width:4096,height:4096,layers:[
    {id:'ink',kind:'pixel'},filter('blur','gaussianBlur',12),
    {id:'line',kind:'pixel'},filter('sharp','unsharpMask',4),filter('tone','invert')]};
  const plan=imageLivePatchPlan(image);
  assert.equal(plan.localEdits,true);
  assert.equal(plan.layers.get('ink').bleed,48);
  assert.equal(plan.layers.get('line').bleed,12);
  assert.equal(plan.layers.get('tone').bleed,0);
  assert.equal(imageLivePatchPlan({...image,layers:[filter('bad','gaussianBlur',-5)]}).localEdits,false);
});

test('filtered drawing extends only the visible prefix and restores the original frame on cancel',async t=>{
  const {brushInputBuffer}=await import('../public/image-move-kernel.mjs');
  const {liveStrokeWindow}=await import('../public/uv-selection-geometry.mjs');
  const {view,requests,finish,configure,drawn}=fixture(t,true,{rgba:true});
  t.after(()=>view.dispose());
  const visiblePixels=[[0,4096],[0,4096]];
  configure({documentId:'d',nativeCanvas:true,filteredStroke:true,patchLayer:'ink',strokeBleed:48,visiblePixels});
  view.refresh();await finish(0,11,4096);
  const stamps=[[.38,.5],[.5,.5]];
  const mark=()=>({op:'image',action:'stroke',layerId:'ink',target:'pixels',
    stroke:{radius:32/4096,stamps:stamps.slice(),[brushInputBuffer]:stamps}});
  async function apply(index,size){
    const {window}=requests[index].data;
    assert.equal(window[2],size);
    requests[index].resolve(new Response(new Uint8Array(size*size*4).fill(index+20),{headers:{'X-Paint-Window':window.join(',')}}));
    await new Promise(resolve=>setImmediate(resolve));
  }
  view.update(mark());await apply(1,768);
  stamps.push([.51,.5]);view.update(mark());await apply(2,256);
  assert.deepEqual(drawn,[11,21,22]);
  view.update(null);
  assert.equal(drawn.at(-1),11);
  const long=mark();
  long.stroke.stamps=Array.from({length:40},(_,i)=>[i%2?.38:.52,.5]);
  assert.equal(liveStrokeWindow([long],visiblePixels,48,39),undefined);
});

test('8K blur clips every draft to the viewport but saves the whole offscreen halo',async t=>{
  const {brushInputBuffer}=await import('../public/image-move-kernel.mjs');
  const {view,requests,finish,configure,revise}=fixture(t,true,{rgba:true});
  t.after(()=>view.dispose());
  configure({documentId:'d',imageGeometry:{width:8192,height:8192},nativeCanvas:true,
    filteredStroke:true,patchLayer:'ink',strokeBleed:768,visiblePixels:[[1770,2326],[1900,2196]]});
  view.refresh();await finish(0,11,4096);
  const points=[];
  const mark=()=>({op:'image',action:'stroke',layerId:'ink',target:'pixels',
    stroke:{radius:16/4096,stamps:points.slice(),[brushInputBuffer]:points}});
  for(const x of [.47,.5,.53]){
    points.push([x,.5]);view.update(mark());
    const request=requests.at(-1),{window}=request.data;
    assert.deepEqual(window,[1664,1664,768]);
    request.resolve(new Response(new Uint8Array(768*768*4),{headers:{'X-Paint-Window':window.join(',')}}));
    await new Promise(resolve=>setImmediate(resolve));
  }
  revise(2);view.update(null,mark());
  assert.equal(requests.at(-1).data.window[2],2048);
});

test('rotated resize handles keep the opposite edge fixed or scale from the center',()=>{
  const base={pivot:[.5,.5],offset:[0,0],scale:1,angle:90};
  const resize=(linked,center)=>imageLayoutGesture(base,'width',[.5,1],[.5,1.5],linked,
    {bounds:[0,0,1,1],center}).transform;
  const edge=resize(false,false);
  assert.deepEqual(edge.scale,[1.5,1]);
  assert.ok(Math.abs(edge.offset[0])<1e-9);
  assert.equal(edge.offset[1],.25);
  assert.deepEqual(resize(true,false).scale,1.5);
  assert.deepEqual(resize(false,true),{...base,scale:[2,1]});
});
