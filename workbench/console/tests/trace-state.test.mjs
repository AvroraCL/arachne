import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {traceMaterialRevisions} from '../public/trace-material-state.mjs';
import {traceGeometryRevisions} from '../public/trace-geometry-state.mjs';

test('trace material changes follow uniforms and texture transforms without reading user data or pixels',()=>{
  const material=new T.MeshPhysicalMaterial();
  const texture=new T.Texture();
  texture.source.data={get data(){assert.fail('image readback');}};
  material.normalMap=texture;
  material.userData.cache={get value(){assert.fail('serializing user data');}};
  const stamp=traceMaterialRevisions();
  let last=stamp(material);
  for(const edit of [
    ()=>material.normalScale.y=-1,
    ()=>material.color.r=.282,
    ()=>material.emissive.b=.1,
    ()=>material.opacity=.9,
    ()=>material.transmission=.9,
    ()=>material.userData.arachneGlass=true,
    ()=>material.anisotropyRotation=.9,
    ()=>texture.offset.x=.1,
    ()=>texture.repeat.y=2,
    ()=>texture.rotation=.5,
    ()=>texture.matrixAutoUpdate=false,
    ()=>texture.matrix.elements[7]+=.1,
    ()=>texture.source.needsUpdate=true,
    ()=>material.normalMap=null
  ]){
    assert.equal(stamp(material),last);
    edit();
    const next=stamp(material);
    assert.notEqual(next,last);
    last=next;
  }
  material.name='unrelated editor change';
  assert.equal(stamp(material),last);
});

test('trace geometry retains ordinary refits but rejects replaced buffers with identical versions',()=>{
  const mesh=new T.Mesh(new T.PlaneGeometry());
  const surfaces=new WeakMap([[mesh,{}]]);
  const stamp=traceGeometryRevisions(surfaces);
  let last=stamp(mesh);
  for(const attribute of [mesh.geometry.index,...Object.values(mesh.geometry.attributes)]){
    assert.equal(stamp(mesh),last);
    attribute.needsUpdate=true;
    const next=stamp(mesh);
    assert.notEqual(next,last);
    last=next;
  }
  assert.ok(surfaces.has(mesh));
  const current=mesh.geometry.attributes.uv,replaced=current.clone();
  replaced.version=current.version;
  mesh.geometry.setAttribute('uv',replaced);
  assert.notEqual(stamp(mesh),last);
  assert.equal(surfaces.has(mesh),false);
});
