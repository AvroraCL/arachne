import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {characterBust} from './character-bust.mjs';
import {seamModel} from './mesh-seam-fixture.mjs';
import {evaluateMesh} from '../hard-surface.mjs';
import {unpack,loadPart} from '../mesh-glb.mjs';
import {sampleAnimation,restoreArchivedPaint} from '../public/paint-delivery-options.mjs';
import {attachBindings,withSkin} from '../public/animation-skin.mjs';
import {poseBasis} from '../public/animation-tools.mjs';
import {reparent} from '../public/character-rig.mjs';
import {manageWeights} from '../public/skin-weights.mjs';
import {cutLoop,mirrorDraft,relaxDraft} from '../public/retopology.mjs';
import {createMeshShading} from '../public/mesh-shading.mjs';
import {changeObjectShading} from '../public/object-shading.mjs';

const mesh=(name,positions)=>{
  const g=new T.BufferGeometry().setAttribute('position',new T.Float32BufferAttribute(positions,3));
  const m=new T.Mesh(g,new T.MeshStandardMaterial());m.name=name;m.userData.modelingId=0;return m;
};
test('Catmull-Clark preserves authored quad boundaries, UV islands and original cage',()=>{
  const m=mesh('Plane',[0,0,0,1,0,0,1,1,0,0,1,0,1,0,0,2,0,0,2,1,0,1,1,0]);
  const g=m.geometry,shade=createMeshShading(),paint={};
  g.setIndex([0,1,2,0,2,3,4,5,6,4,6,7]);g.userData.arachneFaceGroups=[0,0,2,2];
  g.setAttribute('uv',new T.Float32BufferAttribute([0,0,.4,0,.4,1,0,1,.6,0,1,0,1,1,.6,1],2));
  for(const level of [1,2,3]){
    changeObjectShading(paint,{objects:[0],mode:'smooth',subdivision:level});
    shade.draw(m,paint.objectShading,()=>{
      const {position:p,uv}=m.geometry.attributes;
      assert.equal(p.count,12*4**level);assert.equal(p.count,uv.count);
      if(level===1){assert.equal(p.getX(0),.125);assert.equal(p.getY(0),.125);}
      for(let i=0;i<p.count;i++)assert.ok(uv.getX(i)<.401||uv.getX(i)>.599);
    });
    assert.equal(m.geometry,g);assert.equal(g.attributes.position.getX(0),0);
  }
  changeObjectShading(paint,{objects:[0],mode:'flat'});
  assert.equal(paint.objectShading[0].subdivision,3);
  assert.throws(()=>changeObjectShading(paint,{objects:[0],mode:'flat',subdivision:8}));
  shade.clear();
});

test('loop cut crosses shared edges once, survives replay and leaves source untouched',async()=>{
  const draft={points:[[0,0,0],[1,0,0],[1,1,0],[0,1,0],[2,0,0],[2,1,0]],quads:[[0,1,2,3],[1,4,5,2]]};
  const cut=cutLoop(draft,[1,2],p=>p);
  assert.equal(cut.points.length,9);assert.equal(cut.quads.length,4);
  const operation={...cut,type:'retopology'},result=await evaluateMesh(seamModel(),{operation});
  const again=await evaluateMesh(result.bytes,{operation});
  const file=unpack(again.bytes);
  assert.equal(loadPart(file,0,0).faces.size,2);
  assert.equal(loadPart(file,1,0).faces.size,4);
  assert.equal(loadPart(file,2,0).faces.size,4);
  await assert.rejects(evaluateMesh(seamModel(),{operation:{...operation,quads:[[1,2,3,1]]}}));
});

test('weight tools transfer rest-space weights, respect locks and normalize',()=>{
  const m=mesh('a',[0,0,0,1,0,0,1,1,0]),dst=mesh('b',[0,0,0,0,1,0,-1,0,0]);
  dst.position.x=1;dst.updateMatrixWorld();
  const bones=[{id:'1',object:'a',weight:0,weights:{0:.8,1:.005}},{id:'2',object:'a',weight:0,weights:{1:.795,2:.8}},
    {id:'3',object:'a',weight:.2,weights:{},weightLocked:true}];
  const copy=manageWeights(bones,'a',[m],{action:'transfer',target:'b'},[dst]);
  assert.equal(copy[0].bindings.b.weights[2],1);assert.equal(copy[2],bones[2]);
  for(const action of ['clean','limit','smooth']){
    const result=manageWeights(bones,'a',[m],{action,limit:2});
    assert.equal(result[2],bones[2]);
    if(action==='smooth')assert.ok(result[0].weights[2]>0);
    else assert.equal(result[0].weights[1],undefined);
    for(let j=0;j<3;j++)assert.ok(Math.abs(result.reduce((s,b)=>s+(b.weights[j]??b.weight),0)-1)<1e-6);
  }
  const pose=attachBindings([{kind:'bone',target:'1',matrix:[[1,0,0,1],[0,1,0,0],[0,0,1,0]]}],{bones:copy});
  withSkin(dst,pose,()=>assert.equal(dst.geometry.attributes.position.getX(2),0));
  assert.equal(dst.geometry.attributes.position.getX(2),-1);
});

