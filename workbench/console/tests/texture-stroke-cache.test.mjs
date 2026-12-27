import test from 'node:test';
import assert from 'node:assert/strict';
import {strokeCache} from '../public/texture-stroke-cache.mjs';

const layout={size:4096,tiles:[{number:1012,size:8192}]};
const edit={number:1012,overlay:0,origin:[16,128]};

test('only confirmed cropped images in the current project and resolution can bypass a read',()=>{
  const cache=strokeCache(8),file=new Blob(['abcd']);
  cache.remember('A',layout,[edit],[file],[]);
  assert.equal(cache.find('A','unconfirmed',8192),undefined);
  cache.remember('A',layout,[edit],[file],[{id:'ink'}]);
  assert.deepEqual(cache.find('A','ink',8192),{origin:[16,128],side:8192,file});
  assert.equal(cache.find('B','ink',8192),undefined);
  assert.equal(cache.find('A','ink',4096),undefined);
  cache.remember('B',layout,[{...edit,origin:undefined}],[file],[{id:'flat'}]);
  assert.equal(cache.find('A','ink',8192),undefined);
  assert.equal(cache.find('B','flat',8192),undefined);
});

test('recently read strokes survive eviction, oversized files are skipped and the cache clears',()=>{
  const cache=strokeCache(8);
  const write=(id,payload='abcd')=>cache.remember('A',layout,[edit],[new Blob([payload])],[{id}]);
  const read=id=>cache.find('A',id,8192);
  write('one');write('one');write('two');
  assert.equal(cache.size,8);
  assert.ok(read('one'));
  write('three');
  assert.ok(read('three'));
  assert.equal(read('two'),undefined);
  write('giant','abcdefghi');
  assert.equal(read('giant'),undefined);
  assert.ok(read('one'));
  cache.clear();
  assert.equal(cache.size,0);
  assert.equal(read('one'),undefined);
});
