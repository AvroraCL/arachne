import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {sculptDab} from '../public/uv-selection-geometry.mjs';
import {automaticWeights,moveJoint,addJoint} from '../public/character-rig.mjs';
import {attachBindings,withSkin} from '../public/animation-skin.mjs';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';
import {characterHead,faceAction} from './character-head.mjs';

test('six sculpt brushes, reflected grab, clipping and mask',()=>{
  const rows=new Float64Array([.2,0,0,0,0,1,0,-.2,0,0,0,0,1,0,0,.1,0,0,0,1,0]);
  const args=[.2,0,0,-.45,0,0,0,0,1,1,1,1,.001];
  for(let k=0;k<6;k++){
    const r=rows.slice();
    sculptDab(r,[0,1,2],args,k);
    assert.notDeepEqual(r,rows);
    assert.ok(Math.abs(r[0]+r[7])<1e-10);
    if(k===0)assert.equal(r[0],0);
    if(k===5){
      sculptDab(r,[],args,0);
      assert.equal(r[0],.2);assert.equal(r[6],1);
    }
  }
});

test('joint editing propagates connected tips and retains mirror parents',()=>{
  const root={id:'root',name:'head',head:[0,0,0],tail:[0,0,1],object:'Iris'};
  const c=addJoint({bones:[root],tracks:[]},root,'extrude',1);
  const [base,tip]=moveJoint(c.bones,'root','tail',[.2,0,1]);
  assert.deepEqual(tip.head,base.tail);
  const next=addJoint({...c,bones:[base,tip]},tip,'mirror',1);
  assert.equal(next.bones.at(-1).parent,root.id);
  assert.equal(next.bones.at(-1).head[0],-.2);
  assert.equal(next.bones.at(-1).weight,0);
});

test('I-01 automatic skin isolates forehead, respects locks and normalizes',async()=>{
  const {positions,zones}=await characterHead(),clip=faceAction(zones);
  const mesh=new T.Mesh(new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(positions,3)));
  const [head,jaw]=automaticWeights([mesh],clip.bones.slice(1,3),'Iris');
  const range=name=>Array.from({length:zones[name][1]-zones[name][0]},(_,i)=>i+zones[name][0]);
  for(const i of range('brow'))assert.equal(jaw.weights[i]??0,0);
  for(const i of range('jaw'))assert.ok(jaw.weights[i]>.5);
  const lock={...clip.bones[0],weightLocked:true,weight:.2,weights:{}};
  const [a,b,c]=automaticWeights([mesh],[head,jaw,lock],'Iris');
  assert.equal(c,lock);
  for(let i=0;i<positions.length/3;i++)assert.ok(Math.abs((a.weights[i]??0)+(b.weights[i]??0)-.8)<1e-6);
});

test('I-01 evaluated blink, jaw and head action preserves lower lids, brow and neck',async()=>{
  const {positions,zones}=await characterHead(),clip=faceAction(zones);
  const mesh=new T.Mesh(new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(positions,3)));
  mesh.userData.modelingId=0;mesh.name='Iris';
  for(const [frame,move,still] of [[13,'lid.L','lower.L'],[13,'lid.R','lower.R'],[32,'jaw','brow'],[63,'brow','neck']]){
    const pose=attachBindings(sampleAnimation(clip,frame),clip);
    withSkin(mesh,pose,()=>{
      const p=mesh.geometry.attributes.position;
      function extent(name){
        const [lo,hi]=zones[name];let d=0;
        for(let j=lo*3;j<hi*3;j++)d=Math.max(d,Math.abs(p.array[j]-positions[j]));
        return d;
      }
      assert.ok(extent(move)>.1,move);
      assert.equal(extent(still),0,still);
    });
  }
});

test('X mirror transforms selected vertex, supports cancellation and clips a crossing pair',async()=>{
  const {symmetricEdit,seamWeld}=await import('../public/character-sculpt.mjs');
  const g=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute([.2,0,0,-.2,0,0,0,1,0],3));
  const obj=new T.Mesh(g);obj.userData={modelingMesh:0,original:{userData:{modelingPrimitive:'0:0'}}};
  const start=()=>symmetricEdit({parts:[obj],targets:[{mesh:0,vertices:[0]}],edit:m=>m.geometry,context:{updateModelBounds(){}}});
  const edit=start();edit.move(new T.Matrix4().makeTranslation(.1,.5,0));
  const a=g.attributes.position;
  assert.equal(a.getX(0),-a.getX(1));assert.equal(a.getY(1),.5);
  edit.finish(false);assert.equal(a.getY(0),0);assert.equal(a.getY(1),0);
  const next=start();next.move(new T.Matrix4().makeTranslation(-.3,0,0));
  const {step}=next.finish(true);
  assert.equal(a.getX(0),0);assert.equal(a.getX(1),0);
  assert.deepEqual(seamWeld(step,[obj],0).vertices,[0,1]);
});

test('压平、绘制和扭转笔刷受遮罩约束',()=>{
  for(const tool of [6,7,8]){
    const r=new Float64Array([.25,0,.1,0,0,1,0,.25,0,.1,0,0,1,1]);
    const before=r.slice();
    sculptDab(r,[],[0,0,0,0,0,0,0,0,1,1,.5,0,0],tool);
    assert.deepEqual(r.slice(7),before.slice(7));
    if(tool===6)assert.ok(r[2]<before[2]);
    if(tool===7)assert.ok(r[2]>before[2]);
    if(tool===8)assert.ok(r[1]>0);
  }
});

test('sparse bone search handles long segments and source-order ties across branches',async()=>{
  const {nearestSegmentWeights}=await import('../public/uv-selection-geometry.mjs');
  const segments=Array.from({length:40},(_,i)=>[i+10,0,0,i+11,0,0]);
  for(const i of [2,6,12,18,32])segments[i]=[1,0,0,1,0,0];
  segments[39]=[-1000,0,0,0,0,0];
  const row=nearestSegmentWeights([0,0,0],segments.flat(),2);
  assert.deepEqual([...row.filter((_,i)=>i%2===0)],[39,6,12,18]);
  assert.deepEqual([...row.filter((_,i)=>i%2===1)],[.4,.2,.2,.2]);
});

test('多物体对称按各自局部平面处理，相同局部坐标互不串联',async()=>{
  const {symmetricEdit}=await import('../public/character-sculpt.mjs');
  const parts=[1,2,3].map((scale,i)=>{
    const g=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute([.2,0,0,-.2,0,0,0,1,0],3));
    const m=new T.Mesh(g);m.userData.modelingMesh=i;m.scale.setScalar(scale);m.updateMatrixWorld();return m;
  });
  const start=()=>symmetricEdit({parts,ownerOf:m=>m,targets:[0,1].map(mesh=>({mesh,vertices:[0]})),
    edit:m=>m.geometry,context:{updateModelBounds(){}}});
  for(const accept of [false,true]){
    const g=start();g.move(new T.Matrix4().makeTranslation(0,.5,0));
    assert.deepEqual(parts.map(p=>p.geometry.attributes.position.getY(1)),[.5,.25,0]);
    const {step}=g.finish(accept);
    if(accept)assert.deepEqual(step.targets.map(t=>t.mesh),[0,1]);
    else assert.ok(parts.every(p=>p.geometry.attributes.position.getY(1)===0));
  }
});