test('A-01 blink, smile, mouth, head and shoulder isolate unrelated landmarks after archive restore',async()=>{
  const {positions,zones,clip}=await characterBust();
  const restored=restoreArchivedPaint({layers:[],assets:{},animation:clip}).animation;
  const m=mesh('Aoi',positions);
  for(const [frame,move,still] of [[13,'lashes.L','brow.L'],[13,'lashes.R','brow.R'],[27,'mouth','iris.L'],[43,'mouth','brow.R'],[69,'brow.L','collar'],[94,'pad.L','pad.R']]){
    withSkin(m,attachBindings(sampleAnimation(restored,frame),restored),()=>{
      const p=m.geometry.attributes.position.array;
      const delta=zone=>{
        const [a,b]=zones[zone];let max=0;
        for(let i=a*3;i<b*3;i++)max=Math.max(max,Math.abs(p[i]-positions[i]));
        return max;
      };
      assert.ok(delta(move)>.025,frame+' '+move);assert.ok(delta(still)<1e-5,frame+' '+still);
    });
  }
});
test('local roll matches viewport, FK obeys limits, hierarchy rejects cycles and cross-rig parenting',async()=>{
  const {clip}=await characterBust();
  const b=clip.bones[2];b.roll=32;
  const t=clip.tracks.find(t=>t.target===b.id);
  t.keys=[{frame:1,values:[.2,.3,.4,81,0,0],interpolation:'smooth'}];
  const pose=sampleAnimation(clip,1),p=pose.find(p=>p.target===b.id);
  assert.equal(p.values[3],32);
  const {center,base}=poseBasis(b,pose);
  const a=new T.Vector3(.2,.3,.4).applyQuaternion(base).add(center);
  const m=new T.Matrix4().set(...p.matrix.flat(),0,0,0,1);
  const v=new T.Vector3(...b.head).applyMatrix4(m);
  assert.ok(a.distanceTo(new T.Vector3(v.x,v.z,-v.y))<1e-7);
  assert.throws(()=>reparent(clip.bones,'body','head'));
  assert.equal(reparent(clip.bones,'head','right').at(-1).id,'head');
  clip.armatures.push({id:'extra',name:'Extra',collections:[]});
  b.armature='extra';b.collection='';
  assert.throws(()=>sampleAnimation(clip,1));
});

test('重拓扑沿 X 补全并焊接中线，贴面松弛保留开放边界',async()=>{
  const half={points:[[0,0,0],[1,0,0],[1,1,0],[0,1,0]],quads:[[0,1,2,3]]};
  const full=mirrorDraft(half);
  assert.equal(full.points.length,6);
  assert.equal(full.quads.length,2);
  assert.throws(()=>mirrorDraft(full));
  const file=unpack((await evaluateMesh(seamModel(),{operation:{type:'retopology',...full}})).bytes);
  assert.equal(loadPart(file,1).faces.size,2);
  const draft={points:Array.from({length:9},(_,i)=>[i%3+(i===4?.4:0),Math.floor(i/3),0]),
    quads:[[0,1,4,3],[1,2,5,4],[3,4,7,6],[4,5,8,7]]};
  const next=relaxDraft(draft,p=>p);
  assert.equal(next.points[4][0],1.2);
  assert.deepEqual(next.points[1],draft.points[1]);
  assert.deepEqual(relaxDraft(draft,()=>[0,0,20]),draft);
});

test('sparse smoothing shares split vertices within a primitive and invalidates changed geometry',()=>{
  const a=mesh('a',[0,0,0,1,0,0,0,1,0,0,0,0,2,0,0,0,2,0]);
  const b=mesh('a',[0,0,0,1,0,0,0,1,0]);
  const bones=[{object:'a',weight:1,weights:{4:0}},{object:'a',weight:0,weights:{4:1}}];
  const run=()=>manageWeights(bones,'a',[a,b],{action:'smooth'})[1].weights;
  assert.equal(run()[0],.125);
  assert.equal(run()[6],undefined);
  const p=a.geometry.attributes.position;
  p.setX(3,3);p.needsUpdate=true;
  assert.equal(run()[0],undefined);
  assert.equal(run()[3],.25);
  const locked={object:'a',weight:.7,weightLocked:true};
  assert.throws(()=>manageWeights([...bones,locked,locked],'a',[a],{action:'limit'}),/锁定/);
});

test('surface transfer blends barycentric influences and leaves locked destination weights intact',()=>{
  const src=mesh('a',[0,0,0,1,0,0,0,1,0]),dst=mesh('b',[.25,.25,1,.5,0,0,0,1,0]);
  const bones=[0,1,2].map(i=>({id:String(i),object:'a',weight:0,weights:{[i]:1}}));
  bones.push({id:'fixed',object:'b',weightLocked:true,weight:.2,weights:{}});
  const result=manageWeights(bones,'a',[src],{action:'transfer',surface:true,target:'b'},[dst]);
  assert.equal(result[3],bones[3]);
  assert.deepEqual(result.slice(0,3).map(b=>b.bindings.b.weights[0]),[.4,.2,.2]);
});
