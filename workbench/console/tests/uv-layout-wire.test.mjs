import assert from 'node:assert/strict';
import test from 'node:test';
import {sendMeshPreview} from '../mesh-wire.mjs';
import {writer,unpack} from '../mesh-glb.mjs';
import {readUVLayout} from '../mesh-uv.mjs';
import {decodeMesh,meshMime} from '../public/mesh-wire.mjs';
import {uvTopology,uvWireTopology,uvSeamPartners} from '../public/uv-topology.mjs';
import {wireSignature} from '../public/uv-drawing-reference.mjs';
import {uvMeshColumns} from '../public/uv-selection-geometry.mjs';

function fixture(){
  const primitives=[];
  const doc={asset:{version:'2.0'},accessors:[],bufferViews:[],buffers:[{}],nodes:[{mesh:0,name:'右护板'}],
    materials:[{name:'Slot'}],meshes:[{primitives}],scenes:[{nodes:[0]}],scene:0};
  const w=writer(doc,Buffer.alloc(0));
  const upper=w.attribute([0,0,0, 1,0,0, 1,1,0, 0,1,0],'VEC3',5126);
  const lower=w.attribute([0,0,0, 1,1,0, 0,1,0],'VEC3',5126,{arachneVertexGroups:[7,9,3]});
  const add=(POSITION,values,patch)=>{
    const tex=w.attribute(values,'VEC2',5126);
    primitives.push({material:0,attributes:{POSITION,TEXCOORD_0:tex,TEXCOORD_1:tex},...patch});
  };
  add(upper,[0,1, 1.125,0, 0,-1, 1,1],{indices:w.attribute([0,1,2,1,3,2],'SCALAR',5123),
    extras:{arachneFaceGroups:[24,24]}});
  add(lower,[0,.75, 1.2,-.6, .3,1]);
  return unpack(w.finish());
}
function packet(result){
  const chunks=[];
  sendMeshPreview({writeHead(code,h){assert.equal(h['Content-Type'],meshMime);},
    write:c=>chunks.push(c),end(){}},result);
  return Uint8Array.from(Buffer.concat(chunks)).buffer;
}

test('editable UV AMP1 preserves JSON shape, implicit indices, logical vertex groups and seam links',()=>{
  const file=fixture(),input=readUVLayout(file,'Slot',1);
  const payload=packet(readUVLayout(file,'Slot',1,'uvLayout32'));
  const decoded=decodeMesh(payload);
  assert.deepEqual(JSON.parse(JSON.stringify(decoded)),JSON.parse(JSON.stringify(input)));
  assert.deepEqual(uvSeamPartners(uvTopology(decoded.layout)),uvSeamPartners(uvTopology(input.layout)));
});

test('drawing AMP1 omits editing columns but keeps polygon boundaries and exact pin and wire keys',async()=>{
  const file=fixture(),input=readUVLayout(file,'Slot',1);
  const body=packet(readUVLayout(file,'Slot',1,'uvGuide32'));
  const decoded=decodeMesh(body);
  assert.equal(decoded.pinTopology,input.pinTopology);
  assert.equal(decoded.layout[0].corners.buffer,body);
  assert.equal(decoded.layout[0].indices,undefined);
  const read=uvWireTopology(decoded.layout),edit=uvTopology(input.layout);
  assert.equal(await wireSignature(edit,edit.edges),await wireSignature(read,read.edges));
});

test('normalized UV and nonstandard groups preserve the old full-precision JSON route',()=>{
  const file=fixture(),attributes=file.doc.meshes[0].primitives[1].attributes;
  const tex=file.doc.accessors[attributes.TEXCOORD_1];
  tex.componentType=5123;tex.normalized=true;
  assert.deepEqual(readUVLayout(file,'Slot',1,'uvLayout32'),readUVLayout(file,'Slot',1));
  assert.deepEqual(readUVLayout(file,'Slot',0,'uvGuide32'),readUVLayout(file,'Slot',0));
  const grouped=fixture();
  grouped.doc.meshes[0].primitives[0].extras.arachneFaceGroups=[-91,-91];
  assert.deepEqual(readUVLayout(grouped,'Slot',1,'uvLayout32'),readUVLayout(grouped,'Slot',1));
});

test('native layout rejects out-of-range corners and non-finite input before publishing columns',()=>{
  const points=[0,0,0,1,0,0,1,1,0],uv=[0,0,1,0,1,1];
  assert.throws(()=>uvMeshColumns(points,uv,[0,1,3]),/顶点索引/);
  uv[1]=NaN;
  assert.throws(()=>uvMeshColumns(points,uv,[0,1,2]),/顶点索引/);
});

test('reject partial or mismatched UV columns instead of silently shifting later primitives',()=>{
  const v=()=>readUVLayout(fixture(),'Slot',1,'uvLayout32');
  assert.throws(()=>decodeMesh(packet(v()).slice(0,-4)),/预览数据不完整/);
  for(const patch of [{uvs:new Float32Array([0,1,NaN,2])},{faces:new Uint32Array(1)},
    {indices:new Uint32Array([0,1,2,1,4,2])},{corners:new Uint32Array([0,1,2,1,3,12])},
    {islands:new Uint32Array(3)}]){
    const data=v();
    Object.assign(data.parts[0],patch);
    assert.throws(()=>decodeMesh(packet(data)),/预览数据不完整/);
  }
});
