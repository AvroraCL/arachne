// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {createSeamRouter} from '../public/chromove-seam-path.mjs';
import {editSeamAnchor,assertSeamSource,seamOps} from '../public/chromove-seam-ops.mjs';

const point=(x,y)=>({point:[x,y]});
const stroke=(...anchors)=>({closed:false,anchors});
const near=(p,q)=>assert.ok(Math.hypot(p[0]-q[0],p[1]-q[1])<1e-6,JSON.stringify({p,q}));
const rect=(l,r,t=.1,b=.9)=>[[l,t],[r,t],[r,b],[l,b]];

function fixture(...charts){
  const coords=[],triangles=[],mesh={};
  const position={getX:i=>coords[i][0],getY:i=>coords[i][1],getZ:i=>coords[i][2]};
  charts.forEach(([x,y,map],j)=>{
    const start=coords.length;
    coords.push([x,0,0],[y,0,0],[y,1,0],[x,1,0]);
    for(const [i,k,m] of [[0,1,2],[0,2,3]]){
      const [u,v]=map[i];
      triangles.push({mesh,position,a:start+i,b:start+k,c:start+m,u,v,
        x:map[k][0]-u,y:map[k][1]-v,r:map[m][0]-u,s:map[m][1]-v});
    }
  });
  position.count=coords.length;
  return createSeamRouter(triangles,()=>triangles);
}

