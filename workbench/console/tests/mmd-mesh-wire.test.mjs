import assert from 'node:assert/strict';
import test from 'node:test';
import {sendMeshPreview} from '../mesh-wire.mjs';
import {decodeMesh} from '../public/mesh-wire.mjs';

function packet(...changes){
  const parts=changes.map(patch=>({
    encoding:'mmd32',name:'表情',
    positions:Float32Array.of(0,0,0,1,0,0,0,1,0),
    normals:Float32Array.of(0,0,1,0,0,1,0,0,1),
    uvs:Float32Array.of(0,0,1,0,0,1),indices:Uint32Array.of(0,2,1),
    factors:Float32Array.of(1,0,2,.5,3,1),...patch
  }));
  const chunks=[];
  sendMeshPreview({writeHead(){},write:b=>chunks.push(b),end(){}},{parts});
  return Uint8Array.from(Buffer.concat(chunks)).buffer;
}

test('AMP1 MMD parts preserve winding, UV and per-vertex edge and face factors',()=>{
  const wire=packet({},{name:'衣物'}),{parts}=decodeMesh(wire);
  assert.deepEqual(parts.map(p=>p.name),['表情','衣物']);
  assert.equal(parts[0].positions.buffer,wire);
  assert.deepEqual(parts[1].indices,Uint32Array.of(0,2,1));
  assert.deepEqual(parts[1].uvs,Float32Array.of(0,0,1,0,0,1));
  assert.deepEqual(parts[1].factors,Float32Array.of(1,0,2,.5,3,1));
});

test('AMP1 rejects mixed layouts, partial or invalid MMD columns',()=>{
  for(const input of [
    packet({}).slice(0,-1),packet({factors:new Float32Array(4)}),
    packet({indices:Uint32Array.of(0,1,3)}),packet({uvs:Float32Array.of(0,0,0,0,NaN,1)}),
    packet({},{encoding:'binary32',affected:new Uint32Array()})
  ])assert.throws(()=>decodeMesh(input),/网格预览数据不完整/);
});
