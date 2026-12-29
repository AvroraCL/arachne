import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {fitWindow,frameWindow,moveWindow} from '../public/animation-sheet.mjs';
import {centerFrame,keyWindow,curveTicks} from '../public/animation-navigation.mjs';

test('graph value labels stay evenly spaced when the bottom editor is short',()=>{
  assert.deepEqual(curveTicks(-.0663,.4563,40).map(t=>t.label),['0','0.25']);
  assert.deepEqual(curveTicks(0,1,0),[]);
  assert.deepEqual(curveTicks(0,0,120),[]);
  for(const [a,b] of [[-1,1],[-.00014,.001],[100.015,100.115],[-100000,100000],[.0001,.1]]){
    for(const height of [1,17,18,27,41,100,201,680,2160]){
      const ticks=curveTicks(a,b,height);
      assert.ok(ticks.length);
      assert.equal(new Set(ticks.map(t=>t.label)).size,ticks.length);
      for(const [i,t] of ticks.entries()){
        assert.ok(t.value>=a-1e-12&&t.value<=b+1e-12);
        if(i)assert.ok((t.value-ticks[i-1].value)*height/(b-a)>=17.99999);
      }
    }
  }
});
import {channelKey,arrangeKeys,splitKeys,keyId,markKey,visibleKeyIds,invertKeys,selectColumns,visibleClipboard,withCurveHandle,segmentHandles} from '../public/animation-keys.mjs';
import {applyProjectRender,sampleAnimation,animationFrames,animationCurve,animationCurves,restoreArchivedPaint} from '../public/paint-delivery-options.mjs';
import {drawPose,animatedLights} from '../public/animation-view.mjs';
import {keyed,blankClip} from '../public/animation-session.mjs';
import {leaves,workspacePreset} from '../public/workspace-state.mjs';

test('column and inverse selections preserve sparse axes, filters, and track locks',()=>{
  const a={kind:'object',target:'one',keys:[
    {frame:1,values:[0,1,2]},{frame:20,channels:[1,2]},{frame:30,channels:[2]}]};
  const b={...a,target:'two'},locked={...a,target:'other',locked:true};
  const tracks=[a,b,locked],parts=new Set([keyId(a,1),keyId(a,20,1)]);
  const next=invertKeys(tracks,null,parts);
  assert.deepEqual(next,new Set([keyId(a,20,2),keyId(a,30),keyId(b,1),keyId(b,20),keyId(b,30)]));
  assert.deepEqual(invertKeys(tracks,null,next),parts);
  assert.deepEqual(invertKeys([a],1,new Set([keyId(a,1,1)])),new Set([keyId(a,20,1)]));
  assert.deepEqual(selectColumns(tracks,null,parts),new Set([keyId(a,1),keyId(b,1),keyId(a,20),keyId(b,20)]));
  assert.deepEqual(selectColumns(tracks,null,parts,n=>n===30),new Set([...parts,keyId(a,30),keyId(b,30)]));
  assert.deepEqual(selectColumns([a],1,new Set(),n=>n===30),new Set());
  assert.deepEqual(parts,new Set([keyId(a,1),keyId(a,20,1)]));
});
test('time framing fits visible keys, but centers a single key without losing zoom',()=>{
  const current={start:20.5,end:70.5};
  const t={kind:'object',target:'1',keys:[{frame:0,channels:[0]},{frame:41,channels:[1]},{frame:130,channels:[0]}]};
  const locked={locked:true,keys:[{frame:580}]};
  const all=keyWindow(current,[t,locked]);
  assert.ok(all.start<0&&all.end>580);
  const x=keyWindow(current,[t],0);
  assert.ok(x.start<0&&x.end>130&&x.end<140);
  assert.deepEqual(keyWindow(current,[t],1),{start:16,end:66});
  assert.equal(keyWindow(current,[t],2),null);
  assert.equal(keyWindow(current,[t],null,new Set()),null);
  assert.deepEqual(keyWindow(current,[t],null,new Set([keyId(t,130,0)])),{start:105,end:155});
  assert.deepEqual(centerFrame(current,0),{start:-25,end:25});
});
test('graph selection and clipboard respect the active component, visibility, sparse keys and locks',()=>{
  const t={kind:'object',target:'arm',keys:[
    {frame:3,values:[1,2,3],curves:{0:{mode:'auto'},1:{mode:'linear'}}},
    {frame:5,values:[3,2,1],channels:[1,2]}
  ]};
  const other={...t,target:'leg'},locked={...t,target:'head',locked:true};
  const all=visibleKeyIds([t,other,locked]);
  assert.equal(all.size,4);
  const incoming=new Set([...all,keyId(locked,3)]);
  assert.deepEqual([...visibleKeyIds([t,locked],0,incoming)],[keyId(t,3,0)]);
  const parts=new Set([keyId(t,5,1),keyId(other,5,2)]);
  assert.deepEqual(visibleKeyIds([t],0,parts),new Set());
  assert.deepEqual([...visibleKeyIds([t],undefined,parts)],[keyId(t,5,1)]);
  const {picked}=splitKeys({tracks:[t,other,locked]},all,true);
  const pasted=visibleClipboard(picked,[t],0);
  assert.equal(pasted.length,1);
  assert.deepEqual(pasted[0].key.channels,[0]);
  assert.deepEqual(Object.keys(pasted[0].key.curves),['0']);
  assert.equal(t.keys[0].channels,undefined);
  assert.equal(picked.length,4);
});

