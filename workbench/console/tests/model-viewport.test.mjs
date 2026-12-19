import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {viewportEdges,viewportLod} from '../public/uv-selection-geometry.mjs';

test('undirected highlight edges are shared, even with reversed or repeated faces',()=>{
  const index=new Uint32Array([0,1,2,2,1,3,2,1,0]);
  assert.deepEqual([...viewportEdges(index,4)],[0,1,0,2,1,2,1,3,2,3]);
  assert.deepEqual([...viewportEdges(index,4,[0,2])],[0,1,0,2,1,2]);
  assert.throws(()=>viewportEdges(index,3));
  assert.throws(()=>viewportEdges(index,4,[3]));
});

test('navigation leaves source intact and never connects coincident sheets',()=>{
  const g=new T.PlaneGeometry(1,1,320,320),p=g.attributes.position.array,i=g.index.array;
  const all=new Uint32Array(i.length*2);
  all.set(i);all.set(Uint32Array.from(i,v=>v+p.length/3),i.length);
  const copy=all.slice(),xyz=new Float32Array(p.length*2);xyz.set(p);xyz.set(p,p.length);
  const lod=viewportLod(xyz,all);
  assert.ok(lod.length<all.length/2);
  for(let j=0;j<lod.length;j++)assert.equal(lod[j]>=p.length/3,j>=lod.length/2);
  assert.deepEqual(all,copy);
  assert.equal(viewportLod(p,[0,1,p.length]),null);
});

import {modelRaycast} from '../public/model-picking.mjs';
test('indirect picking keeps source face and UV, refits movement and rebuilds on index edits',()=>{
  const g=new T.PlaneGeometry(1,1,100,80),m=new T.Mesh(g);
  const ray=new T.Raycaster(new T.Vector3(.011,.022,4),new T.Vector3(0,0,-1));
  m.scale.set(2,1,.5);m.updateMatrixWorld();
  function compare(){
    const plain=[],actual=[],index=g.index.array.slice();
    T.Mesh.prototype.raycast.call(m,ray,plain);
    modelRaycast.call(m,ray,actual);
    assert.equal(actual.length,1);
    assert.equal(actual[0].faceIndex,plain[0].faceIndex);
    assert.ok(actual[0].uv.distanceTo(plain[0].uv)<1e-6);
    assert.equal(actual[0].distance,plain[0].distance);
    assert.deepEqual(g.index.array,index);
    assert.ok(!g.boundsTree);
  }
  compare();g.translate(0,0,2);compare();
  g.index.array.set(g.index.array.slice(-3),0);g.index.needsUpdate=true;compare();
});

import {createNavigation} from '../public/model-navigation.mjs';
test('navigation restores the full mesh even if rendering throws and invalidates edited indices',async t=>{
  const mesh=new T.Mesh(new T.PlaneGeometry(1,1,320,320)),g=mesh.geometry;
  const jobs=[];
  const saved=globalThis.Worker;
  globalThis.Worker=class{
    postMessage({positions,index}){jobs.push(()=>this.onmessage({data:{triangles:viewportLod(positions,index)}}));}
    terminate(){}
  };
  const nav=createNavigation(()=>{});
  try{
    nav.start();nav.draw(mesh,()=>assert.equal(mesh.geometry,g));jobs.shift()();
    assert.throws(()=>nav.draw(mesh,()=>{assert.ok(mesh.geometry.index.count<g.index.count);throw Error('stop');}),/stop/);
    assert.equal(mesh.geometry,g);
    g.index.needsUpdate=true;
    nav.draw(mesh,()=>assert.equal(mesh.geometry,g));
    assert.equal(jobs.length,1);
  }finally{nav.dispose();if(saved)globalThis.Worker=saved;else delete globalThis.Worker;}
});

test('overlay index widths reserve the WebGL restart value and keep disconnected faces',()=>{
  const small=viewportEdges([0,1,65534],65535);
  assert.ok(small instanceof Uint16Array);
  const wide=viewportEdges([0,1,65535],65536);
  assert.ok(wide instanceof Uint32Array);
  assert.equal(wide.at(-1),65535);
  const index=Uint32Array.from({length:3000},(_,i)=>i);
  const out=viewportEdges(index,3000);
  assert.equal(out.length,6000);
  for(let i=0;i<1000;i++){
    const j=3*i;
    assert.deepEqual([...out.subarray(6*i,6*i+6)],[j,j+1,j,j+2,j+1,j+2]);
  }
});

