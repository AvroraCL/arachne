import test from 'node:test';
import assert from 'node:assert/strict';
import {Box3,BoxGeometry,Group,Mesh,Vector3} from 'three';
import {drawPose} from '../public/animation-view.mjs';
import {createViewportBounds} from '../public/model-edit-steps.mjs';

test('automatic clipping follows a skinned hand and object motion without changing rest bounds',()=>{
  const root=new Group(),mesh=new Mesh(new BoxGeometry(1,1,1)),original=mesh.geometry;
  mesh.userData.modelingObject=0;
  mesh.name='hand';
  root.add(mesh);
  const bounds=new Box3(),view=createViewportBounds(root,bounds);
  const eye=new Vector3(0,0,5),forward=new Vector3(0,0,-1);
  const depth=(read,ortho=false)=>read(eye,forward,ortho,.7);
  try{
    view.update();
    const rest=bounds.clone(),before=depth(view.depth);
    assert.ok(before.near>1);
    const bone={kind:'bone',binding:{object:mesh.name,weight:1},
      matrix:[[1,0,0,0],[0,1,0,-4],[0,0,1,0]]};
    const posed=drawPose(root,new Map(),bounds,[bone],view.capturePose);
    for(const ortho of [true,false]){
      const range=depth(posed,ortho);
      assert.ok(range.near<.5&&range.far>1.5);
    }
    // Reuse the posed bounds on a camera-only frame after geometry restoration.
    assert.equal(mesh.geometry,original);
    eye.z=6;
    assert.ok(depth(posed).near<1.5);
    eye.z=5;
    const move={kind:'object',target:'*',values:[0,8,0,0,0,0,1,1,1]};
    const moved=drawPose(root,new Map(),bounds,[move],view.capturePose);
    assert.ok(depth(moved).far>13.5);
    assert.deepEqual(bounds,rest);
    assert.deepEqual(depth(view.depth),before);
  }finally{view.dispose();original.dispose();mesh.material.dispose();}
});
