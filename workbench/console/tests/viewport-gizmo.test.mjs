import test from 'node:test';
import assert from 'node:assert/strict';
import {viewportAxisProjection} from '../public/uv-selection-geometry.mjs';
test('symmetric axes keep a deterministic SVG order despite floating-point camera drift',()=>{
  const axes=[0,2,1].flatMap(component=>[-1,1].map(sign=>({component,direction:component===2?-sign:sign})));
  const matrix=[1,0,1,0, 0,1,0,0, -1,0,1,0, 0,0,0,1];
  const order=p=>Array.from({length:6},(_,index)=>p[index*4+3]);
  const first=viewportAxisProjection(matrix,axes);
  matrix[2]+=1e-14;
  const second=viewportAxisProjection(matrix,axes);
  assert.deepEqual(order(first),[0,3,4,5,1,2]);
  assert.deepEqual(order(second),order(first));
  assert.deepEqual(Array.from(first.subarray(16,19)),[36,60,0]);
});
