import test from 'node:test';
import assert from 'node:assert/strict';
import {quickMaskTip} from '../public/drawing-quick-mask.mjs';

test('Quick Mask reports only radii the native brush can draw after resizing',()=>{
  const resized={width:1024,height:1024,frame:[0,0,4096,4096]};
  assert.deepEqual(quickMaskTip(resized,256),{radius:102,maximum:102,gridRadius:510});
  assert.deepEqual(quickMaskTip(resized,24),{radius:24,maximum:102,gridRadius:120});
  assert.deepEqual(quickMaskTip({width:1024,height:1024},256),{radius:256,maximum:256,gridRadius:320});
  assert.deepEqual(quickMaskTip({width:8192,height:4096},64),{radius:64,maximum:256,gridRadius:40});
});
