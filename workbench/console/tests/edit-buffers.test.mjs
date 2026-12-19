import test from 'node:test';
import assert from 'node:assert/strict';
import {Vector2,Vector3} from 'three';
import {encodeMesh,unpack,writer,rows,accessorRange} from '../mesh-glb.mjs';
import {editVertexIds} from '../public/uv-selection-geometry.mjs';

test('edit identities preserve first indices, signed zero, and sub-float differences',()=>{
  assert.deepEqual([...editVertexIds([0,1,2, -0,1,2, 0,1+Number.EPSILON,2])],[0,0,2]);
  assert.throws(()=>editVertexIds([0,NaN,0]),/无效/);
});

test('interleaved normalized UVs match the paged accessor decoder',()=>{
  const bin=Buffer.from([0,255,128,0,16,20]);
  const doc={accessors:[{type:'VEC2',componentType:5121,count:2,normalized:true,bufferView:0}],
    bufferViews:[{buffer:0,byteOffset:1,byteStride:3}]};
  assert.deepEqual([...accessorRange(doc,0,'VEC2',bin.length).flatValues(bin)],rows({doc,bin},0,'VEC2').flat());
});

test('packed triangles match original polygon encoding across a partial final batch',()=>{
  const faces=new Map();
  for(let i=0;i<2051;i++)faces.set(i,[[0,0],[1,0],[0,1]].map(([x,y],id)=>({
    id:i*3+id,p:new Vector3(x,y,i/32+x*0.1),uv:new Vector2(x,y),n:id===1?new Vector3(0,1,0):null
  })));
  function pack(){
    const doc={buffers:[{}],bufferViews:[],accessors:[]};
    const out=writer(doc,Buffer.alloc(0));
    doc.meshes=[{primitives:[encodeMesh({faces},out)]}];
    return out.finish();
  }
  const fast=pack();
  assert.equal(unpack(fast).doc.accessors[0].count,6153);
  for(const face of faces.values())face.sourceTriangles=[[0,1,2]];
  assert.ok(fast.equals(pack()));
  for(const face of faces.values())delete face.sourceTriangles;
  faces.get(2050)[0].p.copy(faces.get(2050)[1].p);
  assert.throws(pack,/退化面/);
});
