// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {alignMove} from '../public/chromove-align-move.mjs';
test('near origin does not generate a tiny duplicate',()=>{
  assert.deepEqual(alignMove([50,20],[3,-4],[]),{guides:[50,20],offset:[0,0]});
});
test('select nearest independent axes, ignore invalid targets',()=>{
  assert.deepEqual(alignMove([0,0],[34,70],[null,[NaN,72],[38,34],[33,18]]),{guides:[33,72],offset:[33,72]});
});
test('temporary bypass preserves subpixel motion',()=>{
  assert.deepEqual(alignMove([100,40],[-.25,7],[[100,49]],true),{guides:[null,null],offset:[-.25,7]});
});
test('outside tolerance retains original delta',()=>{
  assert.deepEqual(alignMove([0,0],[5,-5],[]),{guides:[null,null],offset:[5,-5]});
});
