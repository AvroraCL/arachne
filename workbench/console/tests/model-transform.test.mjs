import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {createModelTransform,worldAxes,constraintSegment,modelPivotPoint,numericModelDelta} from '../public/paint-model-transform.mjs';
import {modelEditPivotGeometry} from '../public/uv-selection-geometry.mjs';

const pivot=new THREE.Vector3(),camera=new THREE.OrthographicCamera(-5,5,5,-5,.1,100);camera.position.set(0,0,10);camera.lookAt(0,0,0);camera.updateMatrixWorld(true);
const rect={left:0,top:0,width:1000,height:1000};
const localFrame=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI/2).multiply(worldAxes);
const make=(tool='translate',extra={})=>createModelTransform({tool,pivot,orientation:'global',localFrame,camera,rect,pointer:{clientX:600,clientY:500},...extra});
const key=(session,key,extra={})=>session.key({key,...extra});
const near=(a,b)=>assert.ok(a.distanceTo(new THREE.Vector3(...b))<1e-8,a.toArray().join(','));
const atOrigin=session=>pivot.clone().applyMatrix4(session.result());
const move=(session,x,y,extra={})=>session.move({clientX:x,clientY:y,...extra});

test('modal move follows screen plane, with Shift precision and Ctrl increments',()=>{
  const s=make();move(s,650,475);near(atOrigin(s),[.5,.25,0]);
  move(s,650,475,{shiftKey:true});near(atOrigin(s),[.05,.025,0]);
  move(s,653,473,{ctrlKey:true});near(atOrigin(s),[.5,.3,0]);
  assert.equal(s.describe().tool,'translate');
});

test('geometry snapping respects axes, base changes, temporary bypass and typed dimensions',()=>{
  const s=make('translate',{snap:{enabled:true,target:'vertex',translate:.25}});
  try{
    assert.equal(s.target,'vertex');
    move(s,637,489);near(atOrigin(s),[.37,.11,0]);
    s.rebase();near(atOrigin(s),[0,0,0]);
    s.snap(new THREE.Vector3(.387,.165,-.021));near(atOrigin(s),[.387,.165,-.021]);
    key(s,'x');near(atOrigin(s),[.387,0,0]);
    key(s,'x');near(atOrigin(s),[0,0,-.021]);
    key(s,'x');key(s,'Z',{shiftKey:true});near(atOrigin(s),[.387,0,-.021]);
    s.modifiers({ctrlKey:true});assert.equal(s.target,null);near(atOrigin(s),[0,0,0]);
    s.modifiers({});s.snap(new THREE.Vector3(1,2,3));
    for(const c of '25mm')key(s,c);
    assert.equal(s.target,null);near(atOrigin(s),[.025,0,0]);
  }finally{s.dispose();}
});

test('axis cycles chosen frame, alternate local frame, then unconstrained without changing defaults',()=>{
  const s=make();key(s,'x');key(s,'2');near(atOrigin(s),[2,0,0]);assert.equal(s.describe().orientation,'global');
  key(s,'x');near(atOrigin(s),[0,0,-2]);assert.equal(s.describe().orientation,'local');
  key(s,'x');assert.equal(s.describe().axis,null);near(atOrigin(s),[2,0,0]);
  const l=make('translate',{orientation:'local'});key(l,'x');key(l,'3');near(atOrigin(l),[0,0,-3]);key(l,'x');near(atOrigin(l),[3,0,0]);
});

test('C removes axis and plane constraints, keeping units and the chosen frame',()=>{
  const scale=make('scale',{orientation:'local'}),move=make(),rotate=make('rotate');
  try{
    for(const c of ['x','x','2'])key(scale,c);
    assert.equal(scale.describe().orientation,'global');
    assert.equal(key(scale,'c'),true);
    assert.equal(scale.describe().orientation,'local');
    assert.deepEqual(scale.guide(),[]);
    near(new THREE.Vector3(1,2,3).applyMatrix4(scale.result()),[2,4,6]);
    key(move,'z',{shiftKey:true});key(move,'c');
    assert.equal(move.describe().axis,null);
    assert.equal(move.describe().exclude,false);
    for(const c of ['y','2','c'])key(move,c);
    assert.equal(move.result(),null);
    key(move,'m');near(atOrigin(move),[0,0,-.02]);
    for(const c of ['x','9','0','c'])key(rotate,c);
    assert.equal(rotate.describe().axis,null);
    near(new THREE.Vector3(1,0,0).applyMatrix4(rotate.result()),[0,-1,0]);
  }finally{for(const state of [scale,move,rotate])state.dispose();}
});