test('a left curve handle changes the last keyed segment, skipping unrelated sparse channels',()=>{
  const track={kind:'object',target:'*',keys:[{frame:1},{frame:2,channels:[1]},{frame:5,curves:{0:{right:[.25,2]}}}]};
  const preview=withCurveHandle(track,5,0,'left',[.25,-2]);
  assert.deepEqual(preview.keys[0].curves,{0:{mode:'bezier'}});
  assert.equal(preview.keys[1],track.keys[1]);
  assert.deepEqual(preview.keys[2].curves[0],{mode:'bezier',left:[.25,-2],right:[.25,2]});
  assert.equal(track.keys[0].curves,undefined);
  assert.equal(track.keys[2].curves[0].left,undefined);
});
test('dragging an incoming handle does not re-time any following segment',()=>{
  const sample=(track,frame)=>sampleAnimation({...blankClip(),tracks:[track]},frame)[0].values;
  for(const interpolation of ['step','linear','smooth','bezier']){
    const track={kind:'opacity',target:'alpha',keys:[
      {frame:1,values:[.1],interpolation:'bezier',ease:[.25,.75]},
      {frame:41,values:[.5],interpolation,ease:[.4,.8]},
      {frame:81,values:[.9],interpolation:'linear'}
    ]};
    const left=withCurveHandle(track,41,0,'left',[.3,.12]);
    const right=withCurveHandle(track,1,0,'right',[.3,.05]);
    const handles=segmentHandles(track.keys[0],track.keys[1],0);
    assert.deepEqual(handles,{right:[1/3,.1],left:[1/3,-.1]});
    assert.deepEqual(left.keys[0].curves[0].right,handles.right);
    assert.deepEqual(right.keys[1].curves[0].left,handles.left);
    assert.notDeepEqual(sample(left,21),sample(track,21));
    for(const n of [41,51,61,71,81]){
      assert.deepEqual(sample(left,n),sample(track,n));
      assert.deepEqual(sample(right,n),sample(track,n));
    }
    assert.equal(track.keys[1].curves,undefined);
  }
});
test('an incoming-only handle keeps the following packed camera orbit',()=>{
  const vec=(x,z)=>[x,2,z,0,0,0,0,1,0,40,1,0];
  const camera={kind:'camera',target:'view',keys:[
    {frame:1,values:vec(2,1),interpolation:'bezier'},
    {frame:41,values:vec(3,0),interpolation:'orbit'},
    {frame:81,values:vec(0,3),interpolation:'linear'}
  ]};
  const next=withCurveHandle(camera,41,0,'left',[.2,-.5]);
  const point=t=>sampleAnimation({...blankClip(),tracks:[t]},51);
  assert.deepEqual(point(next),point(camera));
});

test('subtracting a component preserves its selected siblings and respects sparse channels',()=>{
  const t={kind:'object',target:'*'},key={frame:7,channels:[0,2],values:[1,2,3]};
  const set=new Set([keyId(t,7)]);
  markKey(set,{t,key,axis:0},'toggle');
  assert.deepEqual([...set],[keyId(t,7,2)]);
  markKey(set,{t,key},'add');
  assert.deepEqual([...set],[keyId(t,7)]);
  markKey(set,{t,key,axis:2},'subtract');
  assert.deepEqual([...set],[keyId(t,7,0)]);
  markKey(set,{t,key},'subtract');
  assert.equal(set.size,0);
});

test('timeline navigation preserves fractional anchors beyond both clip edges',()=>{
  const clip={start:1,end:121};
  const zoom=frameWindow(clip,clip,2,.25);
  assert.deepEqual(zoom,{start:16,end:76});
  assert.deepEqual(moveWindow(clip,zoom,-300),{start:-284,end:-224});
  assert.deepEqual(moveWindow(clip,zoom,300),{start:316,end:376});
  assert.deepEqual(moveWindow(clip,zoom,.125),{start:16.125,end:76.125});
  assert.deepEqual(frameWindow(clip,zoom,.1,.75),{start:-389,end:211});
  assert.deepEqual(frameWindow(clip,clip,100,1),{start:119,end:121});
  const home=fitWindow(clip);
  assert(home.start<clip.start&&home.end>clip.end);
  const anchor=.217,at=r=>r.start+(r.end-r.start)*anchor;
  const out=frameWindow(clip,home,.65,anchor);
  assert(Math.abs(at(out)-at(home))<1e-9);
  assert(Math.abs(frameWindow(clip,out,1/.65,anchor).start-home.start)<1e-9);
  const single={start:0,end:0};
  assert.deepEqual(frameWindow(single,single,2,.5),{start:-2,end:2});
  assert.deepEqual(clip,{start:1,end:121});
});

