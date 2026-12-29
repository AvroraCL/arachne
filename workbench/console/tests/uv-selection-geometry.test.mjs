import assert from 'node:assert/strict';
import test from 'node:test';
import {documentGeometry,sampleImagePixel,combineUVSelections,transformUVSelection,uvCorners,uvBounds,imageBrushOutline,
  insideSelectionOutline,selectionDragDelta,offsetUVSelection,marqueeGeometry,dragSelectionDraft,
  selectionDraftControls,selectionPixelAxes,selectionDraftPoint,selectionImageBounds,selectionImagePatch,selectionEllipse,
  selectionRotationHandle,selectionLassoStep,selectionPolygonCursor,selectionHasShape,
  validSelectionGeometry,validSelectionTransformGeometry,validateSelectionSample,validBrushPathGeometry,validBrushTipGeometry,drawingBrushLimits,
  validWorldHitGeometry,createMaskHistory,materialStampLimit} from '../public/uv-selection-geometry.mjs';

test('material strokes span multiple input segments without raising image path limits',()=>{
  assert.equal(materialStampLimit,32768);
  for(const brush of [{uv:true,radius:.001},{radius:.01}]){
    const sample=brush.uv?[.5,.25]:[0,0,0,0,0,1];
    const stroke={...brush,hardness:1,opacity:1,stamps:Array(materialStampLimit).fill(sample)};
    assert.equal(validBrushPathGeometry(stroke,false,false),true);
    stroke.stamps.push(sample);
    assert.equal(validBrushPathGeometry(stroke,false,false),false);
  }
  const image={uv:true,radius:.001,hardness:1,opacity:1,flow:1,spacing:.2,stamps:Array(2048).fill([.5,.25])};
  assert.equal(validBrushPathGeometry(image,true,true),true);
  image.stamps.push([.5,.25]);
  assert.equal(validBrushPathGeometry(image,true,true),false);
});

const region=(...rect)=>({rect});
const halfTexel=texel=>(texel+.5)/4096;

test('material mask strokes preserve UV and surface spacing, tile pixels and divergent redo',()=>{
  const width=131,height=130,canvas=new Uint8ClampedArray(width*height*4),reads=[];
  for(let i=0;i<canvas.length;i+=4)canvas.set([i%252,i%252,i%252,255],i);
  const start=canvas.slice(),pixel=(x,y)=>(y*width+x)*4;
  const set=(x,y,gray)=>canvas.set([gray,gray,gray,255],pixel(x,y));
  const mask=createMaskHistory(width,height,(x,y,w,h)=>{
    reads.push([x,y,w,h]);
    const data=new Uint8ClampedArray(w*h*4);
    for(let row=0;row<h;row++)data.set(canvas.subarray(pixel(x,y+row),pixel(x,y+row)+w*4),row*w*4);
    return {data,width:w,height:h};
  },({data,width:w,height:h},x,y)=>{
    for(let row=0;row<h;row++)canvas.set(data.subarray(row*w*4,(row+1)*w*4),pixel(x,y+row));
  });
  try{
    assert.equal(mask.radius(10),6.5);
    assert.equal(mask.beginStroke(7,false,127,127),true);
    assert.equal(mask.beginStroke(9,true,0,0),false);
    mask.remember(127,127,130,130);
    set(127,127,17);
    const uv=[];
    const draw=(x,y)=>{
      uv.push([x,y]);
      mask.remember(127,127,130,130);
      if(x===128)set(x,y,213);
    };
    assert.equal(mask.moveStroke(8,false,128,128,.5,draw),false);
    assert.equal(mask.moveStroke(7,true,128,128,.5,draw),false);
    assert.equal(mask.moveStroke(7,false,128,128,.5,draw),true);
    assert.deepEqual(uv,[[127.5,127.5],[128,128]]);
    assert.deepEqual(reads,[[0,0,128,128],[128,0,3,128],[0,128,128,2],[128,128,3,2]]);
    assert.equal(mask.travel(false),false);
    assert.equal(mask.endStroke(7,true),false);
    assert.equal(mask.endStroke(7,false),true);
    assert.equal(mask.endStroke(7,false),false);
    const painted=canvas.slice();

    assert.equal(mask.beginStroke(9,true,4,5),true);
    const surface=[];
    assert.equal(mask.moveStroke(9,true,4,18,mask.radius(100),(x,y)=>{
      surface.push([x,y]);
      mask.remember(127,127,128,128);
      if(y===18)set(127,127,255);
    }),true);
    assert.deepEqual(surface,[[4,5+13/3],[4,5+26/3],[4,18]]);
    assert.equal(mask.endStroke(9,true),true);
    const second=canvas.slice();
    assert.equal(mask.travel(false),true);
    assert.deepEqual(canvas,painted);
    assert.equal(mask.travel(false),true);
    assert.deepEqual(canvas,start);
    assert.equal(mask.travel(true),true);
    assert.deepEqual(canvas,painted);
    assert.equal(mask.travel(true),true);
    assert.deepEqual(canvas,second);
    assert.equal(mask.travel(false),true);
    mask.begin();
    mask.remember(-8,-8,-3,-3);
    mask.finish();
    assert.equal(mask.state().redo,true);
    mask.begin();
    mask.remember(129,129,137,134);
    set(130,129,41);
    mask.finish();
    assert.equal(mask.travel(true),false);
    assert.equal(mask.travel(false),true);
    assert.deepEqual(canvas,painted);
  }finally{mask.close();}
});

