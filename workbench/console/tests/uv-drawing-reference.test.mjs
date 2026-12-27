import test from 'node:test';
import assert from 'node:assert/strict';
import {uvTopology} from '../public/uv-topology.mjs';
import {layoutEdges} from '../public/uv-page-navigation.mjs';
import {boardUVReference,wireSignature,referenceWarning,referenceState} from '../public/uv-drawing-reference.mjs';
import {boardGuide,rememberBoardGuide} from '../public/uv-drawing-board.mjs';

const quad=(node,u,v)=>({node,primitive:0,
  vertices:[[u,v],[u+.25,v],[u+.25,v+.25],[u,v+.25]],
  corners:[0,1,2,0,3,2],faces:[0,1],islands:[0,0]});
const doc={source:{uvSha256:'a'.repeat(64),reviewSource:'original.glb',files:{'original.glb':'b'.repeat(64)}}};
const prefs={slot:'Porcelain',set:0,page:1001};
const make=async(mesh,other=doc)=>boardUVReference(other,prefs,await wireSignature(mesh,layoutEdges(mesh).get(1001)));

test('Reference detects edits to this tile, ignores edits elsewhere and follows undo',async()=>{
  const mesh=uvTopology([quad(0,.1,.1),quad(1,1.1,-.9)]);
  const newer={source:{uvSha256:'c'.repeat(64)}};
  const anchor=await make(mesh);
  assert.match(anchor.wire,/^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(anchor),/original.glb/);
  mesh.points[4][0]=1.2;
  assert.equal(referenceState(anchor,await make(mesh,newer)),'same');
  const original=mesh.points[0][0];
  mesh.points[0][0]=.22;
  const moved=await make(mesh,newer);
  assert.equal(referenceState(anchor,moved),'changed');
  assert.match(referenceWarning(anchor,moved,prefs.slot),/UV 布局不同/);
  mesh.points[0][0]=original;
  assert.equal(referenceWarning(anchor,await make(mesh,newer),prefs.slot),'');
});

test('Hidden guides use the source fingerprint, while old settings keep target checks',()=>{
  const saved=boardUVReference(doc,prefs,'wire');
  const hidden=boardUVReference(doc,prefs);
  assert.equal(referenceWarning(saved,hidden,prefs.slot),'');
  assert.equal(referenceWarning(undefined,hidden,prefs.slot),'');
  assert.match(referenceWarning(saved,{...hidden,model:'d'.repeat(64)},prefs.slot),/尚未核对/);
  assert.match(referenceWarning(undefined,{...hidden,set:1,page:1012},prefs.slot),/UV 2 \/ 1012/);
  assert.match(referenceWarning({...saved,set:1},hidden,prefs.slot),/UV 2/);
  assert.match(referenceWarning(saved,hidden,'Signal'),/Signal/);
  assert.notEqual(referenceState(saved,{...saved,set:1,wire:'other'}),'changed');
});

test('Large guides include edges beyond the first chunk and cancel on request',async()=>{
  const mesh=uvTopology([quad(0,.1,.1)]);
  const lines=Array(4097).fill(mesh.edges[0]);
  const a=await wireSignature(mesh,lines);
  lines[4096]=mesh.edges[1];
  const b=await wireSignature(mesh,lines);
  assert.notEqual(a,b);
  lines[0]=mesh.edges[1];
  assert.notEqual(await wireSignature(mesh,lines),b);
  const controller=new AbortController();
  controller.abort();
  await assert.rejects(wireSignature(mesh,lines,controller.signal),{name:'AbortError'});
  assert.equal(await wireSignature(mesh,[]),undefined);
});

test('A copied project or board never inherits a local reference from the original',()=>{
  const anchor=boardUVReference(doc,prefs,'wire');
  const key=(a,b)=>JSON.stringify([a,b]);
  rememberBoardGuide(key('p1','d1'),{...prefs,material:prefs.slot,anchor});
  assert.deepEqual(boardGuide(key('p1','d1')).anchor,anchor);
  assert.equal(boardGuide(key('p1','d2')),null);
  assert.equal(boardGuide(key('p2','d1')),null);
});

test('a read-only guide skips edit data but retains polygon boundaries, page crossings and digest',async()=>{
  const {uvWireTopology}=await import('../public/uv-topology.mjs');
  const {navigationPages}=await import('../public/uv-page-navigation.mjs');
  const parts=[{...quad(0,.1,.1),faces:[91,91]},
    {...quad(7,1.875,-.75),aliases:[0,1,2,3],indices:[0,1,2,0,3,2]},
    {...quad(7,1.75,-.25),primitive:2,faces:undefined}];
  const edit=uvTopology(parts),wire=uvWireTopology(parts);
  assert.equal(wire.links,undefined);
  assert.equal(wire.triangles,undefined);
  assert.equal(wire.layout,undefined);
  assert.equal(wire.edges.length,14);
  assert.deepEqual(navigationPages(wire,{tiles:[]}),navigationPages(edit,{tiles:[]}));
  const expected=layoutEdges(edit);
  for(const [page,lines] of expected){
    const occupied=new Set();
    const current=layoutEdges(wire,page,wire.edges,occupied);
    assert.equal(current.size,1);
    assert.deepEqual(occupied,new Set(expected.keys()));
    assert.equal(await wireSignature(wire,current.get(page)),await wireSignature(edit,lines));
  }
});
