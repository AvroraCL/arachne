import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {viewportOverlaps} from '../public/uv-selection-geometry.mjs';
import {overlapPlan,createViewportOverlap} from '../public/viewport-overlap.mjs';

const tri=[0,0,0, 1,0,0, 0,1,0];
const raised=z=>tri.map((v,i)=>i%3===2?z:v);
const plan=(...faces)=>overlapPlan(viewportOverlaps(Float64Array.from(faces.flat())));

test('overlap clips the common area, ignores edge contacts, degenerate triangles and crossings',()=>{
  const result=plan(tri,[.5,0,0, 1.5,0,0, .5,1,0]);
  assert.equal(result.same,1);
  const p=result.polygons[0];
  assert.equal(p.length,9);
  assert.equal(Math.abs((p[3]-p[0])*(p[7]-p[1])-(p[4]-p[1])*(p[6]-p[0]))/2,.125);
  assert.equal(plan(tri,[1,0,0, 1,1,0, 0,1,0],Array(9).fill(0)).same,0);
  assert.equal(plan(tri,[0,0,0, 1,0,0, 0,0,1]).opposite,0);
  assert.throws(()=>plan(raised(NaN)),/无效坐标/);
});

test('metre tolerances, winding, BVH pair uniqueness and deterministic depth levels',()=>{
  const near=plan(tri,raised(.0001));
  assert.equal(near.same,1);
  assert.equal(near.polygons[1].length,9);
  assert.equal(plan(tri,raised(.0001001)).same,0);
  const back=plan(tri,[0,0,0, 0,1,0, 1,0,0]);
  assert.equal(back.opposite,1);assert.equal(back.levels.size,0);
  const many=plan(tri,tri,tri,...Array.from({length:32},(_,n)=>raised(n+1)));
  assert.equal(many.same,3);
  assert.deepEqual([...many.levels],[[1,1],[2,2]]);
});

test('cancel stale scans, restore attributes and material state even on draw failure',async()=>{
  const root=new T.Group(),scene=new T.Scene();
  scene.add(root);
  const g=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute([...tri,...tri],3));
  g.addGroup(0,3,0);g.addGroup(3,3,1);
  const mesh=new T.Mesh(g,new T.MeshBasicMaterial());
  mesh.userData.modelingPrimitive='0:0';root.add(mesh);
  const material=mesh.material,original=mesh.onBeforeRender;
  let job,scans=0;
  const pending=Promise.withResolvers();
  const overlay=createViewportOverlap(()=>{},()=>{},()=>({
    postMessage(){scans++;job=this;pending.resolve();},terminate(){}
  }));
  const draw=(render=()=>{})=>overlay.draw(root,scene,render);
  const data={hits:viewportOverlaps(new Float64Array([...tri,...tri]))};
  overlay.set(true,true);draw();await pending.promise;
  job.onmessage({data});
  assert.throws(()=>draw(()=>{
    assert.notEqual(mesh.geometry,g);assert.equal(scene.children.length,2);
    assert.deepEqual(mesh.geometry.groups.map(g=>g.materialIndex),[0,0]);
    assert.deepEqual([...mesh.geometry.index.array],[0,1,2,3,4,5]);
    mesh.onBeforeRender(null,scene,null,mesh.geometry,material,mesh.geometry.groups[1]);
    assert.ok(material.polygonOffset);throw Error('interrupt');
  }),/interrupt/);
  assert.equal(mesh.material,material);assert.equal(mesh.geometry,g);
  assert.equal(mesh.onBeforeRender,original);assert.equal(material.polygonOffset,false);
  assert.equal(scene.children.length,1);assert.equal(scans,1);
  mesh.position.x=3;
  draw(()=>assert.equal(mesh.geometry,g));
  job.onmessage({data});
  draw(()=>assert.equal(scene.children.length,1));
  overlay.set(false,false);
  assert.equal(overlay.active,false);
});
