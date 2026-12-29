// A copied shader group is local. A linked group's internals are shared,
// while each material owns its placement, collapse state and external links.
import assert from 'node:assert/strict';
import {createTestRun} from './test-run-directory.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {makeNode,defaultPaintStackGraph} from '../public/material-graph.mjs';
import {copyMaterialNodes,pasteMaterialNodes,startMaterialLinkDrag,dropMaterialLink,materialLinkKey,muteMaterialWires} from '../public/material-graph-edit.mjs';
import {editAppearance} from '../public/shader-workflow.mjs';

await using tmp=await createTestRun('m01-shader-links-');
const project=await openM01Fixture(tmp.path);
const {read,travel}=await import('../store.mjs');
const {runPaintCommands}=await import('../paint.mjs');
const primary=project.source.material;
const current=()=>read(project.id);
const edit=async(name,operation)=>{
  const doc=current();
  return runPaintCommands(doc,{revision:doc.revision,operations:[
    {op:'textureSet',name,edit:{op:'shader',...operation}}
  ]});
};
const graph=defaultPaintStackGraph(project.paint);
graph.nodes.push(makeNode('checker',30,10,'pattern'),makeNode('mapRange',270,10,'map'),
  makeNode('math',500,10,'local'));
graph.links.push({from:{node:'pattern',port:'value'},to:{node:'map',port:'value'}},
  {from:{node:'map',port:'value'},to:{node:'local',port:'a'}});
const ids=new Set(['pattern','map']);
const group=editAppearance(graph,ids,'group','漆面');
const exposed=editAppearance(group,new Set(['pattern']),'expose','scale');
await edit(primary,{graph:exposed});
const linked=await edit('Signal',{linkFrom:primary,group:exposed.nodes.find(n=>n.id==='pattern').ui.group});
const signal=linked.paint.textureSets.Signal.materialGraph;
const before=linked.paint.materialGraph;
const copy=pasteMaterialNodes(signal,copyMaterialNodes(signal,ids),linked.paint.assets,{x:50,y:1300});
const pasted=await edit('Signal',{graph:copy.graph});
assert.deepEqual(pasted.paint.materialGraph,before,'pasting an independent copy must not rewrite the other material');
const after=pasted.paint.textureSets.Signal.materialGraph;
const copied=after.nodes.filter(n=>copy.selection.includes(n.id));
assert.equal(copied.length,2);
assert.equal(copied[0].ui.group,copied[1].ui.group);
assert.notEqual(copied[0].ui.group,signal.nodes.find(n=>n.id==='pattern').ui.group);
assert.deepEqual(copied[0].ui.expose,['scale']);
assert.ok(after.links.some(l=>l.from.node===copied[0].id&&l.to.node===copied[1].id));
travel(project.id,pasted.revision,'undo');
assert.deepEqual(current().paint,linked.paint);
travel(project.id,current().revision,'redo');
assert.deepEqual(current().paint,pasted.paint);
const folded=editAppearance(after,ids,'toggleGroup');
const pattern=folded.nodes.find(n=>n.id==='pattern');
pattern.x+=50;pattern.params.scale=17;
const updated=await edit('Signal',{graph:folded});
const expected=structuredClone(before);
expected.nodes.find(n=>n.id==='pattern').params.scale=17;
assert.deepEqual(updated.paint.materialGraph,expected,'only the linked definition should change');
travel(project.id,updated.revision,'undo');
assert.deepEqual(current().paint,pasted.paint);
const input={node:'map',port:'value'};
const drag=startMaterialLinkDrag(after,input,false,false);
const cut=dropMaterialLink(after,drag,null,false);
const removed=await edit('Signal',{graph:cut});
assert.deepEqual(removed.paint.materialGraph.links,before.links.filter(l=>l.to.node!=='map'));
const reverse=startMaterialLinkDrag(cut,input,false,false);
const restored=dropMaterialLink(cut,reverse,{node:'pattern',port:'value'},false);
const rewired=await edit('Signal',{graph:restored});
assert.ok(rewired.paint.materialGraph.links.some(l=>l.to.node==='map'&&l.from.node==='pattern'));
assert.ok(rewired.paint.materialGraph.links.some(l=>l.from.node==='map'&&l.to.node==='local'));
travel(project.id,rewired.revision,'undo');
assert.deepEqual(current().paint,removed.paint);
travel(project.id,current().revision,'undo');
assert.deepEqual(current().paint,pasted.paint);
console.log('PASS M-01 shared shader paste, exposed controls, local layout, linked change, detach, reconnect, undo and redo');

const muted=muteMaterialWires(after,[materialLinkKey(drag.detached[0])]);
const pending=await edit('Signal',{graph:muted});
const move=startMaterialLinkDrag(muted,input,false,false);
const shifted=dropMaterialLink(muted,move,{node:'map',port:'fromMin'},false);
const moved=await edit('Signal',{graph:shifted});
for(const stack of [moved.paint,moved.paint.textureSets.Signal]){
  const wire=stack.materialGraph.links.find(l=>l.from.node==='pattern'&&l.to.node==='map');
  assert.equal(wire.to.port,'fromMin');assert.equal(wire.muted,true);
}
travel(project.id,moved.revision,'undo');
assert.deepEqual(current().paint,pending.paint);
travel(project.id,current().revision,'redo');
assert.deepEqual(current().paint,moved.paint);
await reopenTransfer(current(),tmp.path);
console.log('PASS M-01 muted branch survives shared group rewiring, undo, redo and archive reopen');