const insert=(clip,target,frame,v)=>keyed(clip,target,{frame,values:v,interpolation:'linear'});
const target={kind:'opacity',target:'paint'};

test('animation workspace has a viewport, outliner, inspector and timeline',()=>{
  assert.deepEqual(leaves(workspacePreset('animation')).map(n=>n.editor),['viewport','timeline','scene','motion']);
});
test('a Rust graph batch matches each single axis at subframes, keeping the requested order',()=>{
  const keys=[1,14,60].map(frame=>({frame,values:[frame,frame/2,-frame,0,0,0,1,1,1],
    interpolation:'linear',...(frame===14?{channels:[0],curves:{0:{mode:'auto'}}}:{})}));
  const clip={...blankClip(),tracks:[{kind:'object',target:'*',keys}]};
  const view=[-2.5,85.25],axes=[2,0,1],count=125;
  const curves=animationCurves(clip,axes,count,view);
  assert.deepEqual(curves,axes.map(i=>animationCurve(clip,i,count,view)));
  for(const i of [0,20,50,92,124]){
    const frame=view[0]+(view[1]-view[0])*i/(count-1);
    const sample=sampleAnimation(clip,frame)[0].values;
    assert.deepEqual(curves.map(c=>c[i]),axes.map(j=>sample[j]));
  }
  for(const bad of [[],[9],[0,100],new Array(13).fill(0)])assert.throws(()=>animationCurves(clip,bad,count,view));
});
test('key replacement, saved clip and curve share the sampling kernel',()=>{
  const a=insert(blankClip(),target,11,[.9]);
  const b=insert(insert(a,target,1,[0]),target,11,[1]);
  assert.equal(a.tracks[0].keys[0].values[0],.9);
  assert.deepEqual(b.tracks[0].keys.map(k=>k.frame),[1,11]);
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:{}};
  applyProjectRender(paint,{op:'animation',clip:b});
  assert.deepEqual(paint.animation,b);
  assert.equal(sampleAnimation(b,6)[0].values[0],.5);
  assert.deepEqual(animationCurve({...b,end:11},0,3),[0,.5,1]);
  assert.deepEqual(animationCurve(b,0,5,[-4,16]),[0,0,.5,1,1]);
  assert.deepEqual(animationCurve(b,0,3,[3.5,8.5]),[.25,.5,.75]);
  assert.throws(()=>animationCurve(b,0,3,[4,-4]));
  assert.deepEqual(restoreArchivedPaint(paint).animation,b);
  assert.throws(()=>applyProjectRender(paint,{op:'animation',clip:{...b,fps:0}}));
  assert.throws(()=>sampleAnimation(insert(b,target,2,[1.1]),2));
  assert.deepEqual(paint.animation,b);
});
test('animated object filters are transient, including on render failure',()=>{
  const root=new T.Group(),a=new T.Group(),b=new T.Group();
  for(const [node,label] of [[a,'a'],[b,'b']]){
    node.userData.modelingObject=1;node.userData.modelingLabel=label;root.add(node);
  }
  const mat={metalness:1,roughness:.7},slots=new Map([['body',[mat]]]);
  const pose=[{kind:'object',target:'a',values:[1,0,0,0,0,0,1,1,1]},
    {kind:'object',target:'b',parent:'a',values:[0,0,2,0,0,0,1,1,1]},
    {kind:'material',target:'body',values:[.2,.4]}];
  assert.throws(()=>drawPose(root,slots,new T.Box3(),pose,()=>{
    assert.deepEqual(b.getWorldPosition(new T.Vector3()).toArray(),[1,2,0]);
    assert.equal(mat.roughness,.2);throw Error('frame cancelled');
  }),/frame cancelled/);
  assert.equal(b.matrixAutoUpdate,true);
  assert.ok(b.matrix.equals(new T.Matrix4()));
  assert.equal(mat.roughness,.7);
  const track=p=>({...p,keys:[{frame:1,values:p.values,interpolation:'linear'}],values:undefined});
  assert.throws(()=>sampleAnimation({...blankClip(),tracks:[track({...pose[0],parent:'b'}),track(pose[1])]},1),/循环/);
});
test('keyed lights preserve the authored lighting and untouched lamps',()=>{
  const source={preset:'custom',lights:[{id:'main',intensity:2},{id:'edge',intensity:4}]};
  const frame=animatedLights(source,[{kind:'light',target:'main',values:[1,2,3,5]}]);
  assert.equal(frame.lights[0].intensity,5);assert.equal(source.lights[0].intensity,2);
  assert.strictEqual(frame.lights[1],source.lights[1]);
});

