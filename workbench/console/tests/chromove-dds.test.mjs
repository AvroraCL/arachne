// Cross-check Rust against HAREKAZE-467's Chromove encoder, including transparent RGB.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {encodeDDS,checkDDS} from './chromove-dds-reference.mjs';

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
