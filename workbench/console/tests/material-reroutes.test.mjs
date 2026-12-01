import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {defaultMaterialGraph,makeNode,makeGraphNode,compileMaterialGraph,compileNodeGraph,resolveGraphSockets} from '../public/material-graph.mjs';
import {defaultBrushGraph,evaluateBrushGraph} from '../public/paint-library.mjs';
import {cutMaterialWires,firstMaterialInsertion,insertMaterialNode,rerouteMaterialLinks,materialLinkKey,connectMaterialPorts} from '../public/material-graph-edit.mjs';
import {nodeWireCubic,nodeWireGeometry} from '../public/uv-selection-geometry.mjs';
const link=(from,port,to,input)=>({from:{node:from,port},to:{node:to,port:input}});
test('reroutes preserve every channel and surface, infer chain types, reject cycles and incompatible fanout',()=>{
  let graph=defaultMaterialGraph(),serial=0;
  for(const edge of [...graph.links])graph=rerouteMaterialLinks(graph,[{key:materialLinkKey(edge),point:{x:200,y:180}}],{},()=>`r${serial++}`);
  const plan=compileMaterialGraph(graph);assert.equal(plan.nodes.filter(n=>n.type==='reroute').length,9);
  assert.equal(resolveGraphSockets(graph).get('r8').inputs.input,'surface');
  graph=rerouteMaterialLinks(graph,[{key:materialLinkKey(graph.links.find(l=>l.to.node==='r0')),point:{x:100,y:140}}],{},()=>`chain`);
  assert.equal(resolveGraphSockets(graph).get('chain').outputs.output,'color');
  assert.throws(()=>connectMaterialPorts(graph,{node:'r0',port:'output'},{node:'pbr',port:'metallic'}),/类型/);
  assert.throws(()=>connectMaterialPorts(graph,{node:'r0',port:'output'},{node:'chain',port:'input'}),/循环/);
  assert.throws(()=>compileMaterialGraph({...graph,links:graph.links.filter(l=>l.to.node!=='r8')}),/重定向/);
  const before=structuredClone(graph);assert.throws(()=>rerouteMaterialLinks(graph,[{key:'missing',point:{x:0,y:0}}]));assert.deepEqual(graph,before);
});
test('auto insertion uses compatible vacant sockets and preserves branches, with one validated batch',()=>{
  let graph=defaultMaterialGraph();graph.nodes.push(makeNode('math',0,0,'math'));
  const edge=graph.links.find(l=>l.to.port==='roughness');const next=insertMaterialNode(graph,'math',edge);
  assert.equal(next.links.find(l=>l.to.node==='math').to.port,'a');assert.equal(next.links.find(l=>l.to.port==='roughness').from.node,'math');
  assert.deepEqual(next.links.filter(l=>l.to.port==='metallic'),graph.links.filter(l=>l.to.port==='metallic'));
  assert.throws(()=>insertMaterialNode(graph,'math',graph.links[0]),/兼容/);
  assert.throws(()=>insertMaterialNode(next,'math',next.links.find(l=>l.to.node==='math')),/不能/);
  const occupied=connectMaterialPorts(next,{node:'paint',port:'metallic'},{node:'math',port:'b'});
  assert.throws(()=>insertMaterialNode(occupied,'math',occupied.links.find(l=>l.to.port==='height')),/空闲/);
  const reroute=makeNode('reroute',0,0,'r');graph.nodes.push(reroute);assert.ok(insertMaterialNode(graph,'r',graph.links[0]));
});
test('insertion picks the first compatible hit after skipping stale, incident and mismatched wires',()=>{
  let graph=defaultMaterialGraph();
  graph.nodes.push(makeNode('math',0,0,'math'));
  graph=connectMaterialPorts(graph,{node:'paint',port:'metallic'},{node:'math',port:'b'});
  const color=graph.links.find(link=>link.to.port==='color');
  const incident=graph.links.find(link=>link.to.node==='math');
  const roughness=graph.links.find(link=>link.to.port==='roughness');
  const metallic=graph.links.find(link=>link.to.port==='metallic');
  const candidates=[link('missing','value','pbr','roughness'),incident,color,roughness,metallic].map(materialLinkKey);
  assert.equal(firstMaterialInsertion(graph,'math',candidates),roughness);
  assert.equal(firstMaterialInsertion(graph,'math',candidates.slice(0,3)),null);
  assert.equal(firstMaterialInsertion(graph,'math',candidates.toReversed()),metallic);
  assert.equal(insertMaterialNode(graph,'math',roughness).links.find(link=>link.to.port==='a').from.port,'roughness');
});
test('cutting wire keys leaves unrelated branches alone and validates the whole edit',()=>{
  const graph=defaultMaterialGraph();
  const roughness=graph.links.find(link=>link.to.port==='roughness');
  const surface=graph.links.find(link=>link.to.node==='output');
  assert.deepEqual(cutMaterialWires(graph,new Set([materialLinkKey(roughness)])).links,graph.links.filter(link=>link!==roughness));
  const snapshot=structuredClone(graph);
  assert.throws(()=>cutMaterialWires(graph,[roughness,surface].map(materialLinkKey)),/需要连接/);
  assert.deepEqual(graph,snapshot);
});
test('brush scalar and brush-output reroutes survive compilation and evaluate identically',()=>{
  let graph=defaultBrushGraph();graph.nodes.push(makeGraphNode(graph,'value',0,0,'value'));graph.nodes.at(-1).params.value=.3;
  graph=connectMaterialPorts(graph,{node:'value',port:'value'},{node:'brush',port:'opacity'});
  const expected=evaluateBrushGraph(graph);let serial=0;
  graph=rerouteMaterialLinks(graph,graph.links.map(edge=>({key:materialLinkKey(edge),point:{x:100,y:150}})),{},()=>`r${serial++}`);
  assert.deepEqual(evaluateBrushGraph(graph),expected);assert.ok(compileNodeGraph(graph));
});
test('Python evaluates scalar/color/vector/surface reroutes without changing rendered pixels',()=>{
  const original=defaultMaterialGraph();original.nodes.push(makeNode('uv',0,0,'uv'),makeNode('mapping',0,0,'mapping'),makeNode('image',0,0,'image'));
  original.links.push(link('uv','uv','mapping','uv'),link('mapping','uv','image','uv'));
  const edge=original.links.find(l=>l.to.port==='emission');original.links=original.links.filter(l=>l!==edge);original.links.push(link('image','color','pbr','emission'));
  let serial=0;const graph=rerouteMaterialLinks(original,original.links.map(edge=>({key:materialLinkKey(edge),point:{x:100,y:200}})),{},()=>`r${serial++}`);
  const data=JSON.stringify([compileMaterialGraph(original),compileMaterialGraph(graph)]);
  const result=spawnSync(process.env.ARACHNE_PYTHON||'python',['-c',`import json,sys,numpy as np
from tests.python_reference.material_graph import MaterialGraph
plans=json.loads(sys.argv[1]);pixels=np.random.default_rng(5).random((16,14)).astype(np.float32);indices=np.arange(16)
a,b=[MaterialGraph(p,{}).evaluate(pixels,indices,4,4) for p in plans]
assert np.array_equal(a,b)
`,data],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);
});
const point=([x,y])=>({x,y});
function wires(entries){
  return nodeWireGeometry(Object.entries(entries).map(([key,[a,b]])=>({key,cubic:[a,a,b,b]})),1);
}
test('wire batches detect crossings, endpoints, collinear runs and tolerance without cutting distant wires',()=>{
  const geometry=wires({
    crossed:[[0,10],[10,0]],
    endpoint:[[10,0],[20,0]],
    collinear:[[4,0],[8,0]],
    near:[[5,1],[5,3]],
    far:[[5,3],[5,6]],
    degenerate:[[0,0],[0,0]]
  });
  try{
    const ignored=new Set(),cut=(a,b,tolerance,locate=true)=>geometry.cut(point(a),point(b),tolerance,ignored,locate);
    const crossing=cut([0,0],[10,10],0).find(hit=>hit.key==='crossed');
    assert.deepEqual(crossing,{key:'crossed',x:5,y:5,distance:0});
    const hits=cut([0,0],[10,0],2);
    assert.deepEqual(hits.map(hit=>hit.key),['crossed','endpoint','collinear','near','degenerate']);
    assert.deepEqual(hits[3],{key:'near',x:5,y:1,distance:0});
    ignored.add('crossed');ignored.add('collinear');
    assert.deepEqual(cut([0,0],[10,0],2,false).map(hit=>hit.key),['endpoint','near','degenerate']);
    assert.deepEqual(cut([0,0],[0,0],0).map(hit=>hit.key),['degenerate']);
  }finally{geometry.dispose();}
});
test('native cubic sampling follows the displayed curve and retains short wires that double back',()=>{
  const cubic=nodeWireCubic(point([0,0]),point([100,60]));
  assert.deepEqual(cubic,[[0,0],[45,0],[55,60],[100,60]]);
  const short=nodeWireCubic(point([0,80]),point([10,80]));
  const geometry=nodeWireGeometry([{key:'curve',cubic},{key:'short',cubic:short}],1.6);
  try{
    const hits=geometry.cut(point([50,12]),point([50,40]),0,new Set(),true);
    assert.deepEqual(hits,[{key:'curve',x:50,y:30,distance:0}]);
    assert.deepEqual(geometry.nearest(point([50,30]),[49,29,51,31]),[{key:'curve',x:50,y:30,distance:0}]);
    assert.deepEqual(geometry.cut(point([11.5,78]),point([11.5,82]),0,new Set(),false).map(hit=>hit.key),['short']);
    assert.deepEqual(geometry.cut(point([50,40]),point([50,42]),1.25,new Set(),false),[]);
  }finally{geometry.dispose();}
  const empty=nodeWireGeometry([],1);
  try{assert.deepEqual(empty.nearest(point([0,0]),[0,0,1,1]),[]);}finally{empty.dispose();}
});
test('auto insertion considers the closest projection within the node and keeps wire order on ties',()=>{
  const geometry=wires({bottom:[[0,0],[10,0]],top:[[0,4],[10,4]],outside:[[0,6],[10,6]],dot:[[5,3],[5,3]]});
  try{
    assert.deepEqual(geometry.nearest(point([5,2]),[0,0,10,4]),[
      {key:'dot',x:5,y:3,distance:1},
      {key:'bottom',x:5,y:0,distance:2},
      {key:'top',x:5,y:4,distance:2}
    ]);
  }finally{geometry.dispose();}
});
