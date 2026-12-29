import test from 'node:test';
import assert from 'node:assert/strict';
import {validateFlow} from '../public/ui-flow.mjs';
import {keyGesture,resolveKeyGesture,traceTimeline} from '../public/animation-gesture.mjs';
import {editSelectedKeys,keyId} from '../public/animation-keys.mjs';
import {curveMove,valueMove,moveOptions,moveStatus,typedDelta} from '../public/animation-key-transform.mjs';


const camera={kind:'camera',target:'view',keys:[{frame:60,values:[1,2,3,0,0,0,0,0,0,38,2]}]};
const groups={camera:[['位置 X',0,-100,100],['视场角',9,5,120]]};
const selected=[['camera','view',60,9]];
const drag={op:'drag',target:'timeline.keys',writes:1};
const stroke={kind:'keys',index:9,path:[[0,60],[40,60]],selected,view:'graph',values:[38,31],value:31};
const plan=value=>validateFlow({version:1,steps:[{...drag,value}]});

test('native replay planning accepts continuous and legacy key drags',()=>{
  plan(stroke);
  plan({kind:'keys',selected,index:9,path:[[0,60]],value:32});
  plan({kind:'keys',selected:[['camera','view',60,null]],path:[[0,60],[70,71]],index:0});
  for(const diff of [{values:[38]},{values:[38,30]},{values:[null,31]},{values:[-1e14,31]},
    {index:0},{view:'ease'},{view:'bogus'},{selected:[...selected,...selected]},
    {selected:[['camera','view',60,null]]},{selected:[['camera','view',62,9]]},
    {selected:[...selected,['camera','view',27,9]]},{value:undefined}]){
    assert.throws(()=>plan({...stroke,...diff}),/轨迹/);
  }
});

test('reject changed, missing, invalid or locked curve targets before preview',()=>{
  const resolve=(patch={},track=camera)=>resolveKeyGesture({...stroke,...patch},{tracks:[track]},groups);
  assert.deepEqual([...resolve().ids],[keyId(camera,60,9)]);
  assert.throws(()=>resolve({values:[37,31]}),/起始值/);
  assert.throws(()=>resolve({value:121}),/数值/);
  assert.throws(()=>resolve({index:0}),/通道/);
  assert.throws(()=>resolve({index:8,selected:[['camera','view',60,8]]}),/通道/);
  assert.throws(()=>resolve({},{...camera,locked:true}),/锁定/);
  assert.throws(()=>resolve({},{...camera,keys:[{...camera.keys[0],channels:[0]}]}),/不存在/);
});

test('long timeline recording retains paired samples, start, final intent and native limits',()=>{
  const d={trace:{path:[[0,60]],values:[38]},started:500,n:60,t:camera,axis:9,value:31};
  for(let i=1;i<=12000;i++)traceTimeline(d,60,38-i*7/12000,500+20*i);
  const out=keyGesture(d,new Set([keyId(camera,60,9)]),'graph',9);
  const {path,values}=out.value;
  assert.ok(path.length<=1024&&path.length>2);
  assert.deepEqual(path[0],[0,60]);
  assert.deepEqual(path.at(-1),[120000,60]);
  assert.equal(values[0],38);assert.equal(values.at(-1),31);
  assert.equal(values.length,path.length);
  for(const [i,[t]] of path.entries())if(t<120000)assert.equal(values[i],38-t/20*7/12000);
  plan(out.value);
});

test('retain grabbed row when a second track shares the start frame',()=>{
  const light={kind:'light',target:'key',keys:[{frame:60,values:[1,1,1,1]}]};
  const ids=new Set([keyId(camera,60),keyId(light,60)]);
  const d={trace:{path:[[0,60],[50,80]]},n:60,t:light};
  const {value}=keyGesture(d,ids,'sheet',0);
  plan(value);
  assert.equal(resolveKeyGesture(value,{tracks:[camera,light]},groups).anchor.track,light);
  assert.equal([...ids][0],keyId(camera,60));
});

test('graph movement preserves offsets, respects the group boundary and validates every starting value',()=>{
  const key={frame:91,values:camera.keys[0].values.with(9,119)};
  const clip={tracks:[{...camera,keys:[...camera.keys,key]}]};
  const ids=new Set([keyId(camera,91,9),keyId(camera,60,9)]);
  const curve=curveMove(clip.tracks[0],ids,9,groups.camera[1],60);
  assert.equal(valueMove(curve,8),39);assert.equal(valueMove(curve,-50),5);
  const d={t:camera,n:60,next:60,axis:9,curve,value:39,trace:{path:stroke.path,values:[38,39]}};
  const {value}=keyGesture(d,ids,'graph',9);
  plan(value);
  assert.deepEqual(value.starts,[38,119]);
  assert.equal(resolveKeyGesture(value,clip,groups).curve.high,1);
  for(const starts of [[38],[37,119],[38,119,104],[38,'119'],null,undefined])
    assert.throws(()=>plan({...value,starts}),/轨迹/);
  assert.throws(()=>resolveKeyGesture({...value,starts:[38,118]},clip,groups),/起始值/);
  assert.throws(()=>resolveKeyGesture({...value,value:41},clip,groups),/数值/);
  assert.match(moveStatus({...d,axisLock:'y',typed:'8',limited:true},2),/Y \+1.*边界/);
  assert.deepEqual(editSelectedKeys(clip,ids,moveOptions(d)).next.tracks[0].keys.map(k=>k.values[9]),[39,120]);
  assert.deepEqual(clip.tracks[0].keys.map(k=>k.values[9]),[38,119]);
  assert.equal(typedDelta('-',',',true,0),'-.');
  assert.equal(typedDelta('-.','4',true,0),'-.4');
  assert.equal(typedDelta('-.4','.',true,0),null);
});