test('slider interaction shares navigation buffers and never changes the source or an unrelated mesh',async()=>{
  const scene=new T.Scene(),geometry=new T.PlaneGeometry(1,1,500,500);
  const src=new T.Mesh(geometry),mirror=new T.Mesh(geometry),other=new T.Mesh(geometry);
  src.userData.meshPaintPreview=mirror.userData.meshPaintPreview=true;
  const line=new T.LineSegments(new T.BufferGeometry());
  line.userData.copyWire=true;
  mirror.add(line);src.add(mirror);scene.add(src,other);
  const wire=line.geometry;
  wire.setAttribute("position",geometry.attributes.position);
  let frames=0;
  const nav=createNavigation(()=>frames++);
  try{
    const live=nav.prepare([src]);
    assert.ok(geometry.boundingBox);
    assert.ok(geometry.boundingSphere);
    assert.equal(wire.boundingSphere,geometry.boundingSphere);
    const expected=new T.Box3().setFromBufferAttribute(geometry.attributes.position);
    assert.ok(geometry.boundingBox.equals(expected));
    assert.ok(geometry.boundingSphere.containsPoint(expected.min));
    nav.draw(scene,()=>assert.equal(src.geometry,geometry));
    let compact;
    live.touch();
    nav.draw(scene,()=>{
      compact=src.geometry;
      assert.ok(compact.index.count<geometry.index.count);
      assert.equal(compact.attributes.position,geometry.attributes.position);
      assert.equal(mirror.geometry,compact);
      assert.notEqual(line.geometry,wire);
      assert.equal(other.geometry,geometry);
    });
    assert.equal(src.geometry,geometry);
    assert.equal(line.geometry,wire);
    live.touch();
    nav.draw(scene,()=>assert.equal(src.geometry,compact));
    await new Promise(r=>setTimeout(r,120));
    assert.equal(frames,1);
    nav.draw(scene,()=>assert.equal(src.geometry,geometry));
    live.touch();live.release();
    nav.draw(scene,()=>assert.equal(src.geometry,geometry));
    let disposed=0;
    compact.addEventListener('dispose',()=>disposed++);
    geometry.dispose();
    assert.equal(disposed,1);
  }finally{nav.dispose();}
});

import {outlineRegion} from '../public/viewport-outline-region.mjs';
test('selection guard band covers the projected mesh and falls back for near, dynamic and unknown bounds',()=>{
  const camera=new T.PerspectiveCamera(50,16/9,.1,20);
  const g=new T.BoxGeometry(.4,.35,.2),m=new T.Mesh(g);
  m.position.set(1,.5,-4);m.rotation.y=.9;m.scale.y=1.4;
  m.updateMatrixWorld();
  assert.equal(outlineRegion(camera,[m],1280,720,1),null);
  g.computeBoundingSphere();
  const {x,y,w,h}=outlineRegion(camera,[m],1280,720,1.5);
  assert.ok(w*h<1280*720/4);
  for(let i=0;i<g.attributes.position.count;i++){
    const p=new T.Vector3().fromBufferAttribute(g.attributes.position,i).applyMatrix4(m.matrixWorld).project(camera);
    assert.ok(x+15<=(1+p.x)*640&&(1+p.x)*640<=x+w-15);
    assert.ok(y+15<=(1+p.y)*360&&(1+p.y)*360<=y+h-15);
  }
  const instance=new T.InstancedMesh(g,m.material,2);
  assert.equal(outlineRegion(camera,[m,instance],1280,720,1),null);
  m.position.z=-.12;m.updateMatrixWorld();
  assert.equal(outlineRegion(camera,[m],1280,720,1),null);
});

test('copy preview shares its temporary draw budget without changing normal navigation',()=>{
  const g=new T.PlaneGeometry(1,1,500,500),p=g.attributes.position.array,i=g.index.array;
  const bounds=new Float32Array(6);
  const normal=viewportLod(p,i),mirror=viewportLod(p,i,bounds,2),array=viewportLod(p,i,bounds,4);
  assert.ok(normal.length>mirror.length&&mirror.length>array.length&&array.length>0);
  assert.deepEqual(viewportLod(p,i,bounds,1),normal);
  assert.deepEqual([...bounds],[-.5,-.5,0,.5,.5,0]);
});