test('plane locks and direct component entry preserve excluded axes',()=>{
  const s=make();key(s,'Z',{shiftKey:true});key(s,'2');near(atOrigin(s),[2,0,0]);key(s,'Tab');key(s,'3');near(atOrigin(s),[2,0,-3]);
  assert.equal(s.guide().length,2);assert.ok(s.guide().every(a=>a.axis!=='Z'));
  const yz=make();key(yz,'X',{shiftKey:true});for(const k of ['2','Tab','3'])key(yz,k);near(atOrigin(yz),[0,3,-2]);
  const values=make();for(const k of ['1','Tab','2','Tab','3'])key(values,k);near(atOrigin(values),[1,3,-2]);
  key(values,'Delete');near(atOrigin(values),[0,0,0]);
  key(values,'-');assert.equal(values.result(),null);key(values,'0');key(values,'.');key(values,'5');near(atOrigin(values),[-.5,0,0]);
});

test('numeric transform state keeps component editing, signed decimal input, and validation in sync',()=>{
  const s=make();
  try{
    for(const k of ['2','Tab','-'])assert.equal(key(s,k),true);
    assert.equal(s.result(),null);
    assert.match(s.describe().error,/继续输入/);
    for(const k of ['0',',','5'])key(s,k);
    near(atOrigin(s),[2,0,.5]);
    assert.match(s.describe().label,/2, \[-0\.5\], ·/);
    assert.equal(s.describe().error,'');
    key(s,'Tab',{shiftKey:true});key(s,'Backspace');key(s,'+');key(s,'3');
    near(atOrigin(s),[3,0,.5]);
    key(s,'Delete');
    near(atOrigin(s),[0,0,0]);
    assert.equal(key(s,'q'),false);
  }finally{s.dispose();}
});

test('scale accepts uniform and constrained numeric factors, mirrors, and rejects singular values',()=>{
  const s=make('scale');key(s,'2');near(new THREE.Vector3(1,2,3).applyMatrix4(s.result()),[2,4,6]);
  key(s,'z');near(new THREE.Vector3(1,2,3).applyMatrix4(s.result()),[1,4,3]);
  key(s,'Delete');key(s,'0');assert.equal(s.result(),null);assert.match(s.describe().error,/缩放/);
  key(s,'Delete');key(s,'-');key(s,'1');near(new THREE.Vector3(1,2,3).applyMatrix4(s.result()),[1,-2,3]);
  const mouse=make('scale');move(mouse,650,500);near(new THREE.Vector3(1,2,3).applyMatrix4(mouse.result()),[1.5,3,4.5]);
});

test('rotation uses selected world/local axes and unwrapped mouse angles',()=>{
  const s=make('rotate');key(s,'x');key(s,'9');key(s,'0');near(new THREE.Vector3(0,1,0).applyMatrix4(s.result()),[0,0,1]);
  key(s,'x');near(new THREE.Vector3(0,1,0).applyMatrix4(s.result()),[1,0,0]);
  const mouse=make('rotate');for(let deg=10;deg<=450;deg+=10){const radians=deg*Math.PI/180;move(mouse,500+100*Math.cos(radians),500+100*Math.sin(radians));}
  near(new THREE.Vector3(1,0,0).applyMatrix4(mouse.result()),[0,-1,0]);assert.match(mouse.describe().label,/450/);
});

