import assert from 'node:assert/strict';
import test from 'node:test';
import {combineUVSelections,transformUVSelection,uvCorners} from '../public/uv-selection-geometry.mjs';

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