const body={kind:'object',target:'Scanner'};
const zero=[0,0,0,0,0,0,1,1,1];
const axisKey=(clip,frame,i,v)=>{
  const values=zero.slice();values[i]=v;
  return channelKey(clip,body,{frame,values,interpolation:'linear'},[i],zero);
};
test('sparse tracks sample independent axes and rotation limits across batches',()=>{
  let c=axisKey(blankClip(),1,0,0);
  c=axisKey(c,11,0,10);c=axisKey(c,6,5,30);c=axisKey(c,10,5,90);
  c.tracks[0].limits=[[-90,90],[-90,90],[-45,45]];
  const batch=animationFrames(c,1,11);
  assert.equal(batch[5][0].values[0],5);
  assert.equal(batch[8][0].values[5],45);
  assert.equal(batch[8][0].values[0],8);
  for(let i=0;i<11;i++)assert.deepEqual(batch[i],sampleAnimation(c,i+1));
  const t=c.tracks[0];
  t.muted=true;assert.equal(sampleAnimation(c,5).length,0);
  t.muted=false;t.solo=true;c=insert(c,target,1,[1]);
  assert.deepEqual(sampleAnimation(c,5).map(t=>t.target),['Scanner']);
});
test('box retiming splits channels without touching neighbors, conflicts or locked tracks',()=>{
  const clip=insert(insert(blankClip(),body,1,zero),body,11,zero);
  const set=new Set([keyId(body,1,0),keyId(body,11,0)]);
  const {next}=arrangeKeys(clip,set,{scale:2,pivot:1});
  assert.deepEqual(next.tracks[0].keys.map(k=>k.frame),[1,11,21]);
  assert.ok(!next.tracks[0].keys[1].channels.includes(0));
  const clipboard=splitKeys(clip,set,true).picked;
  assert.throws(()=>arrangeKeys(clip,set,{clipboard,offset:10}),/已有/);
  assert.equal(arrangeKeys(clip,set,{clipboard,offset:5}).next.tracks[0].keys.length,4);
  clip.tracks[0].locked=true;
  assert.throws(()=>arrangeKeys(clip,set,{remove:true}),/锁定/);
  assert.equal(clip.tracks[0].keys.length,2);
});
test('markers, preview bounds, smooth paths and individual curve handles persist',()=>{
  const clip=insert(insert(blankClip(),body,1,zero),body,11,[10,0,0,0,0,0,1,1,1]);
  const t=clip.tracks[0];t.path=true;
  assert.ok(sampleAnimation(clip,3)[0].values[0]<2);
  delete t.path;
  t.keys[0].curves={0:{mode:'bezier',right:[.25,7]}};
  t.keys[1].curves={0:{mode:'bezier',left:[.25,0]}};
  clip.preview=[3,8];clip.markers=[{name:'Cut',frame:7,camera:[1,0,0,0,0,0,0,1,0,40,1,0]}];
  assert.ok(sampleAnimation(clip,6)[0].values[0]>5);
  assert.equal(sampleAnimation(clip,6).length,1);
  assert.equal(sampleAnimation(clip,7)[1].kind,'camera');
  const paint={base:{color:'#111111',metallic:0,roughness:.5},layers:[],assets:{}};
  applyProjectRender(paint,{op:'animation',clip});
  assert.deepEqual(restoreArchivedPaint(paint).animation,clip);
  assert.throws(()=>sampleAnimation({...clip,preview:[12,2]},5));
});

test('key edits share untouched tracks but never mutate the old revision or clipboard',()=>{
  const c=insert(insert(blankClip(),body,1,zero),target,1,[1]);
  const updated=axisKey(c,1,0,4);
  assert.equal(updated.tracks[1],c.tracks[1]);
  assert.equal(c.tracks[0].keys[0].values[0],0);
  const selection=new Set([keyId(body,1,0)]);
  const {picked}=splitKeys(updated,selection,true);
  picked[0].key.values[0]=7;
  assert.equal(updated.tracks[0].keys[0].values[0],4);
  const {next}=arrangeKeys(updated,selection,{offset:3});
  assert.equal(next.tracks[1],c.tracks[1]);
  assert.deepEqual(next.tracks[0].keys.map(k=>k.frame),[1,4]);
  assert.equal(updated.tracks[0].keys.length,1);
});
