import test from 'node:test';
import assert from 'node:assert/strict';
import {packSelection,unpackSelection} from '../public/model-selection-history.mjs';

test('dense UV picks survive history beyond 64k and preserve the active ID',()=>{
  const ids=Array.from({length:100000},(_,i)=>i+200);
  ids.push(9,7,6);
  const saved=packSelection(ids);
  assert.equal(saved.runs.byteLength,32);
  assert.deepEqual(unpackSelection(saved),Uint32Array.from(ids));
});

test('model pick runs stop at mesh, kind, non-adjacent ID and edge endpoint changes',()=>{
  const rows=new Uint32Array(4*88736);
  for(let i=0;i<rows.length/4;i++)rows.set([i<30000?0:1,i<60000?2:1,i,i<70000?0:3],i*4);
  const saved=packSelection(rows,4);
  assert.equal(saved.runs.byteLength,80);
  assert.deepEqual(unpackSelection(saved),rows);
  const sparse=Uint32Array.of(1,2,0xffffffff,0,1,2,0,0,1,2,7,0);
  assert.equal(unpackSelection(packSelection(sparse,4)),sparse);
  assert.deepEqual(unpackSelection(packSelection([70000,1,50000])),Uint32Array.of(70000,1,50000));
  assert.equal(packSelection(null,4),null);
});
