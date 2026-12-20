// Cross-check Rust against HAREKAZE-467's Chromove encoder, including transparent RGB.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {encodeDDS,checkDDS} from './chromove-dds-reference.mjs';

test('independent DDS planes preserve UV footprints, transparent RGB and rectangular mip tails',async()=>{
  const {instance:{exports:e}}=await WebAssembly.instantiate(await readFile(new URL('../public/chromove-dds.wasm',import.meta.url)));
  const ptr=e.begin_skin(32,true,false,true,false,0);
  const data=new Uint8Array(e.memory.buffer,ptr,32*32*15);
  for(let i=0;i<1024;i++)data.set([i%32,i>>5,120,11,22,0,33,44],i*15);
  assert.ok(e.push(0));
  assert.equal(e.resize_plane(0,32,20),0);
  assert.ok(e.resize_plane(0,32,8));
  assert.ok(e.resize_plane(1,4,16));
  for(const [plane,w,h] of [[0,32,8],[1,4,16]]){
    const expected=new Uint8Array(w*h*4);
    for(let i=0;i<w*h;i++)expected.set(plane?[233,211,11,33]:[i%32,(i>>5)*4+2,120,0],i*4);
    const p=e.finish(plane);
    assert.ok(p);
    assert.deepEqual(new Uint8Array(e.memory.buffer,p,e.byte_len()),encodeDDS(expected,w,h));
  }
});

test('native PBR to DDS agrees with Chromove for every mip, including flipped normal Y',async()=>{
  const wasm=await readFile(new URL('../public/chromove-dds.wasm',import.meta.url));
  const {instance:{exports:e}}=await WebAssembly.instantiate(wasm);
  const raw=Uint8Array.from({length:64*64*15},(_,i)=>(i*421+i*i*17)%256);
  for(const flip of [false,true]){
    const ptr=e.begin(64,true,flip);
    for(const row of [0,32]){
      new Uint8Array(e.memory.buffer,ptr,32*64*15).set(raw.subarray(row*64*15,(row+32)*64*15));
      assert.equal(e.push(row),1);
    }
    for(const material of [false,true]){
      const rgba=new Uint8Array(64*64*4);
      for(let i=0,j=0;i<raw.length;i+=15,j+=4)
        rgba.set(material?[255-raw[i+4],raw[i+6],raw[i+3],flip?255-raw[i+7]:raw[i+7]]:
          [raw[i],raw[i+1],raw[i+2],raw[i+13]],j);
      const bytes=new Uint8Array(e.memory.buffer,e.finish(material),e.byte_len());
      assert.deepEqual(bytes,encodeDDS(rgba,64,64));
      assert.equal(checkDDS(bytes,rgba,64,64),7);
      bytes[28]--;
      assert.throws(()=>checkDDS(bytes,rgba,64,64),/Mip/);
      bytes[28]++;
      bytes[128+3]^=1;
      assert.throws(()=>checkDDS(bytes,rgba,64,64,material?'_n':'_c'),material?/法线 Y/:/Alpha/);
      bytes[128+3]^=1;
      bytes[bytes.length-1]^=1;
      assert.throws(()=>checkDDS(bytes,rgba,64,64),/Mip/);
    }
  }
});

test('WT import inverse, colour alpha overrides and DXT5 mip tails',async()=>{
  const {instance:{exports:e}}=await WebAssembly.instantiate(await readFile(new URL('../public/chromove-dds.wasm',import.meta.url)));
  const {checkSupplement}=await import('../public/chromove-wt-plan.mjs');
  // wt-assets splits N=(183,164,117,151) into X=151, Y=91, rough=72 and metal=117.
  for(const compressed of [false,true])for(const alpha of [0,1,2]){
    const ptr=e.begin_skin(32,true,false,true,compressed,alpha);
    const input=new Uint8Array(e.memory.buffer,ptr,32*32*15);
    for(let i=0;i<input.length;i+=15)input.set([8,63,185,117,72,0,151,91,247,0,0,0,0,45,255],i);
    assert.equal(e.push(0),1);
    for(const material of [false,true]){
      const start=e.finish(material);
      assert.notEqual(start,0);
      const bytes=new Uint8Array(e.memory.buffer,start,e.byte_len());
      checkSupplement(bytes);
      const expected=material?[117,164,183,151]:[185,63,8,[45,0,255][alpha]];
      if(!compressed){
        assert.deepEqual([...bytes.slice(128,132)],expected);
        assert.deepEqual([...bytes.slice(-4)],expected);
      }else{
        assert.equal(new TextDecoder().decode(bytes.slice(84,88)),'DXT5');
        assert.equal(bytes.length,128+16*(64+16+4+1+1+1));
        assert.throws(()=>checkSupplement(bytes.subarray(0,-1)));
        for(let k=128;k<bytes.length;k+=16){
          const a=bytes[k],b=bytes[k+1],idx=bytes[k+2]&7;
          const ramp=[a,b];
          const steps=a>b?7:5;
          for(let j=1;j<steps;j++)ramp.push(Math.floor(((steps-j)*a+j*b)/steps));
          ramp.push(0,255);
          assert.ok(Math.abs(ramp[idx]-expected[3])<=1);
          // Independently decode the first BC3 colour index in each block.
          const rgb565=offset=>{
            const p=bytes[offset]|(bytes[offset+1]<<8);
            return [(p&31)*255/31,((p>>5)&63)*255/63,(p>>11)*255/31];
          };
          const left=rgb565(k+8),right=rgb565(k+10);
          const weight=[0,1,1/3,2/3][bytes[k+12]&3];
          for(let c=0;c<3;c++){
            const decoded=left[c]*(1-weight)+right[c]*weight;
            assert.ok(Math.abs(decoded-expected[c])<=5);
          }
        }
      }
    }
  }
});