test('command validation preserves one-texel selections and rejects incompatible coverage',()=>{
  const rect=[.25,.25,.25+1/4096,.5],coverage='a'.repeat(64),polygon=uvCorners(rect);
  assert.equal(validSelectionGeometry({},rect),true);
  assert.equal(validSelectionGeometry({},[.25,.25,.25+1/8192,.5]),false);
  assert.equal(validSelectionGeometry({},undefined,true,false),true);
  assert.equal(validSelectionGeometry({regions:[[polygon]],feather:256},rect),true);
  assert.equal(validSelectionGeometry({regions:[[polygon]],polygon},rect),false);
  assert.equal(validSelectionGeometry({polygon:[[.5,.25],...polygon]},rect),false);
  assert.equal(validSelectionGeometry({coverage,feather:12},rect,true),true);
  assert.equal(validSelectionGeometry({coverage,polygon},rect,true),false);
  assert.equal(validSelectionGeometry({coverage},rect),false);
  assert.equal(validSelectionGeometry({feather:null},rect),false);
});

test('selection transform validation accepts reflections and larger pivot-relative offsets',()=>{
  const value={rect:[.1,.2,.7,.6],offset:[2,-2],scale:[-.05,8],angle:360,copy:false,interpolation:'nearest'};
  assert.equal(validSelectionTransformGeometry(value),true);
  assert.equal(validSelectionTransformGeometry({...value,offset:[-8,8],pivot:[.2,.3]}),true);
  assert.equal(validSelectionTransformGeometry({...value,offset:[-8,8]}),false);
  assert.equal(validSelectionTransformGeometry({...value,scale:[0,1]}),false);
  assert.equal(validSelectionTransformGeometry({...value,interpolation:'cubic'}),false);
});

test('selection samples enforce source-specific options before rasterizing',()=>{
  const previous={rect:[.1,.2,.7,.6],coverage:'a'.repeat(64)};
  const wand={source:'wand',operation:'replace',point:[.1,.2],tolerance:0,contiguous:false};
  const refine={source:'refine',operation:'localEdge',previous,
    edge:{layerId:'art',foreground:[.1,.3],background:[.3,.7],points:[[.2,.5]],radius:24,amount:-12}};
  const path={source:'path',operation:'add',previous,path:{closed:true,anchors:[{point:[.1,.2]},{point:[.7,.6]}]},feather:0};
  const reshape={source:'refine',operation:'reshape',previous,transform:{pivot:[.5,.5],offset:[.1,0],scale:[-1,1],angle:0}};
  for(const request of [wand,refine,path,reshape,{source:'refine',operation:'subtract',previous,candidate:{rect:[0,0,.3,.3]}}])
    assert.equal(validateSelectionSample(request),null);
  assert.throws(()=>validateSelectionSample({...wand,source:'colorRange'}),/取样参数/);
  assert.throws(()=>validateSelectionSample({...refine,edge:{...refine.edge,layerId:undefined}}),/局部修边参数/);
  assert.throws(()=>validateSelectionSample({...path,layerId:null}),/闭合路径/);
  assert.throws(()=>validateSelectionSample({...reshape,previous:undefined}),/选区变换参数/);
  assert.throws(()=>validateSelectionSample({...wand,candidate:previous}),/选区修改参数/);
});

