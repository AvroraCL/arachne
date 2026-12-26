import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,Mesh,BoxGeometry,MeshStandardMaterial,Scene} from 'three';
import {instanceBatches} from '../public/viewport-instances.mjs';

test('raster batches preserve picking and restore the scene even after draw failure',()=>{
  const root=new Group(),scene=new Scene(),g=new BoxGeometry(),mat=new MeshStandardMaterial();
  scene.add(root);root.position.x=3;
  for(let i=0;i<5;i++){const m=new Mesh(g,mat);m.position.x=i;root.add(m);}
  const [a,b,c,d,e]=root.children;
  c.visible=false;d.scale.x=-1;
  const batch=instanceBatches(root);
  e.geometry=g.clone();
  assert.throws(()=>batch.draw(scene,()=>{
    const proxy=scene.children[1];
    assert.equal(proxy.count,2);assert.equal(proxy.instanceMatrix.array[28],4);
    assert.deepEqual(root.children.map(m=>m.visible),[false,false,false,true,true]);
    throw Error('interrupted');
  }),/interrupted/);
  assert.deepEqual(scene.children,[root]);assert.ok(a.visible&&b.visible&&!c.visible);
  mat.transparent=true;
  batch.draw(scene,()=>assert.equal(scene.children.length,1));
  batch.dispose();
});
