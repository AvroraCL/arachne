import test from 'node:test';
import assert from 'node:assert/strict';
import {uvTopology} from '../public/uv-topology.mjs';
import {uvSelectionCommand} from '../public/uv-drawing-selection.mjs';
import {drawingBoardPlan} from '../public/uv-drawing-board.mjs';
import {imageDocumentOperation} from '../public/image-documents.mjs';

const quad=(x,y,w,h,node=0)=>({node,primitive:0,
  vertices:[[x,y],[x+w,y],[x+w,y+h],[x,y+h]],
  // The lower face is intentionally mirrored.
  corners:[0,1,2,0,3,2],faces:[0,1],islands:[0,0]
});
const scope={slot:'Marking',set:1,size:[8192,2048],page:1012,mode:3,ids:new Set([0])};
const command=(mesh,patch={},board={width:4096,height:4096})=>
  uvSelectionCommand(mesh,{...scope,...patch},'doc',board).patch;
const area=ring=>Math.abs(ring.reduce((a,[x,y],i)=>{
  const [u,v]=ring[(i+1)%ring.length];
  return a+x*v-y*u;
},0))/2;
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8,a+' ≠ '+b);

test('UV triangle union retains an actual hole, excludes unselected islands, and never double-counts mirrored UVs',()=>{
  const mesh=uvTopology([quad(1,-1,1,.25),quad(1,-.25,1,.25,1),
    quad(1,-.75,.25,.5,2),quad(1.75,-.75,.25,.5,3),quad(1,-1,1,.25,4),quad(1.25,-.75,.5,.5,5)]);
  const before=structuredClone(mesh.points);
  const {regions,rect}=command(mesh,{ids:new Set([0,1,2,3,4])});
  assert.deepEqual(rect,[0,0,1,1]);
  assert.equal(regions.length,1);
  assert.equal(regions[0].length,2);
  near(area(regions[0][0]),1);near(area(regions[0][1]),.25);
  assert.deepEqual(mesh.points,before);
});

test('A diagonal slice is clipped at its intersections, even across UDIM rows',()=>{
  const mesh=uvTopology([quad(.75,-.5,.5,.5)]);
  const first=command(mesh,{mode:2,page:1011}),other=command(mesh,{mode:2});
  near(area(first.regions[0][0]),.03125);
  near(area(other.regions[0][0]),.09375);
  assert.deepEqual(first.rect,[.75,.5,1,.75]);
  assert.deepEqual(other.rect,[0,.5,.25,1]);
  assert.throws(()=>command(mesh,{page:1001}),/1001.*没有/);
  const cover=uvTopology([quad(.5,-1.5,2,2)]);
  assert.deepEqual(command(cover).rect,[0,0,1,1]);
});

test('Selection mapping uses the actual editing frame, saved names append and never overwrite',()=>{
  const doc={paint:{layers:[],assets:{}}};
  const {documentId,operations}=drawingBoardPlan(doc,scope);
  const mesh=uvTopology([quad(1,-1,1,1)]);
  operations.push(uvSelectionCommand(mesh,scope,documentId,operations[0].patch));
  for(const op of operations)imageDocumentOperation(doc.paint,op);
  const board=doc.paint.imageDocuments[documentId];
  assert.deepEqual(board.selections[0].rect,[0,.375,1,.625]);
  const old=structuredClone(board);
  imageDocumentOperation(doc.paint,uvSelectionCommand(mesh,{...scope,mode:2},documentId,board));
  assert.deepEqual(board.layers,old.layers);
  assert.equal(board.selections.length,2);
  assert.deepEqual(board.selections[0],old.selections[0]);
  assert.notEqual(board.selections[1].name,board.selections[0].name);
  assert.equal(board.selections[1].regions[0][0].length,3);
});

test('Unusable UV selections stop before submitting a partial drawing',()=>{
  const mesh=uvTopology(Array.from({length:65},(_,i)=>quad(1+i/80,-1,1/160,.125,i)));
  assert.throws(()=>command(mesh,{ids:new Set()}),/先选择/);
  assert.throws(()=>command(mesh,{mode:1}),/面或岛/);
  assert.throws(()=>command(mesh,{ids:new Set(mesh.groups[3].keys())}),/分批保存/);
});

test('Dense masks require consent, clip at tile boundaries and retain an open center',()=>{
  const pieces=[quad(.5,-1.5,2,.75),quad(.5,-.25,2,.75),quad(.5,-.75,.75,.5),quad(1.75,-.75,.75,.5)];
  for(let i=0;i<65;i++)pieces.push(quad(1.3+i/180,-.7,1/360,.05));
  const mesh=uvTopology(pieces.map((p,i)=>({...p,node:i})));
  const choose={...scope,ids:new Set(mesh.groups[3].keys())};
  const board={width:8192,height:8192};
  const make=accept=>uvSelectionCommand(mesh,choose,'doc',board,()=>accept);
  assert.equal(make(false),null);
  const result=make(true);
  assert.equal(result.action,'saveUVSelection');
  assert.equal(result.parts.length,2);
  assert.equal(result.parts[0].regions[0].length,2);
  for(const {regions} of result.parts)for(const n of regions.flat(3))assert.ok(n>=0&&n<=1);
});