test('brush cursor matches rotated stamps after nonuniform image resize',()=>{
  for(const [aspect,roundness,angle] of [[2,.5,90],[.6,.3,-45],[1,.7,37],[1.8,1,-30],[.5,.9,0]]){
    const [w,h,rotation]=imageBrushOutline(aspect,roundness,angle);
    const a=angle*Math.PI/180,b=rotation*Math.PI/180;
    for(let i=0;i<32;i++){
      const t=i*Math.PI/16,x=Math.cos(t),y=roundness*Math.sin(t);
      const u=x*Math.cos(a)-y*Math.sin(a),v=aspect*(x*Math.sin(a)+y*Math.cos(a));
      const distance=Math.hypot((u*Math.cos(b)+v*Math.sin(b))/w,(v*Math.cos(b)-u*Math.sin(b))/h);
      assert.ok(Math.abs(1-distance)<1e-10);
    }
  }
});

test('drawing radius controls stay inside stroke limits after image resize',()=>{
  assert.deepEqual(drawingBrushLimits(4),[.5,512]);
  assert.deepEqual(drawingBrushLimits(.125),[2,2048]);
  assert.deepEqual(drawingBrushLimits(.5),[.5,2048]);
  const stroke={uv:true,hardness:1,opacity:1,flow:1,spacing:.2,stamps:[[.5,.5,.7]]};
  for(const scale of [4,.125,.5,4096/321,427/8192,4096,1/8192,1/322]){
    for(const px of drawingBrushLimits(scale)){
      assert.ok(validBrushPathGeometry({...stroke,radius:px*scale/4096},true,true),String(scale));
    }
  }
});

test('brush command validation distinguishes UV paths, 3D hits and pressure values',()=>{
  const stroke={uv:true,radius:1/4096,hardness:0,opacity:1,flow:.01,spacing:2,pressureMode:'both',
    stamps:[[.1,.1,0],[.2,.2,1],[.4,.4,1]],breaks:[1,2]};
  assert.equal(validBrushPathGeometry(stroke,true,true),true);
  for(const patch of [{breaks:[1,1]},{breaks:[3]},{flow:null},{spacing:'2'},{stamps:[[.2,.3,1.01]]},{mirrorX:false}]){
    assert.equal(validBrushPathGeometry({...stroke,...patch},true,true),false);
  }
  assert.equal(validBrushPathGeometry(stroke,false,true),false);
  const hit=[0,1000,-1000,0,0,1],world={radius:.01,hardness:.9,opacity:0,mirrorX:true,stamps:[hit,[...hit,.5]]};
  assert.equal(validWorldHitGeometry(hit),true);
  assert.equal(validWorldHitGeometry([0,0,0,0,0,.1]),false);
  assert.equal(validBrushPathGeometry(world,false,false),true);
  assert.equal(validBrushPathGeometry({...world,stamps:[[...hit,'0.5']]},false,false),false);
  const tip={angle:180,roundness:.1,scatter:0,grain:1,seed:0xffffffff};
  assert.equal(validBrushTipGeometry(tip),true);
  assert.equal(validBrushTipGeometry({...tip,seed:0x100000000}),false);
});

