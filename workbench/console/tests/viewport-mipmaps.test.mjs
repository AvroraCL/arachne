import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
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
