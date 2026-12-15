// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkMaster,sourceWarnings} from '../public/chromove-master.mjs';
test('master replacement cannot rescale content or downgrade a source',()=>{
  const orig={width:1024,height:512};
  checkMaster(orig,{width:4096,height:2048});
  assert.throws(()=>checkMaster(orig,{width:2048,height:2048}),/宽高比/);
  assert.throws(()=>checkMaster(orig,{width:512,height:256}),/较低/);
});
test('warn once per visible source in exported sets only',()=>{
  const l={name:'A',kind:'decal',image:'a',id:'1',projector:{}};
  const doc={source:{material:'a'},paint:{layers:[l,{...l,id:'2'}],assets:{a:{width:512,height:512}},textureSets:{b:{layers:[{...l,visible:false}]}}}};
  assert.deepEqual(sourceWarnings(doc,['b']),[]);
  assert.deepEqual(sourceWarnings(doc,['a','b']),['A · 512 × 512']);
});