const left=[0,1,rect(.05,.35)],right=[1,2,rect(.65,.95)];
const line=stroke(point(.2,.3),point(.8,.7));
test('closed fill loops join cuts on three charts without drawing a seam',()=>{
  const route=fixture([0,1,rect(.02,.28)],[1,2,rect(.37,.63)],[2,3,rect(.72,.98)]);
  const path={closed:true,anchors:[point(.1,.3),point(.5,.3),point(.9,.3),point(.9,.7),point(.5,.7),point(.1,.7)]};
  const {paths,regions}=route(path,24,true);
  assert.equal(regions.length,3);assert.equal(paths.length,4);
  assert.ok(paths.every(p=>!p.closed));
  const ops=seamOps(path,paths,{fill:'#445566',stroke:'#112233',strokeWidth:24},'路径',null,regions);
  const layers=ops.filter(o=>o.action==='addLayer').map(o=>({...o.patch,id:o.layerId}));
  assert.ok(layers.slice(0,3).every(l=>l.shape.fill&&!l.shape.stroke));
  assertSeamSource({path,layers,layer:layers[3]},route);
  layers[0].x+=.02;
  assert.throws(()=>assertSeamSource({path,layers,layer:layers[3]},route),/精修/);
});
test('closed fill excludes an unrelated island fully inside the boundary',()=>{
  const route=fixture(left,right,[3,4,rect(.23,.26,.41,.46)]);
  const path={closed:true,anchors:[point(.18,.3),point(.84,.3),point(.84,.7),point(.18,.7)]};
  assert.throws(()=>route(path,18,true),/覆盖其他/);
});
test('separate UV charts meet at the same physical edge in either direction',()=>{
  const route=fixture(left,right,[3,4,rect(.43,.57)]);
  const {paths}=route(line,32);assert.equal(paths.length,2);
  near(paths[0].anchors.at(-1).point,[.35,.5]);near(paths[1].anchors[0].point,[.65,.5]);
  const reverse=route(stroke(...line.anchors.slice().reverse()),32).paths;
  near(reverse[0].anchors.at(-1).point,[.65,.5]);near(reverse[1].anchors[0].point,[.35,.5]);
});
test('insert on a symmetrical crossing leaves the control point off the seam',()=>{
  const route=fixture(left,right),before=route(line,24);
  const {geometry}=editSeamAnchor(line,0,'split',before.segments);
  assert.ok(geometry.anchors[1].point[0]<.35);
  const after=route(geometry,24);
  assert.equal(after.paths.length,2);
  near(before.paths[0].anchors.at(-1).point,after.paths[0].anchors.at(-1).point);
});
test('rotated, reflected and half-density neighbours unfold onto the first chart',()=>{
  for(const v of [-1,1]){
    const map=[[.5,.5],[.5,.5+v*.15],[.9,.5+v*.15],[.9,.5]];
    const {paths}=fixture(left,[1,2,map])(stroke(point(.2,.3),point(.8,.5+v*.075)),20);
    near(paths[0].anchors.at(-1).point,[.35,.5]);near(paths[1].anchors[0].point,[.7,.5]);
  }
});
test('seam-aware split and smoothing use the unfolded controls',()=>{
  const path=stroke({...point(.11,.32),outgoing:[.08,.1]},{...point(.72,.59),incoming:[-.03,-.15]});
  const route=fixture(left,right),before=route(path,12);
  const mid=editSeamAnchor(path,0,'split',before.segments);
  const after=route(mid.geometry,12);
  assert.equal(mid.geometry.anchors.length,3);
  near(before.paths[0].anchors.at(-1).point,after.paths[0].anchors.at(-1).point);
  const smooth=editSeamAnchor(path,0,'smooth',before.segments);
  near(smooth.geometry.anchors[0].outgoing,[.31/3,.27/3]);
});
test('reject disconnected, unmapped, ambiguous and over-wide strokes',()=>{
  const route=fixture(left,right,[3,4,rect(.37,.53)]);
  assert.throws(()=>route(stroke(point(.1,.4),point(.4,.4)),12),/共边/);
  assert.throws(()=>route(stroke(point(.1,.4),point(.59,.4)),12),/映射/);
  assert.throws(()=>fixture(left,right,[5,6,rect(.15,.23)])(line,10),/多处映射/);
  assert.throws(()=>route(line,256),/减小线宽/);
  assert.equal(route(line,64).paths.length,2);
  assert.throws(()=>route(stroke({...point(.12,.22),outgoing:[0,-.6]},point(.3,.2)),8),/超出/);
});
test('multiple seams preserve the centre chart and join a closed outline without bridging islands',()=>{
  const route=fixture([0,1,rect(.02,.28)],[1,2,rect(.37,.63)],[2,3,rect(.72,.98)]);
  const a=stroke(point(.1,.3),point(.5,.3),point(.9,.3),point(.5,.7));
  assert.equal(route(a,24).paths.length,4);
  assert.equal(route({...a,closed:true},24).paths.length,4);
});
test('source nodes survive updates and independently edited segments are protected',()=>{
  const route=fixture(left,right);
  const ops=seamOps(line,route(line,24).paths,{stroke:'#112233',strokeWidth:24,fill:null},'路径');
  const layers=ops.filter(o=>o.action==='addLayer').map(o=>({...o.patch,id:o.layerId}));
  const source={path:ops.find(o=>o.action==='savePath').patch.geometry,layer:layers[0],layers,id:ops[0].documentId};
  assert.equal(layers.length,2);assertSeamSource(source,route);
  layers[1].y+=.01;
  assert.throws(()=>assertSeamSource(source,route),/精修/);
});
test('a cyclic strip can cross its own cut instead of wrapping around the entire surface',()=>{
  const route=fixture([0,1,rect(.05,.35)],[1,2,rect(.35,.65)],[2,0,rect(.65,.95)]);
  const {paths}=route(stroke(point(.12,.5),point(.87,.5)),18);
  assert.equal(paths.length,2);
  near(paths[0].anchors.at(-1).point,[.05,.5]);near(paths[1].anchors[0].point,[.95,.5]);
  assert.equal(route(stroke(point(.3,.5),point(.41,.5)),18).paths.length,1);
});

test('three faces sharing a physical edge invalidate a previously paired seam',()=>{
  const route=fixture(left,right,[1,3,rect(.43,.57)]);
  assert.throws(()=>route(line,1),/共边/);
});
test('seams keep coincident geometry from separate meshes disconnected',()=>{
  const position={count:3,getX:i=>i===2?1:0,getY:i=>i===1?1:0,getZ:()=>0};
  const face={position,a:0,b:1,c:2,v:0,x:0,y:1,s:0};
  const tris=[{...face,mesh:{},u:.35,r:-.3},{...face,mesh:{},u:.65,r:.3}];
  const route=createSeamRouter(tris,()=>tris);
  assert.throws(()=>route(stroke(point(.25,.3),point(.75,.3)),2),/共边/);
});
