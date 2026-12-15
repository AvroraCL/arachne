// Geometry fixture adapted from HAREKAZE-467/Chromove, GPL-3.0-only.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {surfaceQuality} from '../public/uv-selection-geometry.mjs';

test('Rust inspects physical seams and projection depth, including late faces',()=>{
  const data=new Uint8Array(256*256*15);
  for(let i=0;i<65536;i++){
    data[i*15+5]=3;
    if(i%256>128){data[i*15]=200;data[i*15+4]=100;}
  }
  const mesh=new Float32Array([0,0,0,0,0, 1,0,0,.4,0, 0,1,0,0,.4,
    1,0,0,.6,.6, 1,1,0,1,1, 0,1,0,.6,1]);
  const check=(vertices,projections=[])=>new Set(surfaceQuality({size:256,stride:15,projections},vertices,data).map(([k])=>k));
  assert.deepEqual(check(mesh),new Set([1,3]));
  const large=new Float32Array(60002*15);
  large.set(mesh,60000*15);
  assert.deepEqual(check(large),new Set([1,3]));
  mesh[17]=1;
  assert.equal(check(mesh).size,0);
  mesh[17]=0;
  data.fill(3);
  assert.equal(check(mesh).size,0);
  assert.deepEqual(check(mesh,[{center:[0,0,.1],normal:[0,0,-1],right:[1,0,0],up:[0,1,0],half:[1,1],depth:.2}]),new Set([4]));
  assert.throws(()=>check(mesh.subarray(1)),/尺寸/);
});
