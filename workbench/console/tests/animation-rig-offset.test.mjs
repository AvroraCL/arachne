import test from 'node:test';
import assert from 'node:assert/strict';
import {Box3,Group,OrthographicCamera,Scene,Vector3} from 'three';
import {drawPose,rigOffsets} from '../public/animation-view.mjs';
import {aimPoint,motionTools,rigGuide} from '../public/animation-tools.mjs';
import {createSession} from '../public/animation-session.mjs';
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

function sceneControls(t){
  for(const [key,v] of Object.entries({window:new EventTarget(),cancelAnimationFrame(){}})){
    const prior=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value:v,configurable:true,writable:true});
    t.after(()=>{if(prior)Object.defineProperty(globalThis,key,prior);else delete globalThis[key];});
  }
  const canvas=Object.assign(new EventTarget(),{style:{},closest:()=>null});
  const scene=new Scene(),camera=new OrthographicCamera(-10,10,10,-10,.1,100);
  camera.position.z=20;
  const root=new Group(),base=new Group(),arm=new Group();
  scene.add(root);root.add(base,arm);
  base.userData.modelingId=0;base.name='base';
  arm.userData.modelingId=1;arm.name='arm';arm.position.set(1,2,3);
  const bounds=new Box3(new Vector3(-3,-2,-4),new Vector3(3,2,4));
  const tools=motionTools({scene,canvas,getCamera:()=>camera,navigate(){},request(){}});
  t.after(()=>tools.dispose());
  let controls;
  scene.traverse(n=>{if(n.controls)controls=n.controls;});
  return {scene,root,arm,bounds,tools,controls};
}

test('object gizmos inherit parent and root animation while editing relative values',t=>{
  const {scene,root,arm,bounds,tools,controls}=sceneControls(t);
  const values=[1,0,0,0,0,0,1,1,1],clip={start:1,end:11,fps:24,tracks:[]};
  const current={kind:'object',target:'arm'};
  const pose=[move('*',values),move('base',[3,0,0,0,0,90,1,1,1]),{...current,values,parent:'base'}];
  let saved;
  tools.sync({current,tool:'translate',pose,values,clip,update(v,axes,done){if(done)saved=[v,axes];}},root,bounds);
  scene.updateMatrixWorld(true);
  const rendered=drawPose(root,new Map(),bounds,pose,()=>arm.getWorldPosition(new Vector3()));
  assert.ok(controls.worldPosition.distanceTo(rendered)<1e-8);
  controls.axis='X';scene.updateMatrixWorld(true);
  controls.pointerDown({x:.7,y:.2,button:0});
  controls.pointerMove({x:.8,y:.2,button:-1});
  controls.pointerUp({button:0});
  assert.deepEqual(saved[1],[1]);
  const moved=pose.slice(0,-1).concat({...pose.at(-1),values:saved[0]});
  const after=drawPose(root,new Map(),bounds,moved,()=>arm.getWorldPosition(new Vector3()));
  assert.ok(after.distanceTo(rendered.add(new Vector3(1,0,0)))<1e-8);
  tools.sync({current,tool:'translate',pose:pose.slice(-1),values,clip},root,bounds);
  scene.updateMatrixWorld(true);
  assert.deepEqual(controls.worldPosition.toArray(),[2,2,3]);
});

