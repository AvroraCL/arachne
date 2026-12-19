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
