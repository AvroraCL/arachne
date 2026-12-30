import test from 'node:test';
import assert from 'node:assert/strict';
import {Group,Mesh,BoxGeometry,MeshStandardMaterial,Scene,PerspectiveCamera} from 'three';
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

test('independent opaque cohorts skip static matrices and update only moved instances',()=>{
  const scene=new Scene(),root=new Group(),g=new BoxGeometry();
  scene.add(root);
  for(const n of [1,2,3]){
    const material=new MeshStandardMaterial({transparent:n===1});
    for(let i=0;i<n;i++){const mesh=new Mesh(g,material);mesh.position.x=i+.1;root.add(mesh);}
  }
  const batches=instanceBatches(root);
  const attrs=()=>scene.children.slice(1).map(b=>b.instanceMatrix);
  const prev=batches.draw(scene,()=>{assert.ok(root.children[0].visible);return attrs();});
  assert.deepEqual(prev.map(a=>a.count),[2,3]);
  for(const a of prev)a.clearUpdateRanges();
  const versions=prev.map(a=>a.version);
  batches.draw(scene,()=>assert.deepEqual(attrs().map(a=>a.version),versions));
  root.children[4].position.y=7;
  batches.draw(scene,()=>{
    assert.equal(attrs()[0].version,versions[0]);
    assert.deepEqual(attrs()[1].updateRanges,[{start:16,count:16}]);
  });
  batches.dispose();
});

test('large batches cull offscreen instances, preserve shadow casters and follow camera changes',()=>{
  const root=new Group(),scene=new Scene(),g=new BoxGeometry(),mat=new MeshStandardMaterial();
  const camera=new PerspectiveCamera(60,1,0.1,50);
  scene.add(root);
  for(let i=0;i<100;i++){
    const m=new Mesh(g,mat);
    m.position.set(i<4?0:100,0,-5);
    root.add(m);
  }
  root.children[4].frustumCulled=false;
  const batches=instanceBatches(root);
  const count=()=>scene.children[1].count;
  assert.equal(batches.draw(scene,count,camera),5);
  camera.position.x=100;
  assert.equal(batches.draw(scene,count,camera),96);
  assert.throws(()=>batches.draw(scene,()=>{throw Error('stop');},camera),/stop/);
  assert.ok(root.children.every(m=>m.visible));
  for(const m of root.children)m.castShadow=true;
  assert.equal(batches.draw(scene,count,camera),100);
  batches.dispose();
});
