import test from 'node:test';
import assert from 'node:assert/strict';
import {compositeAnimation} from '../public/uv-selection-geometry.mjs';

test('逐帧调色使用线性亮度并保留透明度，辉光跨像素扩散',()=>{
  const pixels=new Uint8ClampedArray([0,0,0,0,128,128,128,127,0,0,0,0]);
  const grade={type:'grade',exposure:1,saturation:1};
  compositeAnimation(pixels,3,1,[grade]);
  assert.deepEqual([...pixels.slice(4,8)],[176,176,176,127]);
  compositeAnimation(pixels,3,1,[{type:'glow',threshold:.01,strength:1,radius:1}]);
  assert.ok(pixels[0]>0&&pixels[3]>0&&pixels[0]===pixels[8]);
  assert.throws(()=>compositeAnimation(pixels,3,1,[{...grade,exposure:100}]),/参数/);
});