test('browser vector selection keeps holes, islands and exact one-texel boundaries',()=>{
  const left=halfTexel(512),right=halfTexel(513);
  const oneTexel=region(left,.25,right,.75);
  const canvas=region(0,0,1,1);
  assert.equal(combineUVSelections(null,oneTexel,'add'),oneTexel);
  assert.deepEqual(combineUVSelections(canvas,oneTexel,'intersect').rect,oneTexel.rect);
  assert.equal(combineUVSelections(canvas,canvas,'subtract'),null);
  const box=region(.125,.25,.375,.75);
  const hole=combineUVSelections(canvas,box,'subtract');
  assert.deepEqual(hole.rect,canvas.rect);
  assert.deepEqual(hole.regions.map(region=>region.length),[2]);
  assert.equal(combineUVSelections(hole,box,'intersect'),null);
  const island=region(.1875,.3125,.25,.5);
  const filled=combineUVSelections(hole,island,'add');
  assert.deepEqual(filled.regions.map(region=>region.length).sort(),[1,2]);
  assert.deepEqual(combineUVSelections(filled,box,'intersect').rect,island.rect);
});

test('8K one-pixel vector selections survive Boolean operations without enlarging their rings',()=>{
  const n=1/8192;
  for(const vertical of [true,false]){
    const orient=([l,t,r,b])=>vertical?[l,t,r,b]:[t,l,b,r];
    const frame=orient([0,.4921875,1,.5078125]),full={rect:frame};
    const edit=(a,b,op)=>combineUVSelections(a,b,op,frame);
    const invert=a=>edit(full,a,'subtract');
    for(const col of [0,4088,4089,8191]){
      const bounds=orient([col*n,.4921875,(col+1)*n,.5078125]);
      const line=transformUVSelection({rect:bounds},{pivot:[0,0],offset:[0,0],scale:[1,1],angle:0},frame,true);
      assert.equal(combineUVSelections(line,full,'intersect'),null);
      for(const result of [edit(line,full,'intersect'),edit(line,line,'add'),invert(invert(line))]){
        assert.deepEqual(result.rect,line.rect);
        assert.deepEqual(uvBounds(result.regions.flat(2)),bounds);
      }
      assert.equal(edit(line,line,'subtract'),null);
    }
  }
});

test('vector transforms clip the selection to the visible drawing frame',()=>{
  const frame=[.375,.4375,.625,.5625];
  const shape={rect:[.5,.45,.6,.55],feather:7};
  const transform={pivot:[.55,.5],angle:0,scale:[1,1],offset:[.05,0]};
  const moved=transformUVSelection(shape,transform,frame);
  assert.ok(Math.abs(moved.rect[2]-.625)<1e-8);
  assert.equal(moved.feather,7);
  assert.equal(transformUVSelection(shape,{...transform,offset:[.2,0]},frame),null);
  assert.ok(transformUVSelection(shape,transform).rect[2]>.625);
});

test('vector transform clips a reflected selection and retains its feather',()=>{
  const shape={rect:[.125,.25,.625,.75],feather:12};
  const clipped=transformUVSelection(shape,{pivot:[.375,.5],angle:0,scale:[-1.5,1.5],offset:[.5,.25]});
  assert.deepEqual(clipped.rect,[.5,.375,1,1]);
  assert.equal(clipped.feather,12);
  assert.equal(clipped.regions.length,1);
  assert.equal(transformUVSelection(shape,{pivot:[.375,.5],angle:30,scale:[1,1],offset:[2,2]}),null);
});

test('vector selection reports the existing output complexity limit',()=>{
  const stripes=offset=>({rect:[0,0,1,1],regions:Array.from({length:36},(_,i)=>{
    const x=(i*2+offset)/128;
    return [uvCorners([x,.125,x+1/256,.75])];
  })});
  assert.throws(()=>combineUVSelections(stripes(0),stripes(1),'add'),/选区轮廓过于复杂/);
});

