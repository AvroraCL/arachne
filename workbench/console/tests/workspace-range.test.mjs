import test from 'node:test';
import assert from 'node:assert/strict';
import {scrubRangeValue} from '../public/workspace-range-input.mjs';
import {numericReadout,rangePercent} from '../public/workspace-range.mjs';
import {scrubRangeStep} from '../public/uv-selection-geometry.mjs';

test('range progress handles negative origins, fractions and endpoints',()=>{
  assert.equal(rangePercent(0,-4,4),50);assert.equal(rangePercent(-3,-4,4),12.5);
  assert.equal(rangePercent(.5,0,1),50);assert.equal(rangePercent(.02,.02,.65),0);
  assert.equal(rangePercent(.65,.02,.65),100);assert.equal(rangePercent(50),50);
});
test('invalid or degenerate ranges remain bounded',()=>{
  assert.equal(rangePercent(999,0,100),100);assert.equal(rangePercent(-10,0,100),0);
  for(const [value,min,max] of [[NaN,0,1],[1,1,1],[1,2,1],[1,0,Infinity]])assert.equal(rangePercent(value,min,max),0);
});

test('relative scrubbing is symmetric and Shift applies tenfold precision without jumping',()=>{
  assert.equal(scrubRangeValue(50,24,100),60);
  assert.equal(scrubRangeValue(50,-24,100),40);
  assert.equal(scrubRangeValue(50,24,100,true),51);
  assert.equal(scrubRangeValue(60,0,100,true),60);
  assert.equal(scrubRangeValue(scrubRangeValue(50,24,100),24,100,true),61);
  assert.equal(scrubRangeValue(-2,-30,8),-3);
});

test('scrubbing keeps fractional carry, respects step bounds and restores the original value',()=>{
  const origin={raw:0,initial:0,startX:0,lastX:0,min:-1.8,max:1.8,step:1,base:0,span:240,moved:false};
  assert.equal(scrubRangeStep(origin,2,false,true),null);
  assert.deepEqual(scrubRangeStep(origin,-5,true,true),{raw:-.5,value:0,unchanged:true});
  const moved={...origin,raw:-.5,lastX:-5,moved:true};
  assert.deepEqual(scrubRangeStep(moved,-6,true,true),{raw:-.6,value:-1,unchanged:false});
  assert.deepEqual(scrubRangeStep(moved,30,false,true),{raw:1.8,value:1,unchanged:false});
  assert.deepEqual(scrubRangeStep({...moved,raw:1.8,lastX:30},29,false,false),
    {raw:.8,value:.8,unchanged:false});
  const precise={...origin,min:-Infinity,max:Infinity,initial:.10000000000000002,
    raw:.10000000000000002,base:0,step:.1,moved:true};
  assert.equal(scrubRangeStep(precise,0,false,true).unchanged,true);
});

test('numeric labels are compact and retain the sign of small nonzero values',()=>{
  for(const [value,label] of [[NaN,''],[-0,'0'],[.7287683823529412,'0.7288'],[1.2,'1.2'],[-.000005,'-5e-6'],[123456789,'1.2346e+8']]){
    assert.equal(numericReadout(value),label);
  }
});
