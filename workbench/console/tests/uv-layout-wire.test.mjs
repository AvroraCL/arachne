import assert from 'node:assert/strict';
import test from 'node:test';
import {sendMeshPreview} from '../mesh-wire.mjs';
import {packedUVLayout} from '../uv-layout-wire.mjs';
import {decodeMesh,meshMime} from '../public/mesh-wire.mjs';
import {uvTopology,uvWireTopology,uvSeamPartners} from '../public/uv-topology.mjs';
import {wireSignature} from '../public/uv-drawing-reference.mjs';

const fixture=()=>({
  pinTopology:'9'.repeat(64),sets:[0,1],set:1,
  layout:[0,1].map(i=>({node:1,primitive:i,name:'右护板',vertices:[[0,1],[1.125,0],[0,-1],[1,1]],
    corners:[0,1,2,1,3,2],indices:[0,1,2,1,3,2],aliases:[0,1,2,3],islands:[7,7],...i?{faces:[24,24]}:{}}))
});
function packet(result){
  const chunks=[];
  sendMeshPreview({writeHead(code,h){assert.equal(h['Content-Type'],meshMime);},
    write:c=>chunks.push(c),end(){}},result);
  return Uint8Array.from(Buffer.concat(chunks)).buffer;
}

test('editable UV AMP1 preserves the JSON shape, selections and aliased seam links',()=>{
  const input=fixture(),payload=packet(packedUVLayout(input,'uvLayout32'));
  const decoded=decodeMesh(payload);
  assert.deepEqual(JSON.parse(JSON.stringify(decoded)),input);
  assert.deepEqual(uvSeamPartners(uvTopology(decoded.layout)),uvSeamPartners(uvTopology(input.layout)));
});

test('drawing AMP1 omits editing columns but keeps polygon boundaries and exact pin and wire keys',async()=>{
  const input=fixture();
  const body=packet(packedUVLayout(input,'uvGuide32'));
  const decoded=decodeMesh(body);
  assert.equal(decoded.pinTopology,input.pinTopology);
  assert.equal(decoded.layout[0].corners.buffer,body);
  assert.equal(decoded.layout[0].indices,undefined);
  const read=uvWireTopology(decoded.layout),edit=uvTopology(input.layout);
  assert.equal(await wireSignature(edit,edit.edges),await wireSignature(read,read.edges));
});

test('old clients and data outside the lossless binary domain retain the complete JSON route',()=>{
  const original=fixture();
  assert.equal(packedUVLayout(original),original);
  for(const patch of [
    {vertices:[[1/3,0],[0,0],[.1,.25],[1,-1]]},
    {aliases:[0,1,2,4294967296]},
    {faces:[-1,3]}
  ]){
    const v=fixture();
    Object.assign(v.layout[1],patch);
    assert.equal(packedUVLayout(v,'uvLayout32'),v);
  }
});

test('reject partial or mismatched UV columns instead of silently shifting later primitives',()=>{
  const v=()=>packedUVLayout(fixture(),'uvLayout32');
  assert.throws(()=>decodeMesh(packet(v()).slice(0,-4)),/预览数据不完整/);
  for(const patch of [{uvs:new Float32Array([0,1,NaN,2])},{faces:new Uint32Array(1)},
    {indices:new Uint32Array([0,1,2,1,4,2])},{corners:new Uint32Array([0,1,2,1,3,12])},
    {islands:new Uint32Array(3)}]){
    const data=v();
    Object.assign(data.parts[1],patch);
    assert.throws(()=>decodeMesh(packet(data)),/预览数据不完整/);
  }
});