test('an interrupted viewport drag cannot auto-key the newly selected frame or object',async t=>{
  let detach;
  t.after(()=>detach?.());
  const {scene,root,bounds,tools,controls}=sceneControls(t);
  const view={animationFrame(){},setAnimationPaint(){},animationTools(spec){tools.sync(spec,root,bounds);}};
  const animation={start:1,end:8,fps:24,tracks:['*','arm'].map(target=>({kind:'object',target,keys:[
    {frame:1,interpolation:'linear',values:[0,0,0,0,0,0,1,1,1]}
  ]}))};
  const writes=[],project={document:{id:'test',revision:1,paint:{animation}},scene:{sceneItems:[{label:'arm'}]},
    subscribe:()=>()=>{},origin:()=>({}),commands:async items=>{writes.push(...items);}};
  const s=createSession(project,()=>view,assert.fail);
  detach=s.attach(()=>{});
  await Promise.resolve();
  if(!s.auto)s.toggleAuto();
  s.transform('translate');
  for(const action of ['seek','select','undo','commit']){
    s.select('object','*');s.seek(1);
    controls.axis='X';scene.updateMatrixWorld(true);
    controls.pointerDown({x:0,y:0,button:0});
    controls.pointerMove({x:.1,y:0,button:-1});
    assert.equal(s.dirty,true);
    if(action==='seek')s.seek(5);
    if(action==='select')s.select('object','arm');
    if(action==='undo'){
      project.document={...structuredClone(project.document),revision:2};
      s.sync();
    }
    controls.pointerUp({button:0});
    await Promise.resolve();
    if(action!=='commit')assert.deepEqual(writes,[],action);
  }
  assert.equal(writes.length,1);
  assert.equal(writes[0].patch[0].target,'*');
  assert.equal(writes[0].patch[0].keys[0].frame,1);
});

test('inserting keys on muted and non-solo bones preserves their own values without unmuting the viewport',async t=>{
  sceneControls(t);
  for(const muted of [true,false]){
    const bones=['a','b'].map(id=>({id,name:id,object:'arm',head:[0,0,0],tail:[0,0,1],weight:0}));
    const tracks=bones.map(({id},i)=>({kind:'bone',target:id,muted,keys:[{frame:1,interpolation:'linear',values:[.2,.3,i,45,15,6]}]}));
    const animation={start:1,end:8,fps:24,bones,tracks:[...tracks,{kind:'object',target:'*',solo:!muted,
      keys:[{frame:1,interpolation:'linear',values:[0,0,0,0,0,0,1,1,1]}]}]};
    const writes=[],project={document:{id:'test',revision:1,paint:{animation}},scene:{sceneItems:[{label:'arm'}]},
      subscribe:()=>()=>{},origin:()=>({}),commands:async items=>{writes.push(...items);}};
    const view={animationFrame(pose){this.pose=pose;},setAnimationPaint(){}};
    const s=createSession(project,()=>view,assert.fail),detach=s.attach(()=>{});
    try{
      await Promise.resolve();
      s.seek(3);
      assert.deepEqual(s.values(),tracks[0].keys[0].values);
      assert.deepEqual(view.pose.find(t=>t.target==='a').values,[0,0,0,0,0,0]);
      s.save();await Promise.resolve();
      assert.deepEqual(writes[0].patch[0].keys[0].values,tracks[0].keys[0].values);
      s.select('bone','b',true);await s.save();
      assert.deepEqual(writes[1].patch.map(t=>t.keys[0].values),tracks.map(t=>t.keys[0].values));
    }finally{detach();}
  }
});

test('small object rotations keep continuous angles without keying unrelated axes',t=>{
  const {scene,root,bounds,tools,controls}=sceneControls(t);
  const current={kind:'object',target:'*'},clip={start:1,end:11,fps:24,tracks:[]};
  for(const rotation of [[0,350,0],[0,0,350],[0,120,0]]){
    const values=[0,0,0,...rotation,1,1,1],pose=[{...current,values}];
    let saved,changed;
    tools.sync({current,tool:'rotate',pose,values,clip,update(v,axes,done){
      if(done){saved=v;changed=axes;}
    }},root,bounds);
    scene.updateMatrixWorld(true);controls.axis='Z';scene.updateMatrixWorld(true);
    controls.pointerDown({x:.2,y:0,button:0});
    controls.pointerMove({x:.2,y:.01,button:-1});
    controls.pointerUp({button:0});
    assert.deepEqual(changed,[4]);
    assert.ok(Math.abs(saved[4]-rotation[1])<6,JSON.stringify(saved));
    const actual=drawPose(root,new Map(),bounds,[move('*',saved)],()=>root.matrix.clone());
    controls.object.updateMatrix();
    assert.ok(actual.elements.every((x,i)=>Math.abs(x-controls.object.matrix.elements[i])<1e-7));
  }
});

