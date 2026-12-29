import assert from 'node:assert/strict';
import test from 'node:test';
import {uvChannelState} from '../public/uv-channel-state.mjs';

const a='["id","Porcelain"]',b='["id","Signal"]';
test('UV channel overrides are local to each area and project',()=>{
  const source=uvChannelState({scope:b,set:1});
  assert.equal(source.read('id',b,'src'),1);
  source.loaded(b,1,'src');
  source.choose(a,2);
  source.loaded(a,2,'src');
  const state=source.state(a,2,'src');
  const restored=uvChannelState(state);
  assert.equal(restored.read('id',a,'src'),2);
  assert.equal(restored.read('id',b,'src'),1);
  assert.equal(uvChannelState(state).read('other','["other","Signal"]','src'),0);
  assert.equal(uvChannelState(state).read('id',b,'replacement'),0);
  restored.choose(b,0);
  assert.equal(restored.read('id',b,'src'),0);
  assert.equal(source.read('id',b,'src'),1);
  assert.deepEqual(restored.state(a,2,'src'),{scope:a,set:2});
});

test('a missing UV copy follows only the verified redo model',()=>{
  const state=uvChannelState();
  state.read('id',b,'file');
  state.choose(b,1);state.loaded(b,1,'file');
  state.loaded(b,0,'before');
  assert.equal(state.read('id',b,'before'),0);
  state.loaded(b,0,'replacement');
  assert.equal(state.read('id',b,'replacement'),0);
  assert.equal(state.read('id',b,undefined),0);
  assert.equal(state.read('id',b,'file'),1);
  state.choose(b,0);
  assert.equal(state.read('id',b,'file'),0);
});

test('invalid stored UV channels cannot trigger mesh requests',()=>{
  const state=uvChannelState({scope:a,set:8,stamp:'file',others:[null,42,[b,-1],[b,1.5],['a','1']]});
  assert.equal(state.read('id',a,'file'),0);
  assert.equal(state.read('id',b,'file'),0);
});
