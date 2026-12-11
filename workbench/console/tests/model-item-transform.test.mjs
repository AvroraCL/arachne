import assert from 'node:assert/strict';
import test from 'node:test';
import {BoxGeometry,Group,Mesh} from 'three';
import {itemTransform,itemTransformDelta,protectItemTransform} from '../public/model-item-transform.mjs';
import {applySceneCollectionsCommand} from '../public/scene-collections.mjs';

test('per-axis locks protect parent-local Blender channels across Euler orders',()=>{
  const cube=new Mesh(new BoxGeometry());
  cube.matrixAutoUpdate=false;
  for(const order of ['XYZ','YXZ','ZXY']){
    cube.position.set(1,2,3);cube.rotation.set(.2,.15,-.3);cube.scale.set(1,2,3);cube.updateMatrix();
    const initial=cube.matrix.clone(),start=itemTransform(cube,order);
    cube.position.set(4,5,6);cube.rotation.set(.35,.42,-.1);cube.scale.set(2,3,4);cube.updateMatrix();
    const proposed=itemTransform(cube,order);
    protectItemTransform(initial,cube.matrix,1|16|256,order);
    const result=itemTransform(cube,order);
    for(const [channel,locked] of [['position',0],['rotation',1],['scale',2]]){
      for(let i=0;i<3;i++)assert.ok(Math.abs(result[channel][i]-(i===locked?start:proposed)[channel][i])<1e-6);
    }
  }
});

test('removing the final object lock prunes only its own scene metadata',()=>{
  const key='b'.repeat(64)+':42',change=(current,bit,value)=>applySceneCollectionsCommand(current,{action:'setTransformLock',key,bit,value});
  const withLocks=change(change(undefined,1,true),4,true);
  assert.equal(withLocks.transformLocks[key],18);
  assert.equal(change(withLocks,1,false).transformLocks[key],16);
  assert.equal(change(change(withLocks,1,false),4,false),undefined);
  assert.equal(withLocks.transformLocks[key],18);
});

test('changing Euler order preserves the pose and edits the requested component in that order',()=>{
  const parent=new Group(),cube=new Mesh(new BoxGeometry(1,1,1));
  parent.add(cube);cube.rotation.set(.37,-.62,.19);cube.scale.set(.8,1.2,2);
  parent.updateMatrixWorld(true);
  const original=cube.matrix.clone();
  for(const order of ['XYZ','XZY','YXZ','YZX','ZXY','ZYX']){
    cube.matrixAutoUpdate=false;cube.matrix.copy(original);cube.updateMatrixWorld(true);
    const before=itemTransform(cube,order);
    const value=before.rotation[1]+10;
    const delta=itemTransformDelta(before,parent.matrixWorld,'rotation',1,value);
    cube.matrix.premultiply(delta);cube.updateMatrixWorld(true);
    const after=itemTransform(cube,order);
    for(const axis of [0,1,2]){
      assert.ok(Math.abs(after.rotation[axis]-(axis===1?value:before.rotation[axis]))<1e-6,order);
      assert.ok(Math.abs(after.scale[axis]-before.scale[axis])<1e-6,order);
    }
  }
});

test('sidebar channels match a rotated Blender cube under a translated, nonuniformly scaled parent',()=>{
  const parent=new Group(),cube=new Mesh(new BoxGeometry(2,2,2));
  parent.add(cube);parent.position.x=10;parent.scale.x=2;
  cube.position.x=2;cube.scale.set(2,4,3);cube.rotation.y=Math.PI/2;
  parent.updateMatrixWorld(true);
  const near=(actual,expected)=>expected.forEach((v,i)=>assert.ok(Math.abs(actual[i]-v)<1e-7,actual+' differs from '+expected));
  const start=itemTransform(cube);
  near(start.position,[2,0,0]);near(start.rotation,[0,0,90]);
  near(start.dimensions,[4,12,8]);
  function edit(kind,axis,value){
    const delta=itemTransformDelta(itemTransform(cube),parent.matrixWorld,kind,axis,value);
    cube.matrixAutoUpdate=false;
    cube.matrix.copy(parent.matrixWorld).invert().multiply(delta).multiply(cube.matrixWorld);
    cube.updateMatrixWorld(true);return itemTransform(cube);
  }
  const resized=edit('dimensions',2,16);
  near(resized.scale,[2,3,8]);near(resized.dimensions,[4,12,16]);
  near(edit('position',1,7).position,[2,7,0]);
  near(edit('rotation',0,22).rotation,[22,0,90]);
});
