import test from 'node:test';
import assert from 'node:assert/strict';
import {auditMaterialBand,writeMaterialSphere} from '../public/uv-selection-geometry.mjs';

test('4K review retains single-pixel defects and counts only covered visible texels',()=>{
  const block=new Uint8Array(4096*32*15),out=new Uint8Array(512*4*4),counts=[0,0,0,0];
  const put=(x,{guide=4,alpha=255,metal=0,value=128,n=255}={})=>
    block.set([value,value,value,metal,20,guide,128,128,n,128,0,0,0,alpha,255],x*15);
  put(0);put(4,{metal:110});put(5,{guide:3,n:0});put(6,{alpha:0,n:0});
  put(4096*7+7,{n:0,value:10});put(block.length/15-1,{value:120,metal:255});
  auditMaterialBand(block,4096,out,counts);
  assert.deepEqual(counts,[1,2,1,4]);
  assert.equal(out[3],15);assert.equal(out.at(-1),10);
  assert.throws(()=>auditMaterialBand(block,512,out,counts));
});

test('lighting changes the swatch and retains the original default',()=>{
  const render=env=>{
    const pixels=new Uint8Array(128*128*4);
    writeMaterialSphere(pixels,[.9,.7,.4,.6,.4,.8,.5,0],Array(4).fill(null),env);
    return pixels;
  };
  assert.deepEqual(render(),render(0));
  assert.equal(new Set([0,1,2,3].map(i=>render(i)[33024])).size,4);
});
