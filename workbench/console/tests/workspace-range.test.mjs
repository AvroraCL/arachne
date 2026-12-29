import test from 'node:test';
import assert from 'node:assert/strict';
import {scrubRangeValue,snapFieldValue,fieldDefault} from '../public/workspace-range-input.mjs';
import {numericReadout,rangePercent} from '../public/workspace-range.mjs';
import {scrubRangeStep,fieldExpression} from '../public/uv-selection-geometry.mjs';

test('field arithmetic uses the original value, precedence and a bounded math grammar',()=>{
  assert.equal(fieldExpression('0.853773+1',0),1.853773);
  assert.equal(fieldExpression('x+1',.853773),1.853773);
  assert.equal(fieldExpression('（x + 1）× ３ ÷２',3),6);
  assert.equal(fieldExpression('2 + 3 * -4'),-10);
  assert.equal(fieldExpression('1e-3 + .5'),.501);
  assert.equal(fieldExpression('sin(pi/2) + abs(-3)'),4);
  for(const bad of ['','1/0','x+','(2+3','1.2.3','1e999','time','frame','alert(1)','1;2','-'.repeat(50)+'1','1'.repeat(161)]){
    assert.ok(Number.isNaN(fieldExpression(bad,5)),bad);
  }
});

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

test('Ctrl snapping respects bounds, fine steps and declared defaults',()=>{
  const input={min:'0',max:'100',type:'range',defaultValue:'',dataset:{scrubDefault:'100'},step:'1'};
  assert.equal(snapFieldValue(input,76),80);
  assert.equal(snapFieldValue(input,76,true),76);
  assert.equal(fieldDefault(input),100);
  const axis={min:'',max:'',type:'number',defaultValue:'',dataset:{scrubSnap:'5'},step:'any'};
  assert.equal(snapFieldValue(axis,-18.21),-20);
  assert.equal(snapFieldValue(axis,-18.21,true),-18);
  assert.equal(fieldDefault(axis),null);
  axis.dataset.scrubDefault='0';
  assert.equal(fieldDefault(axis),0);
  assert.equal(fieldDefault({...axis,min:'1'}),null);
  assert.equal(snapFieldValue({...input,min:'1',max:'12'},11.9),12);
});

test('pressing Shift during a pointer adjustment affects only subsequent motion',async()=>{
  const {relativeMotion}=await import('../public/adjustment-gesture.mjs');
  const move=relativeMotion({clientX:10,clientY:30});
  assert.deepEqual(move({clientX:60,clientY:20}),{dx:50,dy:-10});
  assert.deepEqual(move({clientX:70,clientY:40,shiftKey:true}),{dx:51,dy:-8});
  assert.deepEqual(move({clientX:70,clientY:40}),{dx:51,dy:-8});
});

test('mesh gesture math follows the active projection and isolates distance units',async()=>{
  const {meshDragDelta,meshExpression}=await import('../public/uv-selection-geometry.mjs');
  const frame={cx:0,cy:0,mm:.5,ax:0,ay:200},start={clientX:0,clientY:0};
  assert.equal(meshDragDelta('bevel',frame,start,6,8),5);
  assert.equal(meshDragDelta('inset',{...frame,mm:.25},start,6,8),2.5);
  assert.equal(meshDragDelta('extrude',frame,start,8,-8),-4);
  assert.equal(meshDragDelta('loop',frame,start,50,20),10);
  assert.equal(meshExpression('2cm+3mm',true),23);
  assert.equal(meshExpression('(10/2)cm',true),50);
  assert.ok(Number.isNaN(meshExpression('2cm',false)));
  assert.ok(Number.isNaN(meshExpression('1/0',true)));
});

test('mesh guides and drag math use the same axes, including foreshortened views',async()=>{
  const {meshGuideDirection,meshDragDelta}=await import('../public/uv-selection-geometry.mjs');
  const start={clientX:3,clientY:4},basis={cx:0,cy:0,ax:0,ay:0,mm:.5};
  assert.deepEqual(meshGuideDirection('rotate',basis,start),[-.8,.6]);
  assert.deepEqual(meshGuideDirection('inset',basis,start),[.6,.8]);
  assert.equal(meshGuideDirection('bevel',basis,{clientX:0,clientY:0}),null);
  for(const type of ['loop','extrude']){
    for(const frame of [basis,{...basis,ax:120,ay:-160}]){
      const [x,y]=meshGuideDirection(type,frame,start);
      assert.ok(meshDragDelta(type,frame,start,x,y)>0);
      assert.equal(Math.abs(meshDragDelta(type,frame,start,-y,x)),0);
    }
  }
});
