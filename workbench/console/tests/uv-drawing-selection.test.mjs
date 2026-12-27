import test from 'node:test';
import assert from 'node:assert/strict';
import {uvTopology} from '../public/uv-topology.mjs';
import {uvSelectionCommand,captureUVFaces,recallUVSelection} from '../public/uv-drawing-selection.mjs';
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

test('Remember selected triangles, including a UV island that covers only part of a face',()=>{
  const geometry=quad(1,-1,.8,.6);
  geometry.faces=[0,0];
  geometry.islands=[0,1];
  const mesh=uvTopology([geometry]);
  mesh.pinTopology='stable';
  const selected=captureUVFaces(mesh,scope);
  const next=quad(1.2,-.9,.5,.5);
  next.faces=[0,0];next.islands=[5,9];
  const result={layout:[next],set:1,pinTopology:mesh.pinTopology};
  const doc={width:8192,height:2048};
  const save=recallUVSelection(selected,result,scope,'board',doc);
  assert.deepEqual(save,uvSelectionCommand(uvTopology([next]),scope,'board',doc));
  assert.equal(save.patch.regions[0][0].length,3);
  const all=captureUVFaces(mesh,{...scope,mode:2});
  const full=recallUVSelection(all,result,scope,'board',doc);
  assert.equal(full.patch.regions[0][0].length,4);
  for(const pick of [selected,all]){
    for(const bad of [{pinTopology:'changed'},{set:0},{layout:[]}]){
      assert.throws(()=>recallUVSelection(pick,{...result,...bad},scope,'board',doc),/接缝已变化/);
    }
    assert.throws(()=>recallUVSelection(pick,result,{...scope,slot:'Other'},'board',doc),/接缝已变化/);
    assert.throws(()=>recallUVSelection(pick,result,{...scope,page:1001},'board',doc),/没有可绘制区域/);
  }
  assert.throws(()=>recallUVSelection({...selected,packed:'invalid'},result,scope,'board',doc),/接缝已变化/);
});

test('Triangle recall tracks primitive order and never stores UV values in a project',()=>{
  const mesh=uvTopology([quad(1,-1,.5,.5),quad(1.5,-.5,.4,.4,1)]);
  mesh.pinTopology='stable';
  const pick={...scope,ids:new Set([1])};
  const stored=captureUVFaces(mesh,pick);
  assert.deepEqual(Object.keys(stored),['slot','set','packed']);
  const layout=[quad(1,-1,.45,.45),quad(1.1,-.5,.3,.4,1)];
  const result={layout,set:1,pinTopology:'stable'};
  const doc={width:8192,height:2048};
  assert.deepEqual(recallUVSelection(stored,result,pick,'board',doc),uvSelectionCommand(uvTopology(layout),pick,'board',doc));
});

test('An isolated 8K hairline keeps its vector footprint inside a valid edit window',()=>{
  for(const [width,height] of [[8192,128],[128,8192],[8192,8192]]){
    const board={width,height},vertical=width>=height;
    for(const pixel of [0,1,776,777,8190,8191]){
      const pos=pixel/8192,n=1/8192;
      const mesh=uvTopology([vertical?quad(pos,0,n,1):quad(0,pos,1,n)]);
      const {rect,regions}=command(mesh,{page:1001},board);
      const axis=vertical?0:1;
      const coords=regions.flat(2).map(v=>v[axis]);
      near(Math.min(...coords),pos);
      near(Math.max(...coords),pos+n);
      near(rect[axis+2]-rect[axis],1/4096);
      assert.ok(rect[axis]<=pos&&rect[axis+2]>=pos+n);
      const paint={imageDocuments:{board:{...board,selections:[]}}};
      imageDocumentOperation(paint,{op:'image',action:'saveSelection',documentId:'board',
        patch:{name:'thin',rect,regions}});
      assert.deepEqual(paint.imageDocuments.board.selections[0].regions,regions);
      assert.throws(()=>command(mesh,{page:1001}),/没有可绘制区域/);
    }
  }
});
