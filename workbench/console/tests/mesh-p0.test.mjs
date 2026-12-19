import test from 'node:test';
import assert from 'node:assert/strict';
import {writer,unpack,loadPart} from '../mesh-glb.mjs';
import {inspectObject} from '../mesh-inspection.mjs';
import {evaluateMesh} from '../hard-surface.mjs';

function fixture(points,slots){
  const doc={asset:{version:'2.0'},accessors:[],bufferViews:[],buffers:[{}],nodes:[{mesh:0}],materials:slots.map((_,i)=>({name:'slot'+i})),meshes:[],scenes:[{nodes:[0]}],scene:0};
  const w=writer(doc,Buffer.alloc(0));
  const attributes={POSITION:w.attribute(points.flat(),'VEC3',5126),
    NORMAL:w.attribute(points.flatMap(()=>[0,0,1]),'VEC3',5126),
    TEXCOORD_0:w.attribute(points.flatMap(([x,y])=>[x/10,y/10]),'VEC2',5126)};
  doc.meshes.push({primitives:slots.map((indices,material)=>({attributes,material,indices:w.attribute(indices,'SCALAR',5125)}))});
  return w.finish();
}
const edit=(bytes,op,extra)=>evaluateMesh(bytes,{operation:{node:0,primitive:0,...op},...extra});
test('diagnostics locate original rows, cleanup leaves other materials and reversed faces intact',async()=>{
  const b=fixture([[0,0,0],[1,0,0],[1,1,0],[2,0,0]],[[0,1,2,1,2,0,0,0,1,2,1,0],[0,1,2]]);
  assert.deepEqual(inspectObject(b,0,'degenerate').parts,[{primitive:0,selected:[2]}]);
  assert.deepEqual(inspectObject(b,0,'isolated').parts.map(p=>p.selected),[[3],[3]]);
  const r=await edit(b,{type:'cleanTopology'});
  const report=inspectObject(r.bytes,0);
  assert.equal(report.triangles,3);
  assert.equal(report.degenerate+report.isolated,0);
  assert.equal(loadPart(unpack(r.bytes),0,1).faces.size,1);
});

import {decodeMesh} from '../public/mesh-wire.mjs';
import {sendMeshPreview} from '../mesh-wire.mjs';
test('binary preview preserves indexed GLB seams, normals, selection and triangle order',async()=>{
  const b=fixture([[0,0,0],[1,0,0],[1,1,0],[0,1,0]],[[0,1,2,0,2,3]]);
  for(const type of ['mirror','array']){
    const op={type,axis:'X',mm:123,count:3};
    const preview=async previewEncoding=>(await edit(b,op,{preview:true,previewEncoding})).visibleParts[0].packed;
    const legacy=await preview('indexed32'),raw=await preview('binary32');
    const chunks=[];
    sendMeshPreview({writeHead(){},write:c=>chunks.push(c),end(){}},{parts:[{...raw,materialName:'机身'}]});
    const packet=Uint8Array.from(Buffer.concat(chunks)).buffer;
    assert.throws(()=>decodeMesh(packet.slice(0,-1)));
    const [r]=decodeMesh(packet).parts;
    const decode=(name,Type)=>new Type(Uint8Array.from(Buffer.from(legacy[name],'base64')).buffer);
    assert.deepEqual(r.affected,decode('affected',Uint32Array));
    assert.equal(r.positions.buffer,packet);
    for(const key of ['positions','normals','uvs']){
      const d=key==='uvs'?2:3,expand=(a,idx)=>Array.from(idx).flatMap(i=>Array.from(a.subarray(i*d,(i+1)*d)));
      assert.deepEqual(expand(r[key],r.indices),expand(decode(key,Float32Array),decode('indices',Uint32Array)));
    }
  }
});

test('one opening spans two materials, fills and grid patches preserve both slots',async()=>{
  const b=fixture([[0,0,0],[1,0,0],[1,1,0],[0,1,0],[.5,.5,1]],[[0,1,4,1,2,4],[2,3,4,3,0,4]]);
  const parts=[[0,1,1,2],[2,3,3,0]].map((selected,primitive)=>({primitive,selected}));
  for(const op of [{type:'fillEdges',parts},{type:'fillVertices',parts},
    {type:'gridFill',edge:parts[0].selected,targets:parts.map(({primitive,selected})=>({node:0,primitive,edge:selected}))}]){
    const {bytes}=await edit(b,op);
    const report=inspectObject(bytes,0);
    assert.equal(report.boundary+report.nonManifold+report.winding,0);
    assert.equal(report.triangles,6);
    assert.deepEqual(unpack(bytes).doc.meshes[0].primitives.map(p=>p.material),[0,1]);
  }
});
test('bridge two separate material loops and retain both caps',async()=>{
  const b=fixture([[0,0,0],[1,0,0],[0,1,0],[0,0,1],[1,0,1],[0,1,1]],[[2,1,0],[3,4,5]]);
  const parts=[[0,1,1,2,2,0],[3,4,4,5,5,3]].map((selected,primitive)=>({primitive,selected}));
  const {bytes}=await edit(b,{type:'bridgeEdges',parts});
  const a=inspectObject(bytes,0);
  assert.equal(a.triangles,8);
  assert.equal(a.boundary+a.winding+a.nonManifold,0);
});
