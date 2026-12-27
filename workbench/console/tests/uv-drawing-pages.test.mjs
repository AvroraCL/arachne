import assert from 'node:assert/strict';
import test from 'node:test';
import {selectedDrawingPages,drawingSelectionMenu} from '../public/uv-drawing-pages.mjs';
import {drawingSelectionPlan,uvSelectionCommand} from '../public/uv-drawing-selection.mjs';
import {uvTopology} from '../public/uv-topology.mjs';
import {drawingDocumentLimit} from '../public/uv-selection-geometry.mjs';

const triangle=(vertices,node=0)=>({vertices,corners:[0,1,2],islands:[0],faces:[0],primitive:0,node});
const mesh=uvTopology([triangle([[0,0],[1,0],[1,1]]),triangle([[1,-1],[1,0],[2,-1]],1),
  triangle([[8.1,-98.2],[8.5,-98.4],[8.3,-99]],2)]);
const ids=new Set([0,1]),scope={slot:'Tile',mode:3,ids,set:0};
const menu=documents=>drawingSelectionMenu({mesh,mode:3,selected:ids,tiles:[1001,1002,1012,1999],enabled:true,
  dimensions:()=>[512,512],documents});

test('Selection tiles use actual area, preserve whole-tile borders and ignore zero area and repeated space',()=>{
  assert.deepEqual(selectedDrawingPages(mesh,3,ids),[1001,1012]);
  assert.deepEqual(selectedDrawingPages(mesh,2,new Set([2])),[1999]);
  const pages=vertices=>selectedDrawingPages(uvTopology([triangle(vertices)]),2,new Set([0]));
  assert.deepEqual(pages([[0,0],[1,1],[2,2]]),[]);
  assert.deepEqual(pages([[-1,0],[0,.5],[-1,1]]),[]);
  assert.deepEqual(pages([[9,-98],[10,-98],[9,-99]]),[]);
  assert.deepEqual(pages([[.25,.75],[.75,.75],[.25,.25]]),[1001]);
  assert.deepEqual(pages([[.75,-.5],[1.25,-.5],[.75,.5]]),[1001,1011,1012]);
  // No vertices or wire lines inside the central tile.
  assert.deepEqual(pages([[0,1],[5,1],[0,-4]]),[
    1001,1002,1003,1004,1005,1011,1012,1013,1014,1021,1022,1023,1031,1032,1041]);
});

test('Page spans agree with exact solid clipping across UDIM rows',()=>{
  let seed=1001;
  const next=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)>>>28)/4;
  for(let n=0;n<48;n++){
    const tri=uvTopology([triangle(Array.from({length:3},()=>[next(),1-next()]))]);
    const chosen={...scope,ids:new Set([0])};
    const expected=[];
    for(let row=0;row<4;row++)for(let col=0;col<4;col++){
      const page=1001+10*row+col;
      try{
        uvSelectionCommand(tri,{...chosen,page},'id',{width:4096,height:4096});
        expected.push(page);
      }catch(e){assert.match(e.message,/没有可绘制区域/);}
    }
    assert.deepEqual(selectedDrawingPages(tri,3,chosen.ids),expected,JSON.stringify(tri.points));
  }
});

test('Multi-board plans check all targets before submitting and leave existing documents alone',()=>{
  const docs=Object.fromEntries(Array.from({length:drawingDocumentLimit()-1},(_,n)=>['doc'+n,{name:'D'+n}]));
  const selected=menu(docs);
  assert.equal(selected.children[0].enabled,false);
  assert.deepEqual(selected.children.slice(2).map(s=>s.label),['UDIM 1001','UDIM 1012']);
  const doc={paint:{imageDocuments:docs}},targets=[{page:1001,size:[512,512]},{page:1012,size:[2048,2048]}];
  const plan=()=>drawingSelectionPlan(doc,mesh,scope,targets,new Map(),{selection:true});
  assert.throws(plan,/可新建 1 张/);
  delete docs.doc1;
  assert.equal(menu(docs).children[0].enabled,true);
  assert.deepEqual(plan().operations.map(o=>o.action),['create','addLayer','saveSelection','create','addLayer','saveSelection']);
  targets[1].page=1002;
  assert.throws(plan,/1002.*没有/);
  assert.equal(Object.keys(docs).length,drawingDocumentLimit()-2);
});
