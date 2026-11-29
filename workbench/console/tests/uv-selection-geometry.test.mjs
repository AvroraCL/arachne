import assert from 'node:assert/strict';
import test from 'node:test';
import {combineUVSelections,transformUVSelection,uvCorners,uvBounds,
  insideSelectionOutline,selectionDragDelta,offsetUVSelection,marqueeGeometry} from '../public/uv-selection-geometry.mjs';

const region=(...rect)=>({rect});
const halfTexel=texel=>(texel+.5)/4096;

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