test('perspective movement and view-aligned axis fallback remain finite and respect the axis',()=>{
  const perspective=new THREE.PerspectiveCamera(40,1,.1,100);perspective.position.set(3,4,7);perspective.lookAt(0,0,0);perspective.updateMatrixWorld(true);
  const s=make('translate',{camera:perspective});key(s,'y');move(s,630,520);const p=atOrigin(s);assert.ok(p.toArray().every(Number.isFinite));assert.ok(Math.abs(p.x)+Math.abs(p.y)<1e-9);
  const aligned=make();key(aligned,'y');move(aligned,600,450);assert.ok(atOrigin(aligned).toArray().every(Number.isFinite));
});

test('constraint guides clip to both camera types before rendering, including segments crossing the near plane',()=>{
  const perspective=new THREE.PerspectiveCamera(40,1.6,.1,30);perspective.position.set(3,2,5);perspective.lookAt(0,0,0);perspective.updateMatrixWorld(true);
  for(const view of [camera,perspective])for(const direction of [new THREE.Vector3(1,0,0),new THREE.Vector3(0,1,0),new THREE.Vector3(0,0,1)]){
    const endpoints=constraintSegment(view,pivot,direction);assert.ok(endpoints);
    for(const point of endpoints){const projected=point.clone().project(view);assert.ok(projected.toArray().every(n=>Math.abs(n)<=1.00001));}
    assert.ok(endpoints[0].distanceTo(endpoints[1])>0);
  }
  assert.equal(constraintSegment(camera,new THREE.Vector3(0,20,0),new THREE.Vector3(1,0,0)),null);
});


test('bounds and median pivots give distinct rotations for uneven selections',()=>{
  const points=[[0,0,0],[1,1,0],[8,3,0]].map(coords=>new THREE.Vector3(...coords));
  const median=modelPivotPoint(points,'median'),bounds=modelPivotPoint(points,'bounds');
  near(median,[3,4/3,0]);near(bounds,[4,1.5,0]);
  near(modelPivotPoint([],'bounds'),[0,0,0]);
  function* meshPoints(){
    const point=new THREE.Vector3();
    for(let i=0;i<=4096;i++)yield point.set(i,-i,3);
  }
  near(modelPivotPoint(meshPoints(),'median'),[2048,-2048,3]);
  const active=points.at(-1);
  near(active.clone().applyMatrix4(numericModelDelta('rotate',[0,0,90],active)),active.toArray());
  assert.ok(active.distanceTo(active.clone().applyMatrix4(numericModelDelta('rotate',[0,0,90],median)))>1);
});

test('edit pivots weight source aliases once and keep local welds scoped to their primitive',()=>{
  const welded=[];
  const first={
    world:new THREE.Matrix4().makeTranslation(2,1,0),
    position:new THREE.Float32BufferAttribute([0,0,0,0,5,0,4,7,1,10,0,0],3),
    sources:[80,-1,-1,99],weld:()=>{welded.push(1);return [0,1,1,3];},meshId:1,ownerId:15
  };
  const second={
    world:new THREE.Matrix4().makeScale(-2,1,1).setPosition(10,-1,1),
    position:new THREE.Float32BufferAttribute([0,0,0,1,1,0,2,3,1],3),
    sources:[80,-1,95],weld:()=>{welded.push(2);return [0,1,2];},meshId:2,ownerId:15
  };
  const acrossBatches=new Uint32Array(4099);
  acrossBatches.set([1,2],4097);
  const entries=[{mesh:first,indices:acrossBatches},{mesh:second,indices:[0,1,2]},{mesh:first,indices:[3]}];
  const describe=mesh=>mesh;
  for(const {position} of [first,second])
    position.getX=position.getY=position.getZ=()=>assert.fail('dense pivot batches should read vertices in Rust');
  assert.deepEqual(modelEditPivotGeometry(entries,describe,false),[6,2,3*(1/5)]);
  assert.deepEqual(welded,[1,2]);
  assert.deepEqual(modelEditPivotGeometry(entries,describe,true),[7,3,1]);
  assert.deepEqual(modelEditPivotGeometry(entries.slice(-1),describe,false),[12,1,0]);
  assert.deepEqual(modelEditPivotGeometry([],describe,true),[0,0,0]);
  assert.deepEqual(welded,[1,2,1,2]);

  const coordinates=new Float32Array(39);
  coordinates.set([12,6,0],36);
  const separated={
    world:new THREE.Matrix4(),position:new THREE.Float32BufferAttribute(coordinates,3),
    sources:Array.from({length:13},(_,i)=>i===1?-1:i),
    weld:()=>assert.fail('unselected vertices must not require welds'),meshId:3,ownerId:15
  };
  assert.deepEqual(modelEditPivotGeometry([{mesh:separated,indices:[0,12]}],describe,false),[6,3,0]);
});

