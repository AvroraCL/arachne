import test from 'node:test';
import assert from 'node:assert/strict';
import {uvTopology} from '../public/uv-topology.mjs';
import {layoutEdges} from '../public/uv-page-navigation.mjs';
import {selectionEdges} from '../public/uv-layout-export.mjs';

const quad=(x,y,node)=>({node,primitive:0,
  vertices:[[x,y],[x+.25,y],[x+.25,y+.25],[x,y+.25]],
  corners:[0,1,2,2,3,0],faces:[0,1],islands:[0,0]
});
const mesh=uvTopology([quad(.25,.25,0),quad(1.75,-.75,1)]);
const lines=(mode,ids,outline=false)=>selectionEdges(mesh,{mode,ids:new Set(ids),outline});

test('vertex and edge selection export only complete requested edges',()=>{
  assert.equal(lines(0,[0]).length,0);
  assert.deepEqual(lines(0,[0,1,5]),[mesh.edges[0]]);
  assert.deepEqual(lines(1,[6,1]),[mesh.edges[1],mesh.edges[6]]);
});

test('face ownership includes the shared edge from either side and omits the selected interior',()=>{
  assert.equal(lines(2,[0]).length,3);
  assert.equal(lines(2,[1]).length,3);
  assert.ok(lines(2,[1]).includes(mesh.edges[2]));
  assert.equal(lines(2,[0,1]).length,5);
  assert.deepEqual(lines(2,[0,1],true),lines(3,[0],true));
  assert.equal(lines(2,[0,1],true).length,4);
  const polygon=uvTopology([{...quad(.1,.1,0),faces:[0,0]}]);
  assert.equal(selectionEdges(polygon,{mode:2,ids:new Set([0])}).length,4);
});

test('selected outlines use only occupied tiles and keep exact right edges inside 1012',()=>{
  assert.deepEqual([...layoutEdges(mesh,undefined,lines(3,[1],true)).keys()],[1012]);
  const both=layoutEdges(mesh,undefined,lines(3,[0,1],true));
  assert.deepEqual([...both.keys()],[1001,1012]);
  assert.deepEqual([...both.values()].map(x=>x.length),[4,4]);
  assert.equal(layoutEdges(mesh,1012,lines(3,[0])).size,0);
});
