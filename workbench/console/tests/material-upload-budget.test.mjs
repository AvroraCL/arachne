import assert from 'node:assert/strict';
import test from 'node:test';
import {capacity,planFileUpload} from '../public/uv-selection-geometry.mjs';

const mib=1024**2;
const options=()=>planFileUpload({operation:'materialOptions',contentType:'multipart/form-data; boundary=material',revision:'1'});
const files=(images,layered=false)=>planFileUpload({operation:'materialFiles',images,layered});
const image=(bytes,format='png')=>({bytes,name:'Mask.1001.'+format});

test('8K upload admission handles native PNG and 32-bit TGA while rejecting oversized maps',()=>{
  const color8=(8192*8192*4+16*mib),color16=(8192*8192*8+16*mib);
  for(const ext of ['jpg','jpeg','webp','tga','PNG']){
    const n=ext==='PNG'?color16:color8;
    const [entry]=files([image(n,ext)]);
    assert.equal(entry.name,'Mask.1001.'+ext);
    assert.throws(()=>files([image(n+1,ext)]),{status:413,message:/单张/});
  }
  assert.equal(files([image(color8),image(color8),image(color8)],true).length,3);
  assert.throws(()=>files([image(0)]),{status:400});
  assert.throws(()=>files([image(512,'exe')]),{status:400});
});

test('one streaming request includes multipart framing and preserves edit-count constraints',()=>{
  const {maxBytes,fileLimit}=options();
  const limit=Math.min(2047,Math.max(1024,Math.floor(capacity.memoryMiB/4)))*mib;
  assert.ok(maxBytes>limit&&maxBytes<2**31);
  assert.equal(fileLimit,16);
  const onePage=Array(16).fill(image(limit/16));
  assert.equal(files(onePage).length,16);
  assert.throws(()=>files([...onePage,image(1)],true),{status:413,message:/整批/});
  assert.throws(()=>files(Array(17).fill(image(1))),{status:400});
  assert.equal(files(Array(384).fill(image(1024)),true).length,384);
  assert.throws(()=>files(Array(385).fill(image(1024)),true),{status:400});
});
