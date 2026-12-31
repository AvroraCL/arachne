import test from 'node:test';
import assert from 'node:assert/strict';
import {arrangeKeys,editSelectedKeys,channelKey,keyId,splitKeys,withCurveHandle} from '../public/animation-keys.mjs';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';

const camera=lane=>({kind:'camera',target:'view',keys:lane});
const eye=(x=0,z=2,lens=35)=>[x,0,z,0,0,0,0,1,0,lens,2,0];
const orbit={values:eye(),channels:[0,1,2,3,4,5,6,7,8,10,11],interpolation:'orbit'};
const zoom={values:eye(0,2,45),channels:[9],interpolation:'linear'};
const clip=t=>({start:1,end:25,fps:24,tracks:[t]});
const at=(timeline,n)=>sampleAnimation(timeline,n)[0].values;
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,a+' != '+b);
function merge(t){
  const prior=structuredClone(t);
  const moved=arrangeKeys(clip(t),new Set([keyId(t,1)]),{offset:12}).next;
  assert.deepEqual(t,prior);
  assert.equal(moved.tracks[0].keys.length,2);
  return moved;
}
test('moving either the eye or the lens onto the other preserves the complete orbit and independent zoom',()=>{
  for(const finish of [eye(2,0),eye(0,-2)]){
    const end={frame:25,values:finish,interpolation:'linear'};
    const start={frame:13,values:zoom.values,interpolation:'orbit'};
    const reference=clip(camera([start,end]));
    for(const [first,second] of [[orbit,zoom],[zoom,orbit]]){
      const result=merge(camera([{...first,frame:1},{...second,frame:13},end]));
      for(let n=13;n<=25;n++){
        const p=at(result,n);
        assert.deepEqual(p.slice(0,9),at(reference,n).slice(0,9));
        close(Math.hypot(...p.slice(0,3)),2);
        close(p[9],45-10*(n-13)/12);
      }
    }
  }
});

const object=keys=>({kind:'object',target:'*',keys});
const pose=(x=0,y=0)=>[x,y,0,0,0,0,1,1,1];
const axis=(index,ease)=>({values:pose(),channels:[index],interpolation:ease?'bezier':'linear',...(ease&&{ease})});
const end={frame:25,values:pose(1,1),interpolation:'linear'};
test('sparse channels with independent easing retain both shapes in either merge order',()=>{
  for(const first of [axis(0,[.8,.9]),axis(0,[0,1])]){
    for(const second of [axis(1),axis(1,[.2,.3])]){
      const reference=clip(object([{...first,frame:13},end]));
      const other=clip(object([{...second,frame:13},end]));
      for(const [a,b] of [[first,second],[second,first]]){
        const merged=merge(object([{...a,frame:1},{...b,frame:13},end]));
        for(let n=13;n<=25;n++){
          const v=at(merged,n);
          close(v[0],at(reference,n)[0]);close(v[1],at(other,n)[1]);
        }
      }
    }
  }
});
test('an orbit and a lens ease share a frame, skip unrelated keys and leave the next segment alone',()=>{
  const lens={...zoom,interpolation:'bezier',ease:[.8,.9]};
  const track=camera([{...lens,frame:1},{...orbit,frame:13},
    {frame:18,values:eye(),channels:[10],interpolation:'linear'},
    {frame:23,values:eye(2,0),interpolation:'linear'},
    {frame:25,values:eye(2,0,40),interpolation:'linear'}]);
  const prior=structuredClone(track);
  const result=arrangeKeys(clip(track),new Set([keyId(track,1)]),{offset:12}).next;
  const reference=clip(camera([{...lens,frame:13},...track.keys.slice(2)]));
  for(let n=13;n<=25;n++){
    const v=at(result,n);close(Math.hypot(...v.slice(0,3)),2);
    close(v[9],at(reference,n)[9]);
  }
  const rekeyed=channelKey(result,track,{...orbit,frame:13},[0,1,2],eye());
  close(at(rekeyed,18)[9],at(reference,18)[9]);
  const copies=splitKeys(clip(track),new Set([keyId(track,1)]),true).picked;
  const pasted=arrangeKeys(clip(track),new Set(),{clipboard:copies,offset:12}).next;
  close(at(pasted,18)[9],at(reference,18)[9]);
  assert.deepEqual(track,prior);
  assert.deepEqual(copies[0].key,track.keys[0]);
});
test('legacy percentage easing and an incoming-only handle do not leak across channels',()=>{
  const original=object([{frame:1,values:pose(),interpolation:'bezier',ease:[.8,.9]},
    {frame:13,values:pose(),channels:[1],interpolation:'linear'},end]);
  const held=withCurveHandle(original,13,1,'left',[.25,-.5]);
  const ref=clip(held);
  const result=arrangeKeys(ref,new Set([keyId(held,1,0)]),{offset:12}).next;
  for(let n=1;n<=25;n++)close(at(result,n)[1],at(ref,n)[1]);
  close(at(result,19)[0],.7625);
});

test('vertical graph edits preserve grouped, partial and noncontiguous selections',()=>{
  const original=camera(Array.from({length:128},(_,i)=>({
    frame:i+1,values:eye(i/4),interpolation:i%3?'linear':'orbit'
  })));
  const ids=new Set(original.keys.filter(k=>k.frame%3).reverse().map(k=>keyId(original,k.frame,0)));
  const opts={offset:0,index:0,valueOffset:-.25};
  function compare(track,options=opts){
    const before=clip(track),prior=structuredClone(before);
    const result=editSelectedKeys(before,ids,options);
    const expected=arrangeKeys(before,ids,options);
    assert.deepEqual(result,expected);
    assert.deepEqual([...result.selected],[...expected.selected]);
    assert.deepEqual(before,prior);
  }
  compare(original);
  compare(original,{...opts,offset:200});
  for(const extra of [{channels:[0,2]},{curves:{0:{mode:'linear'}}},{interpolation:'bezier',ease:[.2,.6]}]){
    compare({...original,keys:original.keys.with(6,{...original.keys[6],...extra})});
  }
  assert.throws(()=>editSelectedKeys(clip({...original,locked:true}),ids,opts),/锁定/);
  ids.add(keyId(original,3,1));
  assert.throws(()=>editSelectedKeys(clip(original),ids,opts),/通道/);
});
