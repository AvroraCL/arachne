import {test} from 'node:test';
import assert from 'node:assert/strict';
import {uvMeshTopology} from '../public/uv-selection-geometry.mjs';
import {encodePins,decodePins,storePinTransfer,pinStorageKey,pinnedCharts,transferAtlasPins} from '../public/uv-pins.mjs';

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

test('a row split from changes to another UV channel preserves unchanged welded topology',()=>{
  const positions=[[0,0,0],[1,0,0],[1,1,0],[0,1,0]],uv=positions.map(([x,y])=>[x,y]);
  const a=uvMeshTopology({positions,uv,indices:[0,1,2,0,2,3],pinTopology:true});
  const split=p=>uvMeshTopology({positions:[...positions,positions[0]],uv:[...uv,p],indices:[0,1,2,4,2,3],pinTopology:true});
  assert.equal(a.pinTopology,split(uv[0]).pinTopology);
  assert.notEqual(a.pinTopology,split([.1,.1]).pinTopology);
});

test('shared pins protect every touching island, respecting per-primitive and partial selection',()=>{
  const part={vertices:Array(6),corners:[0,1,2,0,3,4,3,4,5],islands:[5,9,10]};
  const protect=pinnedCharts({layout:[part,part],pins:new Set([0,11])});
  assert.equal(protect.count,3);
  assert.deepEqual(protect.selection(),[[10],[5,9]]);
  assert.deepEqual(protect.selection([[5,9],[5,10]]),[[],[5]]);
  assert.equal(pinnedCharts({layout:[part],pins:new Set()}),undefined);
});

test('atlas transfers renumbered pins only at identical positions on matching mesh corners',()=>{
  const a={node:2,primitive:0,indices:[0,1,2],aliases:[0,1,2],corners:[0,1,2],vertices:[[0,0],[1,0],[1,1]]};
  const b={...a,corners:[2,0,1],vertices:[[1,0],[1,1],[0,0]]};
  const transfer=patch=>transferAtlasPins([a],[{...b,...patch}],new Set([0,1]));
  assert.deepEqual(transfer({}),new Set([2,0]));
  assert.equal(transfer({node:3}),undefined);
  assert.equal(transfer({aliases:[1,0,2]}),undefined);
  assert.equal(transfer({vertices:b.vertices.with(2,[.01,.01])}),undefined);
  const next=JSON.parse(encodePins('new',3,new Set([2,0])));
  next.previous=JSON.parse(encodePins('old',3,new Set([0,1])));
  assert.deepEqual(decodePins(JSON.stringify(next),'old',3),new Set([0,1]));
  assert.equal(decodePins(JSON.stringify(next),'different',3),null);
});

test('verified pin transfers follow the undo limit, discard abandoned branches and prefer recent records under quota',()=>{
  const record=(topology,n)=>JSON.parse(encodePins(topology,100,new Set([n])));
  let raw=JSON.stringify(record('a',0)),capacity=Infinity;
  const storage={setItem(key,value){
    const saved=JSON.parse(value);assert.equal(key,'pins');
    if((saved.older?.length??0)>capacity)throw new DOMException('full','QuotaExceededError');
    raw=value;
  }};
  const transfer=(from,to,n)=>storePinTransfer(storage,'pins',raw,record(to,n),from,2);
  assert.equal(transfer('a','b',1),'');
  assert.equal(transfer('b','c',2),'');
  assert.deepEqual(decodePins(raw,'a',100),new Set([0]));
  assert.equal(transfer('b','d',3),'');
  assert.equal(decodePins(raw,'c',100),null);
  assert.deepEqual(decodePins(raw,'b',100),new Set([1]));
  assert.deepEqual(decodePins(raw,'a',100),new Set([0]));
  assert.equal(transfer('d','e',4),'');
  assert.equal(decodePins(raw,'a',100),null);
  capacity=0;
  assert.match(transfer('e','f',5),/空间不足/);
  assert.deepEqual(decodePins(raw,'f',100),new Set([5]));
  assert.deepEqual(decodePins(raw,'e',100),new Set([4]));
  assert.equal(decodePins(raw,'d',100),null);
});
