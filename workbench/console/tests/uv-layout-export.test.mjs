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

test('SVG wire paths preserve page-local dimensions and clip overhanging edges',async()=>{
  const {layoutSvg}=await import('../public/uv-layout-export.mjs');
  const text=await (await layoutSvg([[.4,-.5],[2.5,-.5]],[{ids:[0,1],island:7}],1012,[800,400])).text();
  assert.match(text,/viewBox="0 0 800 400"/);
  assert.match(text,/id="UV-8-1"/);
  assert.match(text,/0\.0000 200\.0000/);
  assert.match(text,/800\.0000 200\.0000/);
  assert.equal(text.match(/<path /g).length,1);
});

test('all edges of a selected quad become one closed, editable SVG ring',async()=>{
  const {layoutSvg}=await import('../public/uv-layout-export.mjs');
  const data=await (await layoutSvg(mesh.points,lines(3,[1],true),1012,[4096,4096])).text();
  assert.equal(data.match(/<path /g).length,1);
  assert.equal(data.match(/L/g).length,3);
  assert.match(data,/Z"\/>/);
});

test('UV wire import groups per island or per sheet without adjoining disconnected strokes',async()=>{
  const {uvWireSheet}=await import('../public/drawing-svg-wire.mjs');
  const {layoutSvg}=await import('../public/uv-layout-export.mjs');
  const points=[[0,0],[.2,.2],[.4,.4],[.6,.6],[.8,.8],[1,1]];
  const edges=[{ids:[0,1],island:7},{ids:[2,3],island:7},{ids:[4,5],island:9}];
  const text=await (await layoutSvg(points,edges,1001,[1024,768])).text();
  const sheet=uvWireSheet(text);
  assert.equal(sheet.islands,2);
  assert.equal(sheet.layers,2);
  assert.equal(sheet.single,true);
  for(const merge of [false,true]){
    const joined=sheet.materialize(merge);
    assert.equal(joined.match(/<path /g).length,merge?1:2);
    assert.equal(joined.match(/M/g).length,3);
    assert.equal(joined.match(/L/g).length,3);
    assert.doesNotMatch(joined,/Z/);
  }
  // A styled sheet belongs to the normal SVG importer, never this optimizer.
  for(const attr of ['transform="scale(2)"','stroke="red"','onload="bad()"','style="opacity:.5"'])
    assert.equal(uvWireSheet(text.replace('<path ','<path '+attr+' ')),null);
  assert.equal(uvWireSheet(text.replace('</svg>','<script/>\n</svg>')),null);
  assert.equal(uvWireSheet(text.replace('fill="none"','fill="red"')),null);
  const dense=text.replace(/<path .*\n/g,'').replace('</svg>',text.split('\n')[1].concat('\n').repeat(1025)+'</svg>');
  const split=uvWireSheet(dense);
  assert.equal(split.layers,2);
  assert.equal(split.single,false);
  assert.throws(()=>split.materialize(true),/按岛导入/);
});

test('a cached guide keeps the export writer’s clipped coordinates and split order, even across packets',async()=>{
  const {layoutSvg,packedGuide,packedGuideSVG}=await import('../public/uv-layout-export.mjs');
  const page=1012,size=[8192,2048];
  const count=34883;
  const points=Array.from({length:count+1},(_,i)=>[.99+1.02*i/count,-.5+(i%7)*1e-6]);
  const lines=Array.from({length:count},(_,i)=>({ids:[i,i+1],island:2,boundary:i%37!==0}));
  const ready=packedGuide(points,lines,page,size);
  for(const outline of [true,false]){
    const selected=outline?lines.filter(e=>e.boundary):lines;
    const expected=await layoutSvg(points,selected,page,size,()=>{},true);
    const actual=await packedGuideSVG(ready,outline,()=>{});
    assert.ok((await expected.text())===(await actual.text()));
  }
  await assert.rejects(()=>packedGuideSVG(ready,false,()=>{throw Error('cancel');}),/cancel/);
  assert.equal(packedGuide(points,{length:131073},page,size),undefined);
  const inner=packedGuide(points,[lines[0]],page,size);
  assert.throws(()=>packedGuideSVG(inner,true,()=>{}),/没有岛边界/);
});

test('UDIM grid-aligned edges follow only the selected incident faces of a crossing island',async()=>{
  const {uvWireTopology}=await import('../public/uv-topology.mjs');
  for(const [vertices,pages] of [
    [[[1,.25],[1,.75],[.5,.5],[1.5,.5]],[1001,1002]],
    [[[.25,0],[.75,0],[.5,.5],[.5,-.5]],[1001,1011]]
  ]){
    const layout=[{vertices,corners:[0,1,2,1,0,3],islands:[0,0]}];
    const full=uvTopology(layout),wire=uvWireTopology(layout);
    for(const [face,page] of pages.entries()){
      const picked=selectionEdges(full,{mode:2,ids:new Set([face]),outline:true});
      const sheets=layoutEdges(full,undefined,picked);
      assert.deepEqual([...sheets.keys()],[page]);
      assert.equal(sheets.get(page).length,3);
      for(const version of [full,wire]){
        const all=layoutEdges(version);
        assert.equal(all.get(page).length,3);
        assert.ok(all.get(page).includes(version.edges[0]));
      }
    }
    const shared=selectionEdges(full,{mode:1,ids:new Set([0])});
    assert.deepEqual([...layoutEdges(full,undefined,shared).keys()].sort(),pages);
    const outline=selectionEdges(full,{mode:2,ids:new Set([0,1]),outline:true});
    for(const lines of layoutEdges(full,undefined,outline).values())assert.equal(lines.length,2);
  }
});
