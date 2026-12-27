import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCapacity,planDrawingVector as plan} from '../public/uv-selection-geometry.mjs';
import {pathPatch,readPath} from '../public/chromove-vector.mjs';
import {applySvgImport} from '../public/drawing-svg-batch.mjs';
import {imageLayerLimit} from '../public/image-layer-batch.mjs';
import {imageDocumentOperation,validateImageDocuments} from '../public/image-documents.mjs';
import {addVectors,booleanPlan,vectorPaths} from '../public/drawing-vector.mjs';

test('SVG straight, quadratic and cubic handles survive conversion and path editing',()=>{
  const request={action:'convert',scale:1/16,offset:[.125,.25],closed:true,
    segments:[[[0,0],[3,6],[6,0]],[[6,0],[8,1],[8,3],[6,6]],[[6,6],[0,0]]]};
  const path=plan(request);
  assert.equal(path.anchors.length,3);
  assert.deepEqual(path.anchors[0],{point:[.125,.25],outgoing:[.125,.25]});
  assert.deepEqual(path.anchors[1].incoming,[-.125,.25]);
  assert.deepEqual(path.anchors[1].outgoing,[.125,.0625]);
  assert.deepEqual(path.anchors[2].incoming,[.125,-.1875]);
  assert.deepEqual(readPath(pathPatch(path,{fill:'#ff0000',stroke:null,strokeWidth:1})),path);
  assert.throws(()=>plan({...request,segments:[[[0,0],[1,0]],[[2,0],[3,0]]]}),/无效/);
  assert.throws(()=>plan({...request,segments:Array(257).fill([[0,0],[1,0]])}),/简化/);
});

function rectangle(id,x,y,w,h){
  const path={closed:true,anchors:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]].map(point=>({point}))};
  return {id,kind:'shape',visible:true,...pathPatch(path,{fill:'#123456',stroke:null,strokeWidth:1})};
}
function area(path){
  const points=path.anchors.map(a=>a.point);
  return Math.abs(points.reduce((sum,[x,y],i)=>{
    const [u,v]=points[(i+1)%points.length];
    return sum+x*v-y*u;
  },0)/2);
}
test('boolean uses stack order, creates editable contours and only hides originals',()=>{
  const layers=[rectangle('base',0,0,.5,.5),rectangle('clip',.25,0,.5,.5)];
  for(const [rule,total] of Object.entries({union:.375,difference:.125,intersect:.125,xor:.25})){
    const {operations,ids}=booleanPlan('doc',layers,['clip','base'],rule);
    assert.deepEqual(operations.slice(0,2).map(op=>op.patch),[{visible:false},{visible:false}]);
    assert.equal(operations.length,ids.length+2);
    assert.equal(operations.slice(2).reduce((sum,op)=>sum+area(readPath(op.patch)),0),total);
    if(rule==='difference')assert.ok(operations[2].patch.x<.25);
  }
  assert.ok(layers.every(l=>l.visible));
  const punched=booleanPlan('doc',[layers[0],rectangle('clip',.1,.1,.1,.1)],['base','clip'],'difference');
  assert.equal(punched.ids.length,1);
  const added=punched.operations.at(-1);
  assert.equal(added.action,'addLayer');
  assert.equal(added.layerId,punched.ids[0]);
  assert.equal(added.patch.shape.contours[0].anchors.length,4);
  const ring={...added.patch,id:added.layerId,visible:true,kind:'shape'};
  const twice=booleanPlan('doc',[ring,rectangle('more',.3,.3,.1,.1)],[ring.id,'more'],'difference');
  const contours=vectorPaths(twice.operations.at(-1).patch);
  assert.equal(contours.length,3);
  assert.ok(Math.abs(area(contours[1])+area(contours[2])-.02)<1e-8);
  const filled=booleanPlan('doc',[ring,rectangle('fill',.05,.05,.2,.2)],[ring.id,'fill'],'union');
  assert.equal(filled.operations.at(-1).patch.shape.contours,undefined);
  assert.throws(()=>booleanPlan('doc',[layers[0],rectangle('clip',.8,.8,.1,.1)],['base','clip'],'intersect'),/为空/);
});