test('raster outline hit detects disconnected regions and holes with half-open edges',()=>{
  const outline={size:512,path:'M0 4H512M32 64V448M480 64V448M160 160V352M352 160V352M1 470V498M20 470V498'};
  const hit=(x,y)=>insideSelectionOutline(outline,[x/512,y/512]);
  assert.equal(hit(32,64),true);
  assert.equal(hit(479,447),true);
  assert.equal(hit(480,447),false);
  assert.equal(hit(32,448),false);
  assert.equal(hit(160,160),false);
  assert.equal(hit(352,160),true);
  assert.equal(hit(160,352),true);
  assert.equal(hit(18,100),false);
  assert.equal(hit(10,480),true);
  assert.equal(hit(10,460),false);
});

test('draft movement keeps the original contours and snaps negative half pixels',()=>{
  const rect=[.125,.25,.875,.75];
  const points=uvCorners(rect);
  const selection={rect,regions:[[points]],feather:19};
  assert.deepEqual(selectionDragDelta(rect,-.8,.8,false),[-.125,.25]);
  assert.deepEqual(selectionDragDelta(rect,-.5/4096,1.5/4096,true),[-0,2/4096]);
  const moved=offsetUVSelection(selection,[-.125,.25]);
  assert.deepEqual(moved,{rect:[0,.5,.75,1],regions:[[uvCorners([0,.5,.75,1])]],feather:19});
  assert.deepEqual(uvBounds(points),rect);
  assert.deepEqual(uvBounds([]),[1,1,0,0]);
  assert.deepEqual(selection.regions,[[uvCorners(rect)]]);
});

test('marquee keeps centered square and repositioned anchor inside the canvas',()=>{
  assert.deepEqual(marqueeGeometry([.25,.5],[.75,.875],[0,0],true,true),
    {end:[.5,.75],rect:[0,.25,.5,.75]});
  assert.deepEqual(marqueeGeometry([.25,.5],[.25,.375],[.125,.125],false,true),
    {end:[0,.25],rect:[0,.25,.25,.5]});
});

test('document gestures stay inside the displayed frame and preserve sampled coverage at its edges',()=>{
  const frame=[.375,.4375,.625,.5625];
  const bounds=[2253,1920,2458,2176].map(v=>v/4096);
  assert.deepEqual(selectionDragDelta(bounds,.15,-.2,true,frame),[102/4096,-128/4096]);
  assert.deepEqual(selectionDragDelta(bounds,.15,-.2,false,frame),[102/4096,-128/4096]);
  const halfPixel=[1536,1792,2559.5,2303.5].map(v=>v/4096);
  assert.deepEqual(selectionDragDelta(bounds,.1,.1,true,halfPixel),[101/4096,127/4096]);
  assert.deepEqual(marqueeGeometry([.5,.5],[.75,.75],[0,0],false,false,frame).rect,
    [.5,.5,.625,.5625]);
  assert.deepEqual(marqueeGeometry([.5,.5],[.75,.75],[0,0],true,true,frame).rect,
    [.4375,.4375,.5625,.5625]);
  assert.deepEqual(marqueeGeometry([.5,.5],[.75,.75],[0,0],false,true,frame,.5).rect,
    [.5,.5,.53125,.5625]);
});

test('selection rulers and translations use the displayed dimensions and crop',()=>{
  const owner={canvasRect:[0,0,1,1],canvasSize:[1024,2048]};
  assert.deepEqual(selectionPixelAxes(owner),[1024,2048]);
  assert.deepEqual(selectionPixelAxes({canvasRect:[.375,.4375,.625,.5625],canvasSize:[1024,512]}),[4096,4096]);
  assert.deepEqual(selectionPixelAxes({canvasRect:[0,.25,1,.75],canvasSize:[8192,4096]}),[8192,8192]);
  const draft={owner,region:region(.25,.25,.75,.75),offset:[24/1024,-24/2048],scale:[1,1],angle:0};
  assert.deepEqual(selectionDraftControls(draft).slice(0,2),[[24,-2048,2048],[-24,-4096,4096]]);
});