test('inserting a key does not bake strip, driver or noise results into the base a second time',async t=>{
  sceneControls(t);
  for(const kind of ['object','bone']){
    const key=(frame,x)=>({frame,interpolation:'linear',values:[x,0,0,0,0,0,...(kind==='object'?[1,1,1]:[])]});
    const track={kind,target:'arm',keys:[key(1,.2)],modifiers:{2:{noise:.1,period:8}}};
    const bones=[{id:'arm',name:'Arm',object:'arm',head:[0,0,0],tail:[0,0,1],weight:1}];
    const animation={start:1,end:8,fps:24,bones,tracks:[track],
      drivers:[{kind,target:'arm',index:1,sourceKind:kind,source:'arm',sourceIndex:1,expression:'x+.1',muted:false}],
      strips:[{name:'delta',action:{kind,target:'arm',keys:[key(1,0),key(8,.7)]},lane:0,start:1,length:8,repeat:1,influence:1,add:true,muted:false}]};
    const writes=[],project={document:{id:'test',revision:1,paint:{animation}},scene:{sceneItems:[{label:'arm'}]},
      subscribe:()=>()=>{},origin:()=>({}),commands:async items=>{writes.push(...items);}};
    const view={animationFrame(){},setAnimationPaint(){}};
    const s=createSession(project,()=>view,assert.fail),detach=s.attach(()=>{});
    try{
      await Promise.resolve();
      s.seek(5);
      const before=sampleAnimation(animation,5);
      assert.equal(before[0].values[0],.6);
      s.save();await Promise.resolve();
      const inserted=writes[0].patch[0].keys[0];
      assert.deepEqual(inserted.values,track.keys[0].values);
      const updated={...animation,tracks:[{...track,keys:[...track.keys,inserted]}]};
      assert.deepEqual(sampleAnimation(updated,5),before);
      if(s.auto)s.toggleAuto();
      const changed=s.values().slice();changed[3]=15;
      s.edit(changed,[3]);s.save();await Promise.resolve();
      const expected=track.keys[0].values.slice();expected[3]=15;
      assert.deepEqual(writes[1].patch[0].keys[0].values,expected);
      if(kind==='bone')assert.deepEqual(s.keyPose().find(t=>t.kind==='bone').values,expected);
    }finally{detach();}
  }
});

test('motion trails keep camera cuts, object ancestors and cross-track effects',t=>{
  const {scene,tools,root,bounds}=sceneControls(t);
  let line,reads=0;
  scene.traverse(node=>{if(node.isLine&&node.renderOrder===999)line=node;});
  const motion=(kind,target,x)=>({kind,target,keys:[1,3].map((frame,i)=>({
    frame,interpolation:'linear',values:kind==='camera'?[x+i,1,2,0,0,0,0,1,0,40,2,0]:[x+i,0,0,0,0,0,1,1,1]
  }))});
  const camera=motion('camera','view',4),base=motion('object','base',2);
  const arm={...motion('object','arm',3),parent:'base'};
  const clip={start:1,end:3,fps:24,tracks:[camera,base,arm],
    markers:[{frame:2,name:'Cut',camera:[9,1,2,0,0,0,0,1,0,40,2,0]}]};
  const trail=({kind,target},source)=>{
    tools.sync({current:{kind,target},clip:source,trail:true},root,bounds);
    const p=line.geometry.attributes.position;
    return Array.from({length:p.count},(_,i)=>p.getX(i));
  };
  const value=arm.keys[0].values;
  Object.defineProperty(arm.keys[0],'values',{get(){reads++;return value;}});
  assert.deepEqual(trail(camera,clip),[4,9,9]);
  assert.equal(reads,0);
  assert.deepEqual(trail(arm,clip),[6,7,8]);
  assert.ok(reads>0);
  const cached=line.geometry;
  tools.sync(null);
  assert.deepEqual(trail(arm,clip),[6,7,8]);
  assert.equal(line.geometry,cached);
  assert.deepEqual(trail(camera,{...clip,tracks:[camera,{...base,solo:true}]}),[]);
  const driver={kind:'object',target:'arm',index:0,sourceKind:'camera',source:'view',sourceIndex:0,expression:'x*2',muted:false};
  assert.deepEqual(trail(arm,{...clip,drivers:[driver]}),[11,21.5,22]);
});