test('compound fills use SVG winding rules, keep islands and retain original Bézier handles',()=>{
  const outer=readPath(rectangle('outer',.1,.1,.8,.8));
  outer.anchors[0].outgoing=[.1,-.05];
  const hole=readPath(rectangle('inside',.2,.2,.6,.6));
  const island=readPath(rectangle('island',.4,.4,.2,.2));
  const rings=(paths,evenodd=false)=>plan({action:'decompose',paths,evenodd});
  const solid=rings([outer,hole]);
  assert.equal(solid.length,1);
  assert.equal(solid[0].holes.length,0);
  assert.deepEqual(solid[0].path,outer);
  const punched=rings([outer,hole,island],true);
  assert.equal(punched.length,2);
  assert.equal(punched.flatMap(r=>r.holes).length,1);
  assert.deepEqual(punched.find(r=>r.holes.length).path,outer);
  hole.anchors.reverse();
  assert.equal(rings([outer,hole])[0].holes.length,1);
});

test('old vector cutouts survive boolean operations while paint masks are protected',()=>{
  const poly=[[.1,.1],[.2,.1],[.2,.2],[.1,.2]];
  const mask={rect:[0,0,1,1],regions:[[poly]],opacity:1,value:0,uv:true};
  const original={...rectangle('base',0,0,.5,.5),maskBase:1,maskStrokes:[mask],maskEnabled:true};
  const subtract=layer=>booleanPlan('doc',[layer,rectangle('clip',.32,.3,.1,.1)],['base','clip'],'difference');
  const result=subtract({...original,maskTransform:[1,0,0,1,.02,.01]});
  const holes=vectorPaths(result.operations.at(-1).patch).slice(1);
  assert.equal(holes.length,2);
  assert.ok(Math.abs(Math.min(...holes.flatMap(h=>h.anchors.map(a=>a.point[0])))-.12)<1e-7);
  for(const patch of [{maskFeather:4},{maskStrokes:[mask,mask]},{maskStrokes:[{...mask,opacity:.5}]},
    {maskGradient:{}},{maskStrokes:[{...mask,coverage:'texture'}]},{maskLinked:false}])
    assert.throws(()=>subtract({...original,...patch}),/蒙版/);
  assert.deepEqual(original.maskStrokes,[mask]);
});

test('edit transformed outer and inner anchors without moving the untouched contour',async()=>{
  const {anchorPlan}=await import('../public/drawing-vector.mjs');
  const outer=rectangle('outer',.2,.2,.6,.6),hole=rectangle('cut',.3,.3,.1,.1);
  const plan=booleanPlan('d',[outer,hole],['outer','cut'],'difference');
  let layer={...plan.operations[2].patch,kind:'shape',visible:true,id:'new',rotation:18,stretch:[1.08,.92]};
  const [saved]=vectorPaths(layer);
  const run=edit=>{
    const op=anchorPlan('d',[layer],layer.id,{contour:1,index:0,...edit}).operations[0];
    layer={...layer,...op.patch};
    const [unchanged,inner]=vectorPaths(layer);
    assert.ok(unchanged.anchors.every((a,i)=>a.point.every((x,k)=>Math.abs(x-saved.anchors[i].point[k])<1e-10)));
    return inner.anchors;
  };
  const [node]=run({action:'move',point:[.43,.36]});
  assert.ok(Math.abs(node.point[0]-.43)<1e-10);
  const [smooth]=run({action:'smooth'});
  assert.ok(smooth.incoming&&smooth.outgoing);
  const [curved]=run({action:'outgoing',point:[.45,.37]});
  assert.ok(Math.abs(curved.outgoing[0]-.02)<1e-9);
  assert.equal(run({action:'split'}).length,5);
  assert.equal(run({action:'delete'}).length,4);
  assert.equal(run({action:'corner'})[0].incoming,undefined);
  assert.throws(()=>run({action:'move',point:[NaN,.2]}));
  layer.maskEnabled=true;
  assert.throws(()=>run({action:'smooth'}),/蒙版/);
});

test('export SVG for selected paths or whole groups without hidden raster fallbacks',async()=>{
  const {exportDrawingSVG}=await import('../public/drawing-svg-export.mjs');
  const bottom=rectangle('a',.1,.1,.4,.4);
  bottom.name='<script>"&"';bottom.shape.fillEnd='#ffaa00';bottom.shape.fillAngle=30;
  bottom.parentId='group';
  const layers=[{id:'group',kind:'group',name:'G',opacity:.75,visible:true},bottom,
    {kind:'image',visible:true,id:'raster',name:'照片'}];
  const image={width:512,height:256,colorSpace:'display-p3',name:'safe',layers};
  assert.throws(()=>exportDrawingSVG(image),/照片/);
  const single=exportDrawingSVG(image,['a']);
  assert.equal(single,exportDrawingSVG(image,['group']));
  assert.match(single,/width="512" height="256"/);
  assert.match(single,/&lt;script&gt;&quot;&amp;&quot;/);
  assert.match(single,/opacity="0.75"/);
  assert.match(single,/stop-color="#[a-f0-9]{6}"/i);
  assert.doesNotMatch(single,/<script|object Object|NaN|<image|base64/);
  layers[2].visible=false;
  assert.equal(exportDrawingSVG(image),single);
  assert.match(single,/<linearGradient [^>]*color-interpolation="linearRGB"/);
  bottom.shape.fillInterpolation='sRGB';
  assert.match(exportDrawingSVG(image),/<linearGradient [^>]*color-interpolation="sRGB"/);
  bottom.maskEnabled=true;
  assert.throws(()=>exportDrawingSVG(image),/蒙版/);
});