test('UV free transform keeps Shift constraints, flipped scale and placed-image limits',()=>{
  const draft={owner:{},region:region(.25,.25,.75,.75),offset:[0,0],scale:[-1,1],angle:0};
  assert.deepEqual(dragSelectionDraft(draft,'move',[.5,.5],[.75,.625],true).offset,[.25,0]);
  assert.equal(dragSelectionDraft(draft,'rotate',[.75,.5],[.5,.75],true).angle,90);
  assert.deepEqual(dragSelectionDraft(draft,'se',[.75,.75],[.625,.6875],true).scale,[-.5,.5]);
  assert.deepEqual(selectionDraftPoint(draft,[.75,.5]),[.25,.5]);
  assert.deepEqual(selectionRotationHandle([[50,10],[100,10],[100,60],[50,60]],[75,35],
    {width:160,height:130}),[75,83]);
  const image={x:.875,y:.125,rotation:170,stretch:[-2,.5],size:[8,4],scale:.5};
  const placed={...draft,owner:{image},offset:[.5,-.5],scale:[-.5,2],angle:30};
  assert.deepEqual(selectionImageBounds(image),[.375,.0625,1.375,.1875]);
  assert.deepEqual(selectionImagePatch(placed),{x:1,y:0,rotation:-160,uvScale:[1,1]});
  assert.deepEqual(selectionDraftControls(placed).slice(0,2),[[512,-3584,512],[-512,-512,3584]]);
  const ellipse=selectionEllipse(draft.region.rect);
  assert.equal(ellipse.length,192);
  for(const [i,x,y] of [[0,.75,.5],[48,.5,.75],[96,.25,.5],[144,.5,.25]]){
    assert.ok(Math.abs(ellipse[i][0]-x)<=Number.EPSILON);
    assert.ok(Math.abs(ellipse[i][1]-y)<=Number.EPSILON);
  }
});

test('lasso retains short cursor segments and caps points without moving the previous endpoint',()=>{
  const view={width:1024,height:512},start=[[.5,.5]],cursor=[.5+2/1024,.5];
  const draft=selectionLassoStep(start,cursor,view);
  assert.deepEqual(draft.path,start);
  assert.deepEqual(draft.region.polygon,[start[0],cursor]);
  assert.deepEqual(selectionLassoStep(start,cursor,view,true).path,[start[0],cursor]);
  const dense=Array.from({length:256},(_,i)=>[i/512,.25]);
  const compact=selectionLassoStep(dense,[.75,.5],view);
  assert.deepEqual(compact.path,[...dense.filter((_,i)=>i%2===0||i===255),[.75,.5]]);
  assert.deepEqual(compact.region.rect,[0,.25,.75,.5]);

  assert.deepEqual(selectionPolygonCursor([.5+8/1024,.5],start[0],[.75,.5],view,true,true),
    {cursor:start[0],close:true,append:false});
  assert.equal(selectionPolygonCursor([.75+0.5/1024,.5],start[0],[.75,.5],view,true,false).append,false);
  assert.equal(selectionHasShape([0,0,.75,.5],[[0,0],[.75,.5],[0,0]]),false);
  assert.equal(selectionHasShape(compact.region.rect,compact.region.polygon),true);
});

test('eyedropper weights alpha and clips the neighborhood at image edges',()=>{
  const pixels=new Uint8Array([255,0,0,255, 0,255,0,0, 0,0,255,255]);
  const read=(u,r)=>sampleImagePixel(pixels,[3,1],[0,0,1,1],u,.5,r);
  assert.equal(read(.5,0),null);
  assert.equal(read(.5,1),'#800080');
  assert.equal(read(0,1),'#ff0000');
  assert.equal(read(0,2),'#800080');
});
test('fixed crop keeps the anchor and straightening uses the nearest axis',()=>{
  assert.deepEqual(documentGeometry.constrainCrop([0,0,800,600],800,600,16/9),[0,75,800,450]);
  assert.deepEqual(documentGeometry.constrainCrop([0,0,300,200],800,600,1,5),[100,0,200,200]);
  assert.ok(Math.abs(documentGeometry.straighten(100,10)+5.71059)<.001);
  assert.ok(Math.abs(documentGeometry.straighten(10,100)-5.71059)<.001);
});
