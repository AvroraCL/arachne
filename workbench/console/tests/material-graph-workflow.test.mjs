import test from 'node:test';
import assert from 'node:assert/strict';
import {compileMaterialGraph,defaultMaterialGraph,makeNode,nodeTypes} from '../public/material-graph.mjs';
import {copyMaterialNodes,pasteMaterialNodes} from '../public/material-graph-edit.mjs';
import {editAppearance,layoutGraph,previewOutput} from '../public/shader-workflow.mjs';

test('output isolation compiles without mutating original nodes or wires',()=>{
  for(const type of ['voronoi','coordinates','uv','noise','geometryNormal','principled','transparent','emission','color']){
    const graph=defaultMaterialGraph();
    graph.nodes.push(makeNode(type,0,0,'test'));
    const old=structuredClone(graph);
    for(const [i,key] of Object.keys(nodeTypes[type].outputs).entries()){
      const result=previewOutput(graph,'test',i);
      assert.equal(result.port,key);
      const plan=compileMaterialGraph(result.graph,{});
      assert.ok(plan.nodes.some(n=>n.id==='test'),type);
      assert.deepEqual(graph,old);
    }
  }
});

test('group copies retain exposed parameters but get independent identities',()=>{
  const source=defaultMaterialGraph(),ids=new Set(['pattern','map']);
  source.nodes.push(makeNode('checker',0,0,'pattern'),makeNode('mapRange',240,0,'map'));
  source.links.push({from:{node:'pattern',port:'value'},to:{node:'map',port:'value'}});
  let graph=editAppearance(source,ids,'group','漆面');
  graph=editAppearance(graph,new Set(['pattern']),'expose','scale');
  graph=editAppearance(graph,ids,'toggleGroup');
  const copy=pasteMaterialNodes(defaultMaterialGraph(),copyMaterialNodes(graph,ids),{},{x:100,y:200});
  const [a,b]=copy.graph.nodes.filter(n=>n.ui);
  assert.notEqual(a.ui.group,graph.nodes.at(-2).ui.group);
  assert.equal(a.ui.group,b.ui.group);
  assert.equal(a.ui.fold,true);
  assert.deepEqual(a.ui.expose,['scale']);
  compileMaterialGraph(copy.graph,{});
  const arranged=layoutGraph(source);
  assert.ok(arranged.nodes.at(-1).x>arranged.nodes.at(-2).x);
});

test('mute bypasses the connected source but retains editable wires',()=>{
  const g=defaultMaterialGraph();
  const wire=g.links.find(l=>l.to.port==='roughness');
  wire.to={node:'map',port:'value'};
  g.nodes.push(makeNode('mapRange',0,0,'map'));
  g.links.push({from:{node:'map',port:'value'},to:{node:'pbr',port:'roughness'}});
  const muted=editAppearance(g,new Set(['map']),'mute');
  const plan=compileMaterialGraph(muted,{});
  assert.equal(plan.nodes.find(n=>n.type==='pbr').inputs.roughness.node,'paint');
  assert.deepEqual(muted.links,g.links);
  assert.throws(()=>compileMaterialGraph(editAppearance(g,new Set([g.nodes.find(n=>n.type==='output').id]),'mute'),{}));
});

test('shared groups propagate internal wires and parameters, preserving local boundaries',async()=>{
  const {editSharedShader}=await import('../shared-shader.mjs');
  const graph=defaultMaterialGraph(),slot=()=>({layers:[],materialGraph:defaultMaterialGraph()});
  graph.nodes.push(makeNode('checker',0,0,'pattern'),makeNode('mapRange',240,0,'map'));
  graph.links.push({from:{node:'pattern',port:'value'},to:{node:'map',port:'value'}});
  const source=editAppearance(graph,new Set(['pattern','map']),'group','漆面');
  const other=slot(),root={source:{material:'A'},paint:{assets:{},materialGraph:source,textureSets:{B:other}}};
  const b={source:{material:'B'},paint:other};
  editSharedShader(b,root,{linkFrom:'A',group:source.nodes.at(-1).ui.group});
  const next=structuredClone(other.materialGraph);
  next.nodes.find(n=>n.id==='pattern').params.scale=7;
  next.nodes.at(-1).x=800;
  root.paint.materialGraph.nodes.push(makeNode('math',600,0,'external'));
  root.paint.materialGraph.links.push({from:{node:'map',port:'value'},to:{node:'external',port:'a'}});
  const expected=structuredClone(root.paint.materialGraph);
  expected.nodes.find(n=>n.id==='pattern').params.scale=7;
  editSharedShader(b,root,{graph:next});
  const result=root.paint.materialGraph;
  assert.deepEqual(result,expected,'unrelated slots must retain their node and wire order');
  assert.equal(result.nodes.find(n=>n.id==='pattern').params.scale,7);
  assert.equal(result.nodes.find(n=>n.id==='map').x,240);
  assert.ok(result.links.some(l=>l.to.node==='external'));
  assert.equal(result.links.filter(l=>l.to.node==='map').length,1);
  assert.throws(()=>editSharedShader(b,root,{linkFrom:'A',group:next.nodes.at(-1).ui.group}),/已使用/);
  const framed=editAppearance(next,new Set(['map']),'frame','框架');
  assert.throws(()=>editSharedShader(b,root,{graph:framed}),/独立节点组/);
  assert.deepEqual(root.paint.materialGraph,expected);
  assert.deepEqual(other.materialGraph,next);
  const local=editAppearance(next,new Set(['map']),'ungroup');
  editSharedShader(b,root,{graph:editAppearance(local,new Set(['map']),'frame','框架')});
  assert.deepEqual(root.paint.materialGraph,expected);
  assert.equal(other.materialGraph.nodes.at(-1).ui.frame,true);
});

test('group controls address the active group within a mixed selection',()=>{
  const graph=defaultMaterialGraph();
  graph.nodes.push(makeNode('checker',0,0,'pattern'),makeNode('mapRange',240,0,'map'));
  const group=editAppearance(graph,new Set(['pattern','map']),'group','漆面');
  const mixed=new Set(['paint','pattern']);
  const folded=editAppearance(group,mixed,'toggleGroup',undefined,'pattern');
  assert.deepEqual(folded.nodes.filter(n=>n.ui?.fold).map(n=>n.id),['pattern','map']);
  const local=editAppearance(folded,mixed,'ungroup',undefined,'pattern');
  assert.equal(local.nodes.some(n=>n.ui?.group),false);
  assert.deepEqual(local.nodes[0],graph.nodes[0]);
  assert.deepEqual(local.links,graph.links);
});
