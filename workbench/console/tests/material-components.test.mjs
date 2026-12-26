import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {componentSurface,materialToolSurfaces} from '../public/material-components.mjs';

function panel(id,x,uvX=0,uvY=.125){
  const geometry=new THREE.BufferGeometry();
  // Duplicated vertices at a UV seam. Separate objects can coincide exactly.
  geometry.setAttribute('position',new THREE.Float32BufferAttribute([
    x,0,0,x+1,0,0,x,1,0, x+1,0,0,x+1,1,0,x,1,0
  ],3));
  geometry.setAttribute('uv',new THREE.Float32BufferAttribute([
    uvX,uvY,uvX+.25,uvY,uvX,uvY+.25,uvX+.25,uvY,uvX+.25,uvY+.25,uvX,uvY+.25
  ],2));
  const mesh=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial());
  mesh.material.name='metal';
  return {mesh,id,slot:'metal',materials:[mesh.material]};
}
function hit(model,p,faceIndex=0){return model.pick({mesh:p.mesh,faceIndex});}

test('modeling preview picks visible clone faces with source slot and owner identities',()=>{
  const source=new THREE.Group(),preview=new THREE.Group(),a=panel(7,0);
  source.visible=false;source.userData.modelingObject=7;source.name='panel';source.add(a.mesh);
  const clone=new THREE.Mesh(a.mesh.geometry,new THREE.MeshBasicMaterial());
  clone.userData.original=a.mesh;preview.add(clone);preview.position.x=3;
  const {objects,surfaces,bounds}=materialToolSurfaces(preview,'metal',true,{panel:'Panel A'});
  assert.equal(objects.get(7),'Panel A');
  assert.equal(bounds.min.x,3);
  const model=componentSurface(surfaces);
  assert.equal(hit(model,a),undefined);
  const key=hit(model,{mesh:clone});
  assert.equal(model.parts.get(key).id,7);
  assert.equal(model.positions(new Set([key]))[0],3);
  assert.equal(materialToolSurfaces(source,'metal',true).surfaces[0].mesh,a.mesh);
});

test('material components bridge UV splits, respect object and point boundaries, and match within scope',()=>{
  const a=panel(5,0),b=panel(5,2,.5),c=panel(6,0,.75),d=panel(5,1,.25);
  a.mesh.geometry.attributes.uv.setXY(3,.3,.1);
  d.mesh.position.y=1;
  const model=componentSurface([a,b,c,d]);
  assert.equal(model.parts.size,4);
  const id=hit(model,a);
  assert.equal(id,hit(model,a,1));
  assert.notEqual(id,hit(model,c));
  assert.equal(model.similar(id,false).length,3);
  assert.equal(model.similar(id,true).length,4);
  assert.equal(model.positions(new Set([id])).length,18);
  assert.equal(model.pick(null),undefined);
});

test('indexed geometry respects material groups and ignores clicks on other slots',()=>{
  const p=panel(9,0);
  const g=p.mesh.geometry;
  g.setIndex([0,1,2,3,4,5]);
  g.addGroup(0,3,1);g.addGroup(3,3,0);
  p.mesh.material=p.materials=[p.mesh.material,new THREE.MeshBasicMaterial({name:'glass'})];
  const model=componentSurface([p]);
  assert.equal(hit(model,p,0),undefined);
  assert.equal(model.parts.get(hit(model,p,1)).count,1);
});

test('UV masks preserve top-down non-square coordinates and pad only empty space',()=>{
  const a=panel(2,0,.25),b=panel(2,4,.5);
  const model=componentSurface([a,b]);
  const selected=new Set([hit(model,a)]);
  const options={width:64,height:32,padding:3};
  const {pixels,covered,shared}=model.mask(selected,options);
  assert.equal(covered,128);assert.equal(shared,0);
  assert.equal(pixels[6*64+18],0);
  assert.equal(pixels[6*64+13],0);
  assert.equal(pixels[6*64+12],255);
  assert.equal(pixels[6*64+32],255);
  assert.equal(pixels[14*64+18],0);
  assert.equal(pixels[15*64+18],255);
  assert.equal(model.mask(selected,{...options,padding:0}).pixels[12*64+18],255);
  assert.equal(pixels[26*64+18],255);
  assert.equal(model.mask(selected,{...options,exclude:false}).pixels[6*64+18],255);
});

test('a protected surface wins shared UV, inclusion cannot leak to the unselected copy',()=>{
  const a=panel(2,0),b=panel(2,4);
  const model=componentSurface([a,b]);
  const sel=new Set([hit(model,a)]),opts={width:32,height:32};
  const block=model.mask(sel,opts);
  assert.equal(block.shared,64);
  assert.equal(block.pixels[7*32+4],0);
  assert.equal(model.mask(sel,{...opts,exclude:false}).covered,0);
  sel.add(hit(model,b));
  assert.equal(model.mask(sel,{...opts,exclude:false}).covered,64);
  assert.throws(()=>componentSurface([panel(2,4,.8)]),/越界/);
});
