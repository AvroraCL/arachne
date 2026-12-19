import test from 'node:test';
import {restoreArchivedPaint} from '../public/paint-delivery-options.mjs';
import assert from 'node:assert/strict';
import {Mesh,MeshStandardMaterial,Group,BoxGeometry,Float32BufferAttribute} from 'three';
import {createMeshShading} from '../public/mesh-shading.mjs';
import {changeObjectShading,validateObjectShading,shadingMenu} from '../public/object-shading.mjs';
import {shadeMeshCorners} from '../public/uv-selection-geometry.mjs';

test('smooth joins UV seams with angle weighting, flat and auto preserve hard corners',()=>{
  const box=new BoxGeometry().toNonIndexed(),{position,normal}=box.attributes;
  for(const degrees of [-1,30,89])assert.deepEqual(shadeMeshCorners(position,degrees).map(x=>x||0),normal.array.map(x=>x||0));
  for(const degrees of [90,180]){
    const normals=shadeMeshCorners(position,degrees);
    normals.forEach((x,i)=>assert.ok(Math.abs(x-Math.sign(position.array[i])/Math.sqrt(3))<1e-6));
  }
});

test('auto smooth follows the edge angle but ignores point contacts and degenerate triangles',()=>{
  const pos=new Float32BufferAttribute([0,0,0,1,0,0,0,1,0, 1,0,0,0,0,0,0,-1,1, 0,0,0,-1,0,0,0,0,1, 0,0,0,0,0,0,0,0,0],3);
  assert.equal(shadeMeshCorners(pos,44)[1],0);
  const n=shadeMeshCorners(pos,46);
  assert.ok(Math.abs(n[1]-Math.sin(Math.PI/8))<1e-6);
  assert.equal(n[19],1);
  assert.ok(n.every(Number.isFinite));
});

test('render cache isolates instances, preserves indexed editing data and refreshes on edit',()=>{
  const group=new Group(),source=new BoxGeometry(),mat=new MeshStandardMaterial({flatShading:true});
  const a=new Mesh(source,mat),b=new Mesh(source,mat);
  a.userData={modelingObject:0,modelingLabel:'A'};b.userData={modelingObject:1,modelingLabel:'A'};
  group.add(a,b);
  const cache=createMeshShading(),settings={0:{mode:'smooth'}};
  const rendered=cache.draw(group,settings,()=>{
    assert.equal(a.geometry.index,null);
    assert.deepEqual(a.geometry.attributes.uv.array,source.toNonIndexed().attributes.uv.array);
    assert.equal(b.geometry,source);assert.equal(b.material.flatShading,true);assert.equal(a.material.flatShading,false);
    return a.geometry;
  });
  assert.equal(a.geometry,source);assert.equal(a.material,mat);
  assert.equal(cache.draw(group,settings,()=>a.geometry),rendered);
  source.attributes.position.needsUpdate=true;
  assert.notEqual(cache.draw(group,settings,()=>a.geometry),rendered);
  assert.throws(()=>cache.draw(group,settings,()=>{throw Error('fail');}));
  assert.equal(a.geometry,source);
  assert.equal(cache.draw(group,undefined,()=>a.geometry),source);
});

test('object commands apply to all selected sources, validate angles and support reset',()=>{
  const paint={layers:[],assets:{}},project={document:{paint},commands:([op])=>changeObjectShading(paint,op)};
  shadingMenu(project,[0,1],{}).find(item=>item.label==='自动平滑渲染').run();
  assert.deepEqual(paint.objectShading,{0:{mode:'auto',angle:30},1:{mode:'auto',angle:30}});
  validateObjectShading(paint.objectShading);
  assert.deepEqual(restoreArchivedPaint(paint).objectShading,paint.objectShading);
  assert.throws(()=>changeObjectShading(paint,{mode:'auto',objects:[0],angle:181}));
  assert.throws(()=>validateObjectShading({0:{mode:'bad'}}));
  changeObjectShading(paint,{mode:'original',objects:[0,1]});
  assert.equal(paint.objectShading,undefined);
});

test('animated fans recheck angle, collapsed faces and split seams on every pose',()=>{
  const p=new Float32BufferAttribute([0,0,0,1,0,0,0,1,0, 1,0,0,0,0,0,0,-1,1],3);
  const read=()=>shadeMeshCorners(p,50)[1];
  const joined=read();
  assert.ok(joined>0);
  p.setZ(5,3);
  assert.equal(read(),0);
  p.setXYZ(5,2,0,0);
  assert.equal(read(),0);
  p.setXYZ(5,0,-1,1);
  assert.equal(read(),joined);
  p.setZ(4,.01);
  assert.equal(read(),0);
  p.setZ(4,0);
  assert.equal(read(),joined);
});

