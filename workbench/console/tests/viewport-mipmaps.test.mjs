import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createMeshShading} from '../public/mesh-shading.mjs';
import {createMipPreview,validateChains,maxMipBytes} from '../public/viewport-mipmaps.mjs';

const slots=new Set(['body','turret']);
const level=(width,height=width)=>({width,height,rgba:new ArrayBuffer(width*height*4)});
const body=levels=>({slot:'body',levels});

test('validate every slot and mip before allocating textures',()=>{
  const first=level(5,3);
  assert.equal(validateChains([body([first,level(2,1),level(1)])],slots,64),72);
  for(const chains of [
    [],[body([])],[body([level(1),level(1)])],[body([level(8),level(3)])],
    [body([level(2)]),body([level(1)])],[{slot:'missing',levels:[first]}],
    [body([level(65)])],[body([{...first,width:2.5}])],[body([{...first,rgba:new ArrayBuffer(4)}])]
  ])assert.throws(()=>validateChains(chains,slots,64));
  const large=level(4096);
  assert.equal(validateChains([body([large]),{slot:'turret',levels:[large]}],slots,8192),maxMipBytes);
  assert.throws(()=>validateChains([body([large,level(2048)]),{slot:'turret',levels:[large]}],slots,8192));
});

test('oblique mip inspection respects hardware limits and explicit single levels',()=>{
  const preview=createMipPreview();
  const mesh=new THREE.Mesh(new THREE.PlaneGeometry(),new THREE.MeshBasicMaterial({name:'body'}));
  for(const [limit,count,expected] of [[16,3,8],[2,2,2],[0,2,1],[8,1,1]]){
    const levels=[level(4),level(2),level(1)].slice(0,count);
    preview.apply([body(levels)],slots,8,limit);
    preview.draw(mesh,()=>{
      const {map}=mesh.material;
      assert.equal(map.anisotropy,expected);
      assert.equal(map.mipmaps.length,count);
      assert.equal(map.generateMipmaps,false);
    });
  }
  preview.clear();mesh.geometry.dispose();mesh.material.dispose();
});

test('shared chains restore multi-material slots on errors and release exactly once',()=>{
  const preview=createMipPreview(),levels=[level(4),level(2)];
  const materials=['body','untouched','turret'].map(name=>new THREE.MeshBasicMaterial({name}));
  const mesh=new THREE.Mesh(new THREE.PlaneGeometry(),materials);
  preview.apply([body(levels),{slot:'turret',levels}],slots,8);
  let disposed=0;
  assert.throws(()=>preview.draw(mesh,()=>{
    const [a,b,c]=mesh.material;
    assert.equal(a,c);
    assert.equal(b,materials[1]);
    assert.equal(a.map.generateMipmaps,false);
    a.map.addEventListener('dispose',()=>disposed++);
    throw Error('interrupted');
  }),/interrupted/);
  assert.equal(mesh.material,materials);
  assert.throws(()=>preview.apply([body([])],slots,8));
  assert.equal(preview.active,true);
  preview.clear();preview.clear();
  assert.equal(disposed,1);
  assert.equal(preview.active,false);
  mesh.geometry.dispose();materials.forEach(m=>m.dispose());
});

test('mip overrides preserve subdivided geometry and UVs on matched and unmatched meshes',()=>{
  const root=new THREE.Group(),shading=createMeshShading(),preview=createMipPreview();
  const settings={0:{mode:'smooth',subdivision:1},1:{mode:'smooth',subdivision:1}};
  const meshes=['body','wheel'].map((name,i)=>{
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial({name}));
    mesh.userData.modelingObject=i;
    root.add(mesh);
    return mesh;
  });
  const originals=meshes.map(m=>({geometry:m.geometry,material:m.material}));
  const surfaces=shading.draw(root,settings,()=>meshes.map(m=>m.geometry));
  preview.apply([body([level(4),level(2)])],slots,8);
  shading.draw(root,settings,()=>preview.draw(root,()=>{
    meshes.forEach((mesh,i)=>{
      assert.ok(mesh.geometry.attributes.position.count>originals[i].geometry.attributes.position.count);
      assert.equal(mesh.geometry,surfaces[i]);
      assert.ok(mesh.geometry.attributes.uv);
      assert.equal(mesh.geometry.attributes.uv,surfaces[i].attributes.uv);
    });
    assert.notEqual(meshes[0].material,originals[0].material);
    assert.equal(meshes[1].material,originals[1].material);
  }));
  preview.clear();shading.clear();
  meshes.forEach((mesh,i)=>{
    assert.equal(mesh.geometry,originals[i].geometry);
    assert.equal(mesh.material,originals[i].material);
    mesh.geometry.dispose();mesh.material.dispose();
  });
});
