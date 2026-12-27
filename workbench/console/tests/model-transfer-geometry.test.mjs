import {test} from 'node:test';
import assert from 'node:assert/strict';
import {transferSource} from '../public/model-transfer-geometry.mjs';

function sample(change=()=>{}){
  const data=Buffer.alloc(56);
  new Float32Array(data.buffer,data.byteOffset,12).set([0,0,1,9, 0,1,0,9, 1,0,0,9]);
  new Uint16Array(data.buffer,data.byteOffset+48,3).set([0,2,1]);
  const doc={nodes:[{mesh:0}],meshes:[{primitives:[{indices:1,attributes:{POSITION:0}}]}],
    buffers:[{byteLength:data.length}],bufferViews:[{buffer:0,byteLength:48,byteStride:16},{buffer:0,byteOffset:48,byteLength:6}],
    accessors:[{bufferView:0,type:'VEC3',componentType:5126,count:3},{bufferView:1,type:'SCALAR',componentType:5123,count:3}]};
  change(doc,data);
  const json=JSON.stringify(doc),length=Math.ceil(json.length/4)*4;
  return new Blob([new Uint32Array([0x46546c67,2,length+28+data.length,length,0x4e4f534a]),json.padEnd(length),
    new Uint32Array([data.length,0x004e4942]),data]);
}

test('transfer inspection reads just the selected positions and index order',async()=>{
  const read=await transferSource(sample());
  const geometry=await read(0,0);
  assert.deepEqual([...geometry.attributes.position.array],[0,0,1,0,1,0,1,0,0]);
  assert.deepEqual([...geometry.index.array],[0,2,1]);
  geometry.dispose();
  await assert.rejects(read(0,1),/GLB/);
  await assert.rejects(read(0,0,AbortSignal.abort()),{name:'AbortError'});
});

test('transfer inspection rejects malformed files, external buffers and invalid triangles',async()=>{
  await assert.rejects(transferSource(new Blob(['bad'])),/GLB/);
  await assert.rejects(transferSource(sample(doc=>doc.buffers[0].uri='external.bin')),/GLB/);
  for(const change of [
    doc=>doc.accessors[0].count=1e9,
    doc=>doc.bufferViews[1].byteOffset=-1,
    doc=>doc.accessors[1].count=2,
    (_,bytes)=>bytes.writeUInt16LE(3,48),
    (_,bytes)=>bytes.writeFloatLE(NaN,0)
  ]){
    const read=await transferSource(sample(change));
    await assert.rejects(read(0,0),/GLB/);
  }
});

test('framing excludes positions used only by another primitive',async()=>{
  const read=await transferSource(sample((doc,data)=>{
    doc.bufferViews[0].byteStride=12;
    doc.accessors[0].count=4;
    new Float32Array(data.buffer,data.byteOffset,12).set([0,0,1, 0,1,0, 1,0,0, 500,100,200]);
  }));
  const geometry=await read(0,0);
  assert.deepEqual(geometry.boundingSphere.center.toArray(),[.5,.5,.5]);
  assert.ok(geometry.boundingSphere.radius<=1);
  geometry.dispose();
});
