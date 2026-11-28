import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import test from 'node:test';
import {decodeComponent,encodeComponent} from '../public/image-display-rgb.mjs';
import {bindMoveKernel} from '../public/image-move-kernel.mjs';

function pixels(count,seed){
  const data=new Uint8ClampedArray(count*4);
  for(let i=0;i<data.length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    data[i]=seed>>>24;
  }
  // Include clear, opaque and partly covered pixels in all three planes.
  for(let i=0;i<count;i++){
    if(i%7===0)data[4*i+3]=0;
    else if(i%11===0)data[4*i+3]=255;
  }
  return data;
}

function curve(space){
  return {
    linear:Float32Array.from({length:256},(_,i)=>space==='linear'?i/255:decodeComponent(i/255,space)),
    byte:Uint8ClampedArray.from({length:65536},(_,i)=>255*(space==='linear'?i/65535:encodeComponent(i/65535,space))),
  };
}

test('Rust drag compositor keeps the original RGBA bytes across strip boundaries and clipping',async()=>{
  const {instance}=await WebAssembly.instantiate(await fs.readFile(new URL('../public/image-move-kernel.wasm',import.meta.url)));
  const composite=bindMoveKernel(instance.exports);
  const sprite={width:320,height:217,data:pixels(320*217,524)};
  const side=180;
  const band={window:[2070,1810,side],ink:pixels(side*side,915),underlay:pixels(side*side,390)};
  const cases=[
    // Hashes from the JavaScript compositor on the same planes.
    {width:277,height:141,left:1999,top:1775,space:'srgb',hash:'4c26b2038b9dae6ce2da9a85e7f189e07a9f46a10ab5b96d526660f8ac9c18c0'},
    {width:277,height:195,left:1999,top:1775,space:'linear',hash:'e6f762fd1de5fc4470a2519b0e47710119e7812049d68a00ce398aa852dd14e9'},
    {width:13,height:29,left:1999,top:1775,space:'srgb',hash:'77155df5bc349fdf200a1abf3c41b360df42f706b60c8d8bb2f761123049ebc0'},
  ];
  let memory;
  for(const {width,height,left,top,space,hash} of cases){
    const data=pixels(width*height,730);
    composite(sprite,{width,height,data},1982,1768,left,top,band,curve(space));
    assert.equal(createHash('sha256').update(data).digest('hex'),hash);
    memory??=instance.exports.memory.buffer.byteLength;
    assert.equal(instance.exports.memory.buffer.byteLength,memory,'scratch space does not grow with strip count');
  }
  const {width,height,left,top,space,hash}=cases[0];
  const rows=111,data=pixels(width*height,730);
  const rectangle={window:[2070,1810,side,rows],
    ink:band.ink.subarray(0,side*rows*4),underlay:band.underlay.subarray(0,side*rows*4)};
  composite(sprite,{width,height,data},1982,1768,left,top,rectangle,curve(space));
  assert.equal(createHash('sha256').update(data).digest('hex'),hash);
});
