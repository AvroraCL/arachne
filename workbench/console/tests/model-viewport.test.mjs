import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {viewportEdges,viewportLod} from '../public/uv-selection-geometry.mjs';

test('undirected highlight edges are shared, even with reversed or repeated faces',()=>{
  const index=new Uint32Array([0,1,2,2,1,3,2,1,0]);
  assert.deepEqual([...viewportEdges(index,4)],[0,1,0,2,1,2,1,3,2,3]);
  assert.deepEqual([...viewportEdges(index,4,[0,2])],[0,1,0,2,1,2]);
  assert.throws(()=>viewportEdges(index,3));
  assert.throws(()=>viewportEdges(index,4,[3]));
});

test('navigation leaves source intact and never connects coincident sheets',()=>{
  const g=new T.PlaneGeometry(1,1,320,320),p=g.attributes.position.array,i=g.index.array;
  const all=new Uint32Array(i.length*2);
  all.set(i);all.set(Uint32Array.from(i,v=>v+p.length/3),i.length);
  const copy=all.slice(),xyz=new Float32Array(p.length*2);xyz.set(p);xyz.set(p,p.length);
  const lod=viewportLod(xyz,all);
  assert.ok(lod.length<all.length/2);
  for(let j=0;j<lod.length;j++)assert.equal(lod[j]>=p.length/3,j>=lod.length/2);
  assert.deepEqual(all,copy);
  assert.equal(viewportLod(p,[0,1,p.length]),null);
});