test('primitive paths honor layer and parent locks and avoid unrenderable strokes',async()=>{
  const {editableContour,anchorPlan}=await import('../public/drawing-vector.mjs');
  const layer={...rectangle('oval',.3,.3,.4,.4),
    shape:{kind:'ellipse',width:70,height:40,stroke:'#221122',strokeWidth:4,fill:null},parentId:'g'};
  const group={id:'g',kind:'group',visible:true};
  const layers=[group,layer];
  const edit=()=>anchorPlan('d',layers,'oval',{index:2,action:'corner'});
  assert.equal(vectorPaths(layer)[0].anchors.length,8);
  assert.equal(edit().operations[0].patch.shape.kind,'path');
  group.positionLocked=true;
  assert.equal(editableContour(layers,layer),false);
  assert.throws(edit,/锁定/);
  group.positionLocked=false;
  layer.shape.strokeWidth=40;
  assert.equal(editableContour(layers,layer),false);
  assert.throws(edit,/描边/);
});

test('SVG viewport aligns viewBox offsets, fits placed files and preserves slice overflow',()=>{
  const request={action:'viewport',size:[320,180],output:[320,180],view:[10,15,100,100],
    frame:[0,0,4096,2304],aspect:'xMaxYMin meet'};
  const map=({scale,offset,sx,sy,cx,cy},x,y)=>[
    0+Math.round((cx+(offset[0]+x*scale-.5)*sx)*320),
    0+Math.round((cy+(offset[1]+y*scale-.5)*sy)*320)
  ];
  const meet=plan(request),slice=plan({...request,aspect:'xMaxYMax slice'});
  assert.deepEqual(map(meet,10,15),[140,0]);
  assert.deepEqual(map(meet,110,115),[320,180]);
  assert.deepEqual(map(slice,10,15),[0,-140]);
  assert.deepEqual(map(slice,110,115),[320,180]);
  assert.deepEqual(map(plan({...request,aspect:'none'}),10,15),[0,0]);
  assert.deepEqual(map(plan({...request,aspect:'none',position:[.75,.25]}),60,65),[240,80]);
  assert.throws(()=>plan({...request,aspect:'xMaxYMax invalid'}),/视框/);
});

test('SVG stroke axes reconstruct the transformed circular pen for shear and reflection',()=>{
  const matrix=[-2,.5,.4,1.2],axes=[3,2],thickness=5;
  const {rotation,stretch,scale,strokeWidth}=plan({action:'strokeAxes',matrix,axes,thickness});
  const [a,b,c,d]=matrix.map((x,i)=>x*axes[i%2]*thickness);
  const [u,v]=stretch.map(k=>(k*strokeWidth*scale*4096)**2);
  const cos=Math.cos(rotation*Math.PI/180),sin=Math.sin(rotation*Math.PI/180);
  assert.ok(Math.abs(u*cos*cos+v*sin*sin-(a*a+c*c))<1e-8);
  assert.ok(Math.abs(u*sin*sin+v*cos*cos-(b*b+d*d))<1e-8);
  assert.ok(Math.abs((u-v)*cos*sin-(a*b+c*d))<1e-8);
  assert.throws(()=>plan({action:'strokeAxes',matrix:[1,0,0,0],axes,thickness}),/描边/);
});

