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

import {createMatteFrame} from '../public/uv-selection-geometry.mjs';
test('Cryptomatte 深度叠层、边缘累积、排序和材质合并',async()=>{
  const frame=createMatteFrame(1,1);
  try{
    const hit=(id,alpha,weight)=>frame.sample(new Float32Array([id,1,alpha,.5]),weight);
    hit(1,.5,.5);hit(2,1,0); // .25 and .25
    hit(3,1,.5); // .5 must displace one of the tied hits
    const exr=await frame.encode({objects:{1:'foo',2:'hello',3:'third'},materials:{1:'paint'}});
    const data=Buffer.from(await exr.arrayBuffer()),row=data.subarray(-32);
    assert.equal(data.readUInt32LE(),20000630);
    assert.equal(row.readFloatLE(8),1);
    assert.equal(row.readFloatLE(16),.25);
    assert.equal(row.readFloatLE(24),.5);
    assert.match(data.toString('latin1'),/"foo":"f6a5c420"/);
    assert.ok(data.includes('CryptoObject00.R'));
  }finally{frame.dispose();}
});
