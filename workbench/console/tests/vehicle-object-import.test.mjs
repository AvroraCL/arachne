import assert from 'node:assert/strict';
import test from 'node:test';
import {unpack,writer} from '../mesh-glb.mjs';
import {seamModel} from './mesh-seam-fixture.mjs';
import {independentMaterials} from '../public/vehicle-object-import.mjs';

test('fork shared slots per object without recoding UVs or images',async()=>{
  const {doc,bin}=unpack(seamModel());
  doc.nodes[0].extras={arachnePart:7};
  doc.nodes.push({mesh:1,extras:{arachnePart:11}});
  doc.scenes[0].nodes.push(1);
  const primitive=doc.meshes[0].primitives[0];
  doc.meshes.push({primitives:[primitive,primitive]});
  const original=new Blob([writer(doc,bin).finish()],{type:'model/gltf-binary'});
  const next=await independentMaterials(original);
  const result=unpack(Buffer.from(await next.arrayBuffer()));
  assert.deepEqual(result.bin,bin);
  assert.deepEqual(result.doc.nodes,doc.nodes);
  assert.deepEqual(result.doc.images,doc.images);
  assert.deepEqual(result.doc.accessors,doc.accessors);
  assert.equal(result.doc.materials.length,2);
  assert.notEqual(result.doc.materials[1].name,result.doc.materials[0].name);
  assert.deepEqual(result.doc.materials[1].pbrMetallicRoughness,doc.materials[0].pbrMetallicRoughness);
  assert.deepEqual(result.doc.meshes.map(m=>m.primitives.map(p=>p.material)),[[0],[1,1]]);
  assert.equal(await independentMaterials(next),next);
});
