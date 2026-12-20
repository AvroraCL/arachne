import assert from 'node:assert/strict';
import test from 'node:test';
import {drawingPanelPlan,navigatorPolygon,processPaintFingerprint} from '../public/uv-selection-geometry.mjs';
import {writePickerWheel} from '../public/image-display-rgb.mjs';

test('palette validates and preserves the first occurrence',()=>{
  const check=colors=>drawingPanelPlan({action:'palette',colors}).colors;
  assert.deepEqual(check(['#FFcc00','#000000','#ffcc00']),['#ffcc00','#000000']);
  for(const invalid of [null,['green'],['#zzzzzz'],[123]])assert.throws(()=>check(invalid));
});

test('project colors do not invalidate the material bake',()=>{
  const bake=paint=>processPaintFingerprint({kind:'bake',worker:'test',binding:'mesh',paint});
  assert.equal(bake({layers:[]}),bake({layers:[],drawingPalette:['#eecc22']}));
  assert.notEqual(bake({layers:[]}),bake({layers:[{opacity:.5}]}));
});

test('wheel has a neutral center, red on the right and transparent corners',()=>{
  const bytes=new Uint8ClampedArray(9*9*4);
  writePickerWheel(bytes,9,.5,'srgb','srgb');
  const at=i=>[...bytes.slice(i*4,i*4+4)];
  assert.deepEqual(at(40),[128,128,128,255]);
  assert.deepEqual(at(44).slice(0,3),[128,0,0]);
  assert.equal(at(0)[3],0);
});

test('shelf reconciles installed brushes and moves selections in visual order',()=>{
  const arrange=(folders,transfer)=>drawingPanelPlan({action:'brushes',available:['a','b','c','d'],folders,transfer}).folders;
  const groups=arrange([{name:'',ids:['a','gone','b']},{name:' ink ',ids:['b','c']}]);
  assert.deepEqual(groups,[{name:'',ids:['a','b','d']},{name:'ink',ids:['c']}]);
  const moved=arrange(groups,{folder:'ink',ids:['d','a'],before:'c'});
  assert.deepEqual(moved[1].ids,['a','d','c']);
  assert.deepEqual(arrange(moved,{folder:'ink',ids:['c'],before:'a'})[1].ids,['c','a','d']);
  assert.throws(()=>arrange([...groups,groups[1]]));
  assert.throws(()=>arrange(groups,{folder:'gone',ids:['a']}));
});

test('navigator clips partial, rotated, mirrored and fully offscreen views',()=>{
  const diamond=[[-.2,.5],[.5,-.2],[1.2,.5],[.5,1.2]];
  for(const view of [diamond,diamond.toReversed()]){
    const xy=navigatorPolygon(view);
    assert.equal(xy.length,16);
    assert.ok(xy.every(n=>n>=0&&n<=1));
  }
  assert.deepEqual(navigatorPolygon([[2,0],[3,0],[3,1],[2,1]]),[]);
  assert.equal(navigatorPolygon([[-1,-1],[2,-1],[2,2],[-1,2]]).length,8);
});