test('subdivision reuses connectivity without retaining old position, UV or face boundaries',async()=>{
  const {subdividedGeometry}=await import('../public/subdivision.mjs');
  const g=new BoxGeometry();
  const draw=()=>subdividedGeometry(g,2).attributes;
  const a=draw();
  g.translate(2,0,0);
  g.attributes.uv.setXY(g.index.getX(0),.25,.875);
  const b=draw();
  assert.equal(b.uv.getY(0),.875);
  assert.ok(Math.abs(b.position.getX(0)-a.position.getX(0)-2)<1e-6);
  g.userData.arachneFaceGroups=Array.from({length:12},(_,i)=>Math.floor(i/2));
  assert.equal(draw().position.count,6*4*6*4);
  delete g.userData.arachneFaceGroups;
  assert.deepEqual(draw().position.array,b.position.array);
});

test('smooth shading keeps a three-face edge sharp, including signed zero coordinates',()=>{
  const points=new Float32BufferAttribute([0,0,0,1,0,0,0,1,0, 1,0,0,-0,0,0,0,-1,1, 0,-0,0,1,0,0,0,0,1],3);
  assert.deepEqual(shadeMeshCorners(points,180),shadeMeshCorners(points,-1).map(x=>x||0));
});

test('partial fan updates match a full rebuild on animated welds, collapses and equal-size meshes',()=>{
  const p=new BoxGeometry(1,1,1,3,3,3).toNonIndexed().attributes.position;
  const other=new BoxGeometry(2,2,2,3,3,3).toNonIndexed().attributes.position;
  for(let i=0;i<16;i++){
    const pos=i===8?other:p;
    pos.setX(1,i%2?pos.getX(0):.51+i/32);
    pos.setXYZ(2,...(i%3?[.1,.2,.3]:[pos.getX(0),pos.getY(0),pos.getZ(0)]));
    // At this angle the ordinary angle-tested path joins the same edges.
    assert.deepEqual(shadeMeshCorners(pos,180),shadeMeshCorners(pos,179.99999));
  }
});

test('fused surface matches staged f32 shading at seams and across subdivision levels',async()=>{
  const {subdividedGeometry}=await import('../public/subdivision.mjs');
  for(const groups of [undefined,Array.from({length:12},(_,i)=>i>>1)]){
    const g=new BoxGeometry(1.7,2.9,3.1);
    g.userData.arachneFaceGroups=groups;
    for(const level of [1,2,3]){
      const ref=subdividedGeometry(g,level).attributes.position;
      for(const degrees of [-1,50,180]){
        const state={degrees};
        const result=subdividedGeometry(g,level,state).attributes.position;
        assert.deepEqual(result.array,ref.array);
        assert.deepEqual(state.normals,shadeMeshCorners(ref,degrees));
      }
    }
  }
});

test('skinning reuses animated output, refreshes bounds and restores base normals for other views',async()=>{
  const {withSkin}=await import('../public/animation-skin.mjs');
  const mesh=new Mesh(new BoxGeometry());
  mesh.userData.modelingId=0;mesh.name='body';
  const source=mesh.geometry,shade=createMeshShading(),settings={0:{mode:'smooth',subdivision:1}};
  const bone={kind:'bone',binding:{object:'body',weight:1},matrix:[[1,0,0,1],[0,1,0,0],[0,0,1,0]]};
  const draw=()=>withSkin(mesh,[bone],()=>shade.draw(mesh,settings,()=>mesh.geometry),settings);
  const a=draw(),n=a.attributes.normal,position=a.attributes.position;
  a.computeBoundingSphere();
  const x=position.getX(0);
  bone.matrix[0][3]=2;
  const b=draw();
  assert.equal(a,b);assert.equal(b.attributes.normal,n);
  assert.equal(b.boundingSphere,null);
  assert.ok(Math.abs(position.getX(0)-x-1)<1e-6);
  assert.ok(position.data.version>0&&n.version>0);
  const check=()=>withSkin(mesh,[bone],()=>mesh.geometry.attributes.normal.version);
  assert.equal(check(),1);assert.equal(check(),1);
  source.attributes.uv.setXY(0,.3,.7);source.attributes.uv.needsUpdate=true;
  const c=draw();
  assert.notEqual(c,b);assert.ok(Math.abs(c.attributes.uv.getX(0)-.3)<1e-6);
  assert.equal(mesh.geometry,source);
  shade.clear();
});