test('edit pivot keeps sparse and dense aliases stable across unequal material batches',()=>{
  const part=(meshId,ownerId,sources,x)=>({
    world:new THREE.Matrix4(),meshId,ownerId,sources,
    position:new THREE.Float32BufferAttribute(x.flatMap(value=>[value,0,0]),3),
    weld:()=>assert.fail('all selected rows have source IDs'),
  });
  const entries=[
    {mesh:part(1,9,[32],[2]),indices:[0]},
    {mesh:part(2,9,[31,32,2147483647],[4,100,8]),indices:[0,1,2,2]},
    {mesh:part(3,10,[32],[10]),indices:[0]},
  ];
  assert.deepEqual(modelEditPivotGeometry(entries,x=>x,false),[6,0,0]);
  assert.deepEqual(modelEditPivotGeometry(entries,x=>x,true),[6,0,0]);
});

test('model transform accepts local unit suffixes on individual components and explicit sizes bypass snap',()=>{
  const m=make('translate',{snap:{enabled:true,translate:1}});
  for(const k of ['2','5','m','m','Tab','2','c'])key(m,k);
  assert.equal(m.result(),null);
  for(const k of ['m','Tab','-','3','m'])key(m,k);
  near(atOrigin(m),[.025,-3,-.02]);
  const s=make('scale');for(const k of '125%')key(s,k);
  near(new THREE.Vector3(1,2,0).applyMatrix4(s.result()),[1.25,2.5,0]);
  const r=make('rotate');for(const k of 'z1rad')key(r,k);
  near(new THREE.Vector3(1,0,0).applyMatrix4(r.result()),[Math.cos(1),0,-Math.sin(1)]);
});

test('persistent step is relative and Ctrl temporarily inverts the chosen setting',()=>{
  const m=make('translate',{snap:{enabled:true,translate:.25}});
  move(m,653,473);near(atOrigin(m),[.5,.25,0]);
  move(m,653,473,{ctrlKey:true});near(atOrigin(m),[.53,.27,0]);
  move(m,653,473,{shiftKey:true});near(atOrigin(m),[.05,.025,0]);
  key(m,'x');key(m,'1');key(m,'c');key(m,'m');near(atOrigin(m),[.01,0,0]);
});

import {transformValues} from '../public/last-transform.mjs';
test('F9 recovers the signed transform in its original basis around an offset pivot',()=>{
  const center=new THREE.Vector3(2,-.4,6);
  for(const basis of [worldAxes,new THREE.Quaternion().setFromEuler(new THREE.Euler(.1,.3,.7))]){
    for(const [kind,values] of [['translate',[.01,0,-2]],['scale',[-2,3,.2]],['rotate',[30,-20,5]]]){
      const delta=numericModelDelta(kind,values,center,basis);
      const result=transformValues(delta,{kind,center,basis});
      assert.ok(result.every((v,i)=>Math.abs(v-values[i])<1e-8));
    }
  }
});

test('F9 keeps entered rotations across Euler branches and whole turns only for matching matrices',()=>{
  const frame={kind:'rotate',center:new THREE.Vector3(.4,2,3),basis:worldAxes};
  for(const angles of [[0,135,0],[0,0,-450],[310,-110,425]]){
    const delta=numericModelDelta('rotate',angles,frame.center,frame.basis);
    assert.deepEqual(transformValues(delta,{...frame,angles}),angles);
    assert.notDeepEqual(transformValues(delta,{...frame,angles:[0,2,0]}),[0,2,0]);
  }
});
