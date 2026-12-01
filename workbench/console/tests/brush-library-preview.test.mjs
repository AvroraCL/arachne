import test from 'node:test';
import assert from 'node:assert/strict';
import {brushLibraryAsset,writeBrushLibraryPreview} from '../public/uv-selection-geometry.mjs';

const settings={uvRadius:32,hardness:.65,opacity:1,flow:1,spacing:1};
function image(overrides={},tip,grain){
  const target=new Uint8ClampedArray(200*100*4);
  writeBrushLibraryPreview(target,{...settings,...overrides},tip,grain);
  return target;
}
const pixel=(pixels,x,y)=>Array.from(pixels.subarray((y*200+x)*4,(y*200+x+1)*4));

test('brush swatches preserve the radius clamp, falloff and opacity times flow',()=>{
  const preview=image({uvRadius:2,hardness:.5,opacity:.25,flow:.8});
  assert.deepEqual(pixel(preview,26,52),[220,220,220,51]);
  assert.equal(pixel(preview,26,56)[3],10);
  assert.deepEqual(pixel(preview,26,58),[0,0,0,0]);
  assert.ok(image({opacity:0}).every(byte=>byte===0));
});

test('brush swatches rotate and scale a masked source tip while preserving its aspect',()=>{
  const transparent=Uint8Array.of(27,44,60,0,130,170,210,192);
  const opaque=Uint8Array.of(255,255,255,255,0,0,0,255);
  assert.deepEqual(Array.from(brushLibraryAsset(transparent,true)),[0,192]);
  assert.deepEqual(Array.from(brushLibraryAsset(opaque,true)),[0,255]);
  const tip={width:2,pixels:brushLibraryAsset(transparent,true)};
  const horizontal=image({uvRadius:40,roundness:50},tip);
  const vertical=image({uvRadius:40,roundness:50,tipAngle:90},tip);
  assert.deepEqual(pixel(horizontal,31,52),[220,220,220,192]);
  assert.equal(pixel(vertical,31,52)[3],0);
  assert.deepEqual(pixel(vertical,26,57),[220,220,220,192]);
});

test('brush grains attenuate the composited alpha using the resource stencil at screen coordinates',()=>{
  const plain=image(),preview=image({grain:100},null,{width:2,pixels:Uint8Array.of(0,255)});
  assert.equal(pixel(preview,26,52)[3],pixel(plain,26,52)[3]);
  assert.ok(pixel(plain,27,52)[3]>0);
  assert.equal(pixel(preview,27,52)[3],0);
  const builtIn=image({grain:35,scatter:60});
  assert.deepEqual(builtIn,image({grain:35,scatter:60}));
  assert.notDeepEqual(builtIn,image({grain:35}));
});