test('SVG clips union sibling silhouettes, preserve even-odd holes and intersect the editing grid',()=>{
  const ring=(x,y,w,h)=>{
    const points=[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
    return points.map((p,i)=>[p,points[(i+1)%4]]);
  };
  const path=(...paths)=>({paths,evenodd:true});
  const result=plan({action:'clip',shapes:[path(ring(-.2,.1,.9,.8),ring(.1,.3,.1,.2)),path(ring(.5,.25,.7,.5))]});
  assert.deepEqual(result.rect.map(n=>Math.round(n*100)),[0,10,100,90]);
  assert.equal(result.regions.length,1);
  assert.equal(result.regions[0].length,2);
  assert.equal(plan({action:'clip',shapes:[path(ring(1.1,.1,.1,.2))]}),null);
  assert.equal(plan({action:'clip',shapes:[]}),null);
  assert.throws(()=>plan({action:'clip',shapes:[path(...Array(65).fill(ring(0,0,.1,.1)))]}),/裁剪/);
});

test('SVG export maps only single hard reveal selections to editable clipping groups',async()=>{
  const {exportDrawingSVG}=await import('../public/drawing-svg-export.mjs');
  const mask={rect:[0,0,1,1],regions:[[[[0,0],[.25,0],[.25,.25],[0,.25]]]],opacity:1,value:1,uv:true};
  const group={kind:'group',name:'die',visible:true,id:'g',maskEnabled:true,maskBase:0,
    maskStrokes:[mask],maskTransform:[1,0,0,1,.25,.5]};
  const child={...rectangle('color',0,0,.5,.5),parentId:'g'};
  const write=patch=>exportDrawingSVG({width:512,height:512,layers:[{...group,...patch},child]},['color']);
  assert.match(write({}),/<clipPath [^>]+><path clip-rule="evenodd" d="M1024 2048 L2048 2048/);
  for(const patch of [{maskRaster:{}},{maskDensity:.9},{maskGradient:{}},{maskFeather:2},
    {maskStrokes:[mask,mask]},{maskStrokes:[{...mask,opacity:.8}]},{maskStrokes:[{...mask,value:0}]}])
    assert.throws(()=>write(patch),/蒙版/);
});

test('large SVG importer reserves only new, consecutive, owned layers and group masks',()=>{
  const request={action:'import',existing:['holder'],
    layers:[{id:'a',kind:'group',parentId:'holder',index:1},{id:'b',kind:'shape',parentId:'a',index:2}],masks:['a']};
  assert.deepEqual(plan(request),{index:1,parentId:'holder'});
  const [group,child]=request.layers;
  for(const extra of [
    {layers:[group]},{layers:[group,{...child,id:'holder'}]},{layers:[group,{...child,id:'a'}]},
    {layers:[group,{...child,kind:'pixel'}]},{layers:[group,{...child,index:4}]},
    {layers:[group,{...child,parentId:'holder'}]},{layers:[group,{...child,parentId:'b'}]},
    {masks:['a','a']},{masks:['b']},{masks:['holder']},{layers:[]}
  ])assert.throws(()=>plan({...request,...extra}),/SVG/);
  assert.throws(()=>plan({...request,existing:Array(imageLayerLimit).fill('holder')}),/容量/);
});

test('SVG batch insertion respects existing layers, parent locks and atomic rejection',t=>{
  applyCapacity({limitImageLayers:160});
  t.after(()=>applyCapacity({limitImageLayers:imageLayerLimit}));
  const documentId='existing',paint={imageDocuments:{},assets:{}};
  const edit=fields=>imageDocumentOperation(paint,{op:'image',documentId,...fields});
  edit({action:'create',patch:{width:512,height:128}});
  edit({action:'addLayer',kind:'group',layerId:'folder'});
  for(const layerId of ['before','after'])edit({action:'addLayer',kind:'pixel',parentId:'folder',layerId});
  const {x,y,scale,shape}=rectangle('tile',.2,.4,.4,.2);
  const patches=Array.from({length:129},(_,i)=>({name:'Tile '+i,x,y,scale,shape,blendSpace:'srgb'}));
  const steps=addVectors(documentId,paint.imageDocuments.existing.layers,'before',patches);
  const batch={steps,documentId};
  edit({action:'updateLayer',layerId:'folder',patch:{locked:true}});
  assert.throws(()=>applySvgImport(paint,batch),/锁定/);
  edit({action:'updateLayer',layerId:'folder',patch:{locked:false}});
  assert.throws(()=>applySvgImport(paint,{...batch,steps:steps.slice(0,128)}),/SVG/);
  const injected=structuredClone(batch);
  injected.steps.at(-1).patch.maskRaster={asset:'non-vector'};
  assert.throws(()=>applySvgImport(paint,injected),/SVG/);
  assert.deepEqual(paint.imageDocuments.existing.layers.map(l=>l.id),['folder','before','after']);
  applySvgImport(paint,batch);
  const {layers}=paint.imageDocuments.existing;
  assert.deepEqual(layers.map(l=>l.id),['folder','before',...steps.map(s=>s.layerId),'after']);
  assert.ok(layers.slice(2,-1).every(l=>l.parentId==='folder'&&l.shape.kind==='path'));
});

test('embedded SVG PNG budget uses dimensions, encoded total and unique image count',async()=>{
  const {checkSvgPngs}=await import('../public/drawing-svg-bitmap.mjs');
  const header=Buffer.from('89504e470d0a1a0a0000000d494844520000200000002000','hex');
  const data=header.toString('base64');
  assert.deepEqual(checkSvgPngs([data]),[{width:8192,height:8192}]);
  assert.throws(()=>checkSvgPngs([data+'!']),/PNG/);
  assert.throws(()=>checkSvgPngs(Array(9).fill(data)),/容量/);
  assert.throws(()=>checkSvgPngs([data+'A'.repeat(24*1024*1024)]),/容量/);
  header.writeUInt32BE(8193,16);
  assert.throws(()=>checkSvgPngs([header.toString('base64')]),/8192/);
  assert.throws(()=>checkSvgPngs(Array(imageLayerLimit+1).fill(data)),/容量/);
});

test('separate wire strokes stay editable without a fill, joining segments or boolean flattening',async()=>{
  const {anchorPlan,fillableShape}=await import('../public/drawing-vector.mjs');
  const {pathInkBounds}=await import('../public/image-path-bounds.mjs');
  const outer=rectangle('UV',.2,.2,.6,.6),stroke={stroke:'#222222',strokeWidth:2,fill:null};
  const line={closed:false,anchors:[{point:[.32,.12]},{point:[.67,.11]}]};
  const lines=Array.from({length:421},()=>line);
  const layer={...outer,...pathPatch(vectorPaths(outer)[0],stroke,null,undefined,lines)};
  const pair=[layer,rectangle('second',.3,.3,.6,.6)];
  assert.ok(fillableShape(outer.shape));
  assert.ok(!fillableShape(layer.shape));
  assert.throws(()=>booleanPlan('d',pair,['UV','second'],'union'),/闭合/);
  const bounds=pathInkBounds(layer.shape,[[0,0],[1,0],[1,1],[0,1]]);
  assert.ok(bounds.every(Number.isFinite)&&bounds[1]<.01);
  const [op]=anchorPlan('d',[layer],layer.id,{contour:421,index:0,action:'move',point:[.5,.42]}).operations;
  const edited=vectorPaths(op.patch);
  assert.equal(edited.length,422);
  assert.equal(edited[0].closed,true);
  assert.ok(edited.slice(1).every(p=>!p.closed&&p.anchors.length===2));
  assert.ok(Math.abs(edited[420].anchors[0].point[1]-.12)<1e-10);
  assert.ok(Math.abs(edited[421].anchors[0].point[1]-.42)<1e-10);
});

test('8K stroke width survives large path normalization and a later anchor drag',async()=>{
  const {anchorPlan}=await import('../public/drawing-vector.mjs');
  const {pathStrokeUnit}=await import('../public/image-shapes.mjs');
  const documentId='wide',paint={imageDocuments:{},assets:{},layers:[]};
  const edit=fields=>imageDocumentOperation(paint,{op:'image',documentId,...fields});
  edit({action:'create',patch:{width:8192,height:4096}});
  const line={closed:false,anchors:[[.001,.4],[.999,.5]].map(point=>({point}))};
  const axes={shape:{width:1,height:1},scale:.75/4096};
  const patch=pathPatch(line,{stroke:'#191919',strokeWidth:1,fill:null},axes);
  assert.ok(patch.shape.strokeWidth>0&&patch.shape.strokeWidth<1);
  edit({action:'addLayer',layerId:'wide',kind:'shape',patch});
  const image=()=>paint.imageDocuments[documentId],first=()=>image().layers[0];
  const thickness=()=>pathStrokeUnit(first(),image())*first().shape.strokeWidth;
  assert.ok(Math.abs(thickness()-1.5)<1e-10);
  const {operations}=anchorPlan(documentId,image().layers,'wide',{contour:0,index:1,action:'move',point:[1,.54]});
  edit(operations[0]);
  assert.ok(Math.abs(thickness()-1.5)<1e-10);
  validateImageDocuments(paint,{});
  const update=shape=>{
    edit({action:'updateLayer',layerId:'wide',patch:{shape}});
    validateImageDocuments(paint,{});
  };
  for(const strokeWidth of [-1,512.01,'1'])assert.throws(()=>update({...first().shape,strokeWidth}));
  const primitive={kind:'rectangle',width:32,height:24,stroke:'#191919',fill:null,cornerRadius:0,strokeWidth:2};
  assert.throws(()=>update({...primitive,strokeWidth:1.5}));
  update(primitive);
  assert.deepEqual(first().shape,primitive);
});
