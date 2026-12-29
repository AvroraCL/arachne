// Existing connected nodes must remain safe to rearrange across other wires.
// Unconnected nodes may be inserted, and Alt should update the preview in place.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {defaultMaterialGraph,makeNode} from '../public/material-graph.mjs';
import {connectMaterialPorts} from '../public/material-graph-edit.mjs';

await using tmp=await createTestRun('m01-node-insertion-');
const project=await openM01Fixture(tmp.path);
const {runPaintCommands}=await import('../paint.mjs');
let graph=defaultMaterialGraph();
graph.nodes[1].x=830;graph.nodes[2].x=1140;
graph.nodes.push(makeNode('math',60,570,'scale'),makeNode('math',460,570,'loose'));
graph=connectMaterialPorts(graph,{node:'paint',port:'roughness'},{node:'scale',port:'a'});
graph=connectMaterialPorts(graph,{node:'scale',port:'value'},{node:'pbr',port:'roughness'});
const initial=await runPaintCommands(project,{revision:project.revision,operations:[{op:'shader',graph}]});
await withTransferBrowser(tmp.path,project.id,async({page,serverRead,until})=>{
  const editor=page.locator('.editor-area[data-editor=shader]').first(),stage=editor.locator('.shader-stage');
  const snap=async name=>{
    if(process.env.ARACHNE_NODE_PROOFS)await editor.screenshot({path:path.join(process.env.ARACHNE_NODE_PROOFS,name+'.png')});
  };
  const node=id=>stage.locator('.shader-node[data-node="'+id+'"]');
  const center=async loc=>{
    const {x,y,width,height}=await loc.boundingBox();
    return [x+width/2,y+height/2];
  };
  const changed=revision=>until(async()=>{const d=await serverRead();return d.revision>revision&&d;},'保存节点移动');
  const press=async key=>{await stage.focus();await page.keyboard.press(key);};
  const undo=async revision=>{
    await press('Control+z');
    const doc=await changed(revision);
    assert.deepEqual(doc.paint.materialGraph,initial.paint.materialGraph);
    await until(async()=>await node('scale').evaluate(el=>el.style.left==='60px')&&await node('loose').evaluate(el=>el.style.left==='460px'),'还原节点位置');
    return doc;
  };
  const start=async id=>{
    const source=await center(node(id).locator('.shader-node-title'));
    const origin=await center(node(id));
    const target=await Promise.all(['paint','pbr'].map(key=>center(node(key).locator('.shader-port[data-port=metallic]'))));
    await page.mouse.move(...source);
    await page.mouse.down();
    await page.mouse.move(...source.map((v,k)=>v-origin[k]+(target[0][k]+target[1][k])/2),{steps:10});
    return stage.locator('path.inserting').count();
  };
  await press('Control+Space');await press('Home');
  const highlights=await start('scale');
  await snap('node-cross-connected');
  await page.mouse.up();
  const moved=await changed(initial.revision);
  const links=moved.paint.materialGraph.links;
  console.log({highlights,scaleInputs:links.filter(l=>l.to.node==='scale').map(l=>l.from.port)});
  assert.equal(highlights,0);
  assert.deepEqual(links,initial.paint.materialGraph.links);
  const restored=await undo(moved.revision);
  assert.equal(await start('loose'),1);
  await snap('node-cross-loose');
  await page.keyboard.down('Alt');
  assert.equal(await stage.locator('path.inserting').count(),0);
  await snap('node-cross-alt');
  await page.mouse.up();await page.keyboard.up('Alt');
  const placed=await changed(restored.revision);
  assert.deepEqual(placed.paint.materialGraph.links,initial.paint.materialGraph.links);
  const back=await undo(placed.revision);
  assert.equal(await start('loose'),1);
  await page.keyboard.down('Alt');await page.keyboard.up('Alt');
  assert.equal(await stage.locator('path.inserting').count(),1);
  await page.mouse.up();
  const inserted=await changed(back.revision);
  const input=inserted.paint.materialGraph.links.find(l=>l.to.node==='loose');
  assert.deepEqual(input.from,{node:'paint',port:'metallic'});
  assert.deepEqual(inserted.paint.materialGraph.links.find(l=>l.to.port==='metallic').from,{node:'loose',port:'value'});
  await undo(inserted.revision);
});
