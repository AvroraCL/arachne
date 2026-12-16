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

import {vehicleTextureSources} from '../public/vehicle-texture-source.mjs';

test('WT import keeps explicit keys across aliases, split materials and reload without guessing N',async()=>{
  const {doc,bin}=unpack(seamModel());
  doc.asset.generator='Arachne wt-assets / wt-unpack';
  doc.images=['wall_c','different_n_normal','different_n_metal_rough'].map(name=>({name}));
  doc.textures=doc.images.map((_,source)=>({source}));
  doc.materials=[{name:'Alias',extras:{arachneTexture:{key:'wall_c'}},normalTexture:{index:1},
    pbrMetallicRoughness:{baseColorTexture:{index:0},metallicRoughnessTexture:{index:2}}}];
  for(const mesh of doc.meshes)for(const p of mesh.primitives)p.material=0;
  doc.nodes=[0,1].map(arachnePart=>({mesh:arachnePart,extras:{arachnePart}}));
  doc.meshes=[doc.meshes[0],structuredClone(doc.meshes[0])];
  const source=new Blob([writer(doc,bin).finish()]);
  for(const split of [true,false]){
    const blob=await independentMaterials(source,split);
    const saved=unpack(Buffer.from(await blob.arrayBuffer())).doc;
    assert.equal(saved.materials.length,split?2:1);
    for(const mat of saved.materials){
      assert.equal(mat.extras.arachneTexture.normalKey,'different_n');
      const info=vehicleTextureSources(saved).get(mat.name);
      assert.equal(info.colorFrom,'wall_c');assert.equal(info.normalFrom,'different_n');
      assert.equal(info.normalLoaded,true);
    }
  }
  doc.images[2].name='unrelated_metal_rough';
  assert.equal(vehicleTextureSources(doc).get('Alias').normalFrom,'');
  delete doc.asset.generator;
  assert.equal(vehicleTextureSources(doc).size,0);
});
