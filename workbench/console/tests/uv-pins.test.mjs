import {test} from 'node:test';
import assert from 'node:assert/strict';
import {uvMeshTopology} from '../public/uv-selection-geometry.mjs';
import {encodePins,decodePins,pinStorageKey} from '../public/uv-pins.mjs';

test('UV pins survive moving points, not rewiring or welding a layout with matching counts',()=>{
  const base={positions:[[0,0,0],[1,0,0],[1,1,0],[0,1,0]],uv:[[0,0],[1,0],[1,1],[0,1]],
    indices:[0,1,2,0,2,3],pinTopology:true};
  const a=uvMeshTopology(base);
  const shifted=uvMeshTopology({...base,uv:base.uv.map(([x,y])=>[x+.01,y-.05])});
  assert.match(a.pinTopology,/^[a-f0-9]{64}$/);
  assert.equal(a.pinTopology,shifted.pinTopology);
  const before=encodePins(a.pinTopology,4,new Set([1,2]));
  for(const change of [{indices:[0,1,3,1,2,3]},{indices:[0,2,3,0,1,2]},{groups:[0,1,2,0]}]){
    const b=uvMeshTopology({...base,...change});
    assert.equal(b.vertices.length,4);
    assert.equal(b.corners.length,a.corners.length);
    assert.notEqual(a.pinTopology,b.pinTopology);
    assert.equal(decodePins(before,b.pinTopology,4),null);
  }
});

test('seam split identity includes corners when aliases, index order and point counts are unchanged',()=>{
  const positions=[[0,0,0],[1,0,0],[0,1,0],[0,0,0],[0,1,0],[1,1,0]];
  const uv=positions.map(([u,v])=>[u,v]);
  const layout=i=>uvMeshTopology({positions,uv:uv.with(i,[.5,.5]),indices:[0,1,2,3,4,5],pinTopology:true});
  const a=layout(3),b=layout(4);
  assert.deepEqual(a.aliases,b.aliases);
  assert.equal(a.vertices.length,b.vertices.length);
  assert.notEqual(a.pinTopology,b.pinTopology);
});

test('independent project, material and UV set keys; reject corrupt and out-of-range records',()=>{
  const key=pinStorageKey('a','b/c',1);
  for(const args of [['b','b/c',1],['a/b','c',1],['a','b/c',0]])assert.notEqual(pinStorageKey(...args),key);
  for(const count of [1,9,1720,160001]){
    const pins=new Set(Array.from({length:count},(_,i)=>i));
    const entry=encodePins('abc',count,pins);
    assert.deepEqual(decodePins(entry,'abc',count),pins);
    assert.ok(entry.length<80+count/5);
  }
  const sparse=encodePins('abc',1000000,new Set([0,999999]));
  assert.ok(sparse.length<100);
  assert.deepEqual(decodePins(sparse,'abc',1000000),new Set([0,999999]));
  assert.equal(decodePins(sparse,'abc',999999),null);
  assert.equal(encodePins('abc',9,new Set()),null);
  assert.deepEqual(decodePins(null,'abc',9),new Set());
  for(const invalid of [{bits:'//8='},{bits:'A'},{ids:[9]},{ids:[-1]},{ids:[1.1]},{ids:['1']}])
    assert.throws(()=>decodePins(JSON.stringify({topology:'abc',count:9,...invalid}),'abc',9));
});
