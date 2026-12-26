import test from 'node:test';
import assert from 'node:assert/strict';
import {applyRigBindings} from '../mesh-rig-bindings.mjs';

test('subdivision keeps sparse defaults and independent sides of polygon seams through a level round trip',()=>{
  const clip={
    bones:[{object:'Mesh',weight:1,weights:{0:0,7:.5}},{object:'Other',weight:1,weights:{0:.2}}],
    shapes:[{object:'Mesh',deltas:{2:[2,4,-6]}}]
  };
  const original=structuredClone(clip);
  const change=subdivision=>applyRigBindings(clip,{name:'Mesh',subdivision,count:8,widths:Uint32Array.of(5,3)});
  change(1);
  const weights=clip.bones[0].weights;
  assert.equal(weights[0],0);
  assert.equal(weights[1],.5);
  assert.equal(weights[2],.8);
  assert.equal(weights[3],.5);
  assert.equal(weights[4],undefined);
  assert.equal(weights[20],undefined);
  assert.equal(weights[23],.75);
  assert.equal(weights[28],.5);
  const deltas=clip.shapes[0].deltas;
  assert.deepEqual(deltas[2],[.4,.8,-1.2]);
  assert.deepEqual(deltas[5],[1,2,-3]);
  assert.deepEqual(deltas[8],[2,4,-6]);
  assert.equal(deltas[20],undefined);
  change(-1);
  assert.deepEqual(clip,original);
});
