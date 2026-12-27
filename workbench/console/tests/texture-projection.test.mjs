import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {projectedFaces} from '../public/texture-projection.mjs';
import {projectUdimStroke} from '../public/uv-selection-geometry.mjs';

const canvas={width:160,height:120};
const center={x:74,y:54,width:12,height:12};

function scene(camera=new T.OrthographicCamera(-4,4,3,-3,.05,100)){
  camera.position.z=5;
  const root=new T.Group();
  function plane(name){
    const mat=new T.MeshBasicMaterial({name,side:T.DoubleSide});
    const mesh=new T.Mesh(new T.PlaneGeometry(1,1),mat);
    root.add(mesh);
    return mesh;
  }
  const faces=box=>projectedFaces({root,camera,visible:m=>!m.userData.hidden},'paint',canvas,box);
  return {camera,plane,faces};
}

test('UDIM picking skips distant rigid vertices but follows changing geometry, transforms and other occluders',()=>{
  const {plane,faces}=scene();
  const target=plane('paint'),blocker=plane('other');
  blocker.position.z=.5;
  const mask={width:12,height:12,data:new Uint8Array(12*12*4).fill(255)};
  const painted=()=>projectUdimStroke(512,faces(center),mask);
  assert.equal(painted().length,0);
  blocker.position.x=2;
  assert.equal(painted().length,1);
  const p=blocker.geometry.attributes.position,old=p.getX;
  let touched=0;
  p.getX=function(i){touched++;return old.call(this,i);};
  assert.equal(painted().length,1);
  assert.equal(touched,0);
  blocker.geometry.translate(-2,0,0);
  assert.equal(painted().length,0);
  blocker.userData.hidden=true;
  assert.equal(painted().length,1);
  target.scale.x=-1;
  assert.equal(painted().length,1);
});

test('orthographic and perspective brush crops agree with custom vertex evaluation even at the near plane',()=>{
  for(const camera of [new T.PerspectiveCamera(53,4/3,.25,100),new T.OrthographicCamera(-4,4,3,-3,.25,100)]){
    const {plane,faces}=scene(camera);
    const mesh=plane('paint');
    const original=mesh.getVertexPosition;
    for(const [x,y,z] of [[1.5,.9,0],[-.6,.4,0],[.15,0,4.72],[0,.1,4.93]]){
      mesh.rotation.y=.9;
      mesh.position.set(x,y,z);
      for(const box of [center,{x:97,y:30,width:20,height:20},{x:26,y:48,width:56,height:16}]){
        const mask={width:box.width,height:box.height,data:new Uint8Array(box.width*box.height*4).fill(255)};
        const draw=()=>projectUdimStroke(512,faces(box),mask);
        const result=draw();
        mesh.getVertexPosition=original.bind(mesh);
        assert.deepEqual(result,draw());
        mesh.getVertexPosition=original;
      }
    }
  }
});

test('deformed vertices are still picked outside the rest bounds',()=>{
  const {plane,faces}=scene();
  const mesh=plane('paint');
  mesh.geometry.translate(2,0,0);
  assert.equal(faces(center).length,0);
  mesh.geometry.morphAttributes.position=[new T.PlaneGeometry().attributes.position];
  mesh.updateMorphTargets();
  mesh.morphTargetInfluences[0]=1;
  assert.equal(faces(center).length,38);
});

test('dense BVH brush matches the full scan after deformation, index edits, mirrors and group changes',()=>{
  const {plane,faces}=scene(),mesh=plane('paint');
  const g=mesh.geometry=new T.PlaneGeometry(7,5,136,96);
  const p=g.attributes.position;
  const original=p.getX;
  let touched=0;
  p.getX=function(i){touched++;return original.call(this,i);};
  function compare(box,sparse){
    const stock=mesh.getVertexPosition;
    const index=g.index.array.slice();
    const result=faces(box);
    touched=0;
    assert.deepEqual(faces(box),result);
    if(sparse)assert.ok(touched<p.count/3);
    mesh.getVertexPosition=stock.bind(mesh);
    assert.deepEqual(faces(box),result);
    mesh.getVertexPosition=stock;
    assert.deepEqual(g.index.array,index);
    assert.ok(!g.boundsTree);
  }
  compare(center,true);
  g.translate(1.3,.6,0);
  mesh.scale.x=-1;
  compare(center,true);
  g.index.array.reverse();g.index.needsUpdate=true;
  compare({x:23,y:43,width:8,height:13},true);
  compare({x:0,y:0,...canvas},false);
  g.addGroup(9,3006,0);
  g.setDrawRange(9,3006);
  mesh.material=[mesh.material,mesh.material.clone()];
  compare({x:0,y:0,...canvas},false);
});
