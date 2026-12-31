import test from 'node:test';
import assert from 'node:assert/strict';
import {keyId,visibleKeyIds,splitKeys} from '../public/animation-keys.mjs';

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
