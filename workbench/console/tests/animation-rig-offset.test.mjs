import test from 'node:test';
import assert from 'node:assert/strict';
import {Box3,Group,OrthographicCamera,Vector3} from 'three';
import {drawPose,rigOffsets} from '../public/animation-view.mjs';
import {aimPoint,rigGuide} from '../public/animation-tools.mjs';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';

const move=(target,values)=>({kind:'object',target,values});

test('a rig follows the same object and parent motion as the skin, without a second bind transform',()=>{
  const root=new Group(),deck=new Group(),actor=new Group();
  root.add(deck);deck.add(actor);
  deck.name='carrier';deck.userData.modelingId=0;
  actor.name='actor';actor.userData.modelingId=1;
  root.rotation.y=.6;deck.position.set(1,0,3);actor.position.set(2,1,3);
  root.updateMatrixWorld(true);
  const bounds=new Box3(new Vector3(-9,-5,4),new Vector3(5,3,8));
  const point=new Vector3(3,4,-1),bind=point.clone().applyMatrix4(actor.matrixWorld);
  const pose=[move('*',[11,78,0,0,0,-16,1,1,1]),move('carrier',[2,0,0,0,14,0,1.3,1,1]),
    move('actor',[1,3,2,0,0,36,1,1,1])];
  const offset=rigOffsets(root,bounds,pose);
  assert.equal(offset('actor'),offset('actor'));
  const rendered=drawPose(root,new Map(),bounds,pose,()=>{
    actor.updateWorldMatrix(true,false);
    return point.clone().applyMatrix4(actor.matrixWorld);
  });
  assert.ok(bind.clone().applyMatrix4(offset('actor')).distanceTo(rendered)<1e-8);
  assert.ok(rendered.applyMatrix4(offset('actor').clone().invert()).distanceTo(bind)<1e-8);
  assert.deepEqual(bind.clone().applyMatrix4(rigOffsets(root,bounds,[])('actor')),bind);
});

test('moving a rig updates the drawn guide, the clickable segment and the rest endpoints together',()=>{
  const guide=rigGuide(),root=new Group(),camera=new OrthographicCamera(-5,5,5,-5,.1,10);
  camera.position.z=5;camera.updateMatrixWorld();
  const canvas={getBoundingClientRect:()=>({width:500,height:500,left:10,top:30})};
  const bone={object:'actor',id:'joint',head:[0,0,0],tail:[0,0,1]};
  const pose=[move('*',[3,0,0,0,0,0,1,1,1]),{kind:'bone',target:'joint',matrix:[[1,0,0,0],[0,1,0,0],[0,0,1,0]]}];
  const spec={clip:{bones:[bone]},current:{target:'joint'},pose,offsetFor:rigOffsets(root,new Box3(),pose)};
  guide.draw(spec);
  assert.equal(guide.lines.geometry.attributes.position.getX(0),3);
  assert.equal(guide.pick({clientX:260,clientY:255},camera,canvas),undefined);
  assert.equal(guide.pick({clientX:410,clientY:255},camera,canvas),'joint');
  guide.draw({...spec,editRest:true});
  const ends=guide.lines.children[0].geometry.attributes.position;
  assert.equal(ends.getX(0),3);
  assert.equal(ends.getY(1),1);
  guide.dispose();
});

test('tracking the entire model follows its posed center and leaves the saved bounds unchanged',()=>{
  const root=new Group(),part=new Group();
  root.add(part);part.name='target';part.userData.modelingId=1;part.position.set(1,2,3);
  const bounds=new Box3(new Vector3(1,4,-3),new Vector3(5,6,3));
  const rest=bounds.getCenter(new Vector3());
  const clip={start:1,end:11,fps:24,tracks:[
    {kind:'camera',target:'view',aim:'*',keys:[
      {frame:1,values:[10,10,10,0,0,0,0,1,0,38,2,0],interpolation:'linear'}]},
    {kind:'object',target:'*',keys:[1,11].map(frame=>({
      frame,values:[frame-1,2,3,0,0,90,1,2,1],interpolation:'linear'
    }))}
  ]};
  for(const frame of [1,5.5,11]){
    const pose=sampleAnimation(clip,frame);
    const rendered=drawPose(root,new Map(),bounds,pose,()=>[root.localToWorld(rest.clone()),part.getWorldPosition(new Vector3())]);
    assert.ok(aimPoint(root,bounds,pose,pose[0].aim).distanceTo(rendered[0])<1e-8);
    assert.ok(aimPoint(root,bounds,pose,'target').distanceTo(rendered[1])<1e-8);
  }
  assert.deepEqual(aimPoint(root,bounds,[],'*'),rest);
  assert.deepEqual(bounds.getCenter(new Vector3()),rest);
});
