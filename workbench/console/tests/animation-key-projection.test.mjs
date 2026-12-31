import test from 'node:test';
import assert from 'node:assert/strict';
import {keyId,visibleKeyIds,splitKeys,arrangeKeys} from '../public/animation-keys.mjs';

test('small timeline selections stay in row and key order across locks, filters and stale targets',()=>{
  const tracks=Array.from({length:24},(_,i)=>({
    kind:'bone',target:'part/'+i,locked:i===2,
    keys:[{frame:2,values:[1,2,3]},{frame:7,values:[1,2,3],channels:[1,2]}]
  }));
  const [a,b,locked]=tracks;
  const selection=new Set([
    keyId(locked,2),keyId(b,7,2),keyId(b,7,0),keyId(b,7,1),
    keyId(a,7,0),keyId(a,2,2),keyId(a,2),keyId(b,9),keyId({...a,kind:'ik'},2)
  ]);
  const visible=visibleKeyIds(tracks,undefined,selection);
  assert.deepEqual([...visible],[keyId(a,2),keyId(b,7,1),keyId(b,7,2)]);
  assert.deepEqual([...visibleKeyIds(tracks,1,selection)],[keyId(a,2,1),keyId(b,7,1)]);
  assert.deepEqual([...visibleKeyIds([b],undefined,selection)],[keyId(b,7,1),keyId(b,7,2)]);
  assert.deepEqual([...visibleKeyIds(tracks,undefined,new Set([...selection,'stale']))],[...visible]);
  assert.deepEqual(splitKeys({tracks},visible,true).picked.map(p=>[p.target,p.key.frame,p.key.channels]),
    [[a.target,2,undefined],[b.target,7,[1,2]]]);
});

test('whole key selections supersede components and keep each clipboard paste independent',()=>{
  const t={kind:'bone',target:'L',keys:[
    {frame:1,values:[0,1,2,3,4,5],interpolation:'linear'},
    {frame:2,values:[5,4,3,2,1,0],interpolation:'bezier',channels:[0,2],ease:[.2,.8],
      curves:{0:{mode:'bezier',right:[.3,5]}}},
    {frame:3,values:[9,8,7,6,5,4],interpolation:'linear',channels:[1,4]}
  ]};
  const clip={tracks:[t]},before=structuredClone(t.keys);
  const ids=new Set([keyId(t,1),keyId(t,1,0),keyId(t,2,0),keyId(t,2),keyId(t,3)]);
  const clipboard=splitKeys(clip,ids,true).picked;
  assert.deepEqual(clipboard.map(p=>p.key),before);
  const paste=()=>arrangeKeys(clip,ids,{clipboard,offset:10}).next.tracks[0].keys.slice(3);
  const [first,second,third]=paste();
  first.values[0]=99;third.values[1]=0;third.channels.shift();
  second.channels.pop();second.ease[0]=1;second.curves[0].right[1]=-8;
  assert.deepEqual(paste(),before.map(k=>({...k,frame:k.frame+10})));
  clipboard[0].key.values[1]=-1;clipboard[1].key.curves[0].right[1]=33;
  clipboard[2].key.channels.pop();
  assert.deepEqual(t.keys,before);
});
