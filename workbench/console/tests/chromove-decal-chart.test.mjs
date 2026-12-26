// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decalChart,orientProjector,surfaceProjector} from '../public/chromove-decal-chart.mjs';
import {Vector3} from 'three';

const near=(a,b)=>assert.ok(Math.hypot(...a.map((v,i)=>v-b[i]))<1e-8,JSON.stringify({a,b}));
const tri=[[1,2,0],[2,2,0],[1,4,0]];
const base={center:[1,2,.5],normal:[0,0,1],up:[0,1,0],size:1,depth:1,rotation:0};
test('steep front-facing drops stay on the hit face without flipping backfaces',()=>{
  const p={...base,maxAngle:60,frontDepth:.04};
  assert.equal(orientProjector({normal:[0,1,1]},p),p);
  assert.equal(orientProjector({normal:[0,1,-1]},p),p);
  const aligned=orientProjector({normal:[0,4,1]},p);
  near(aligned.normal,[0,4/Math.sqrt(17),1/Math.sqrt(17)]);
  assert.equal(aligned.frontDepth,.04);
});
test('UV chart maps stretched and mirrored islands without mutating the model',()=>{
  const uv=[[.9,.2],[.5,.2],[.75,.9]],before=structuredClone([tri,uv]);
  const map=decalChart(tri,uv,base);
  for(const [i,p] of tri.entries()){
    near(map.uv(p),uv[i]);
    near(map.point(...uv[i]),[p[0],p[1],.5]);
  }
  near(map.uv([1.25,3,.5]),[.725,.55]);
  assert.deepEqual([tri,uv],before);
});
test('angled projection is invertible on decal plane, including handles outside the UV triangle',()=>{
  const n=new Vector3(2,1,4).normalize();
  const map=decalChart(tri,[[0,0],[0,.5],[1,1]],{...base,normal:n.toArray()});
  for(const uv of [[.5,.5],[1.1,-.13],[0,0]]){
    const p=map.point(...uv);
    near(map.uv(p),uv);
    near([n.dot(new Vector3(...p).sub(new Vector3(...base.center)))],[0]);
  }
});
test('cannot place handles on degenerate, edge-on or collapsed UV triangles',()=>{
  const uv=[[0,0],[1,0],[0,1]];
  assert.equal(decalChart(tri,[[0,0],[1,0],[1,0]],base),null);
  assert.equal(decalChart([tri[0],tri[1],tri[1]],uv,base),null);
  assert.equal(decalChart(tri,uv,{...base,normal:[1,0,0]}),null);
});
test('surface drop remains well-defined when camera up is parallel to the surface normal',()=>{
  for(const normal of [[0,-1,0],[0,0,1],[1,2,3]]){
    const p=surfaceProjector({normal},{...base,up:normal});
    near([new Vector3(...p.normal).dot(new Vector3(...p.up)),Math.hypot(...p.up),Math.hypot(...p.normal)],[0,1,1]);
    assert.equal(p.depth,base.depth);
  }
});
