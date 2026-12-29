// Blender's Delete and Reconnect must preserve external branches. A plain
// Delete still disconnects, and a duplicate never steals downstream wires.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {defaultMaterialGraph,makeNode} from '../public/material-graph.mjs';
import {connectMaterialPorts} from '../public/material-graph-edit.mjs';

await using tmp=await createTestRun('m01-node-reconnect-');
const project=await openM01Fixture(tmp.path);
const {runPaintCommands}=await import('../paint.mjs');
let graph=defaultMaterialGraph();
graph.nodes.push(makeNode('mapRange',335,535,'stretch'),makeNode('math',645,535,'ambiguous'));
const wire=(node,port,target,input)=>{graph=connectMaterialPorts(graph,{node,port},{node:target,port:input});};
wire('paint','roughness','stretch','value');
wire('stretch','value','pbr','roughness');
wire('stretch','value','pbr','ao');
wire('paint','metallic','ambiguous','a');
wire('paint','roughness','ambiguous','b');
wire('ambiguous','value','pbr','height');
const prepared=await runPaintCommands(project,{revision:project.revision,operations:[{op:'shader',graph}]});
await withTransferBrowser(tmp.path,project.id,async({page,serverRead,until})=>{
  const editor=page.locator('.editor-area[data-editor=shader]').first(),stage=editor.locator('.shader-stage');
  const node=id=>stage.locator('[data-node="'+id+'"] .shader-node-title');
  const snap=async name=>{
    if(process.env.ARACHNE_NODE_PROOFS)await editor.screenshot({path:path.join(process.env.ARACHNE_NODE_PROOFS,name+'.png')});
  };
  const press=async key=>{await stage.focus();await page.keyboard.press(key);};
  const input=(g,port,id='pbr')=>g.links.find(l=>l.to.node===id&&l.to.port===port)?.from;
  const undo=async()=>{
    await press('Control+z');
    await node('stretch').waitFor();
    await until(async()=>await stage.locator('.shader-node').count()===graph.nodes.length,'撤销节点操作');
    assert.deepEqual((await serverRead()).paint.materialGraph,prepared.paint.materialGraph);
    assert.equal(await stage.locator('.shader-node.selected').getAttribute('data-node'),'stretch');
  };
  await press('Control+Space');await press('Home');
  await node('stretch').click();
  await press('Control+Delete');
  await node('stretch').waitFor({state:'detached'});
  const after=(await serverRead()).paint.materialGraph;
  await snap('node-reconnected');
  console.log('reconnected',input(after,'roughness'),input(after,'ao'));
  for(const port of ['roughness','ao'])assert.deepEqual(input(after,port),{node:'paint',port:'roughness'});
  assert.deepEqual(input(after,'height'),input(graph,'height'));
  await undo();
  await press('Delete');
  await node('stretch').waitFor({state:'detached'});
  assert.equal(input((await serverRead()).paint.materialGraph,'roughness'),undefined);
  await undo();
  await node('ambiguous').click({modifiers:['Shift']});
  const before=await serverRead();
  await press('Control+Delete');
  await until(async()=>/重连/.test(await editor.locator('.shader-error').textContent()),'有歧义时保留连线');
  assert.deepEqual(await serverRead(),before);
  await snap('node-ambiguous');
  await node('stretch').click();
  for(const shortcut of ['Control+Shift+d','Shift+d']){
    await press(shortcut);
    await until(async()=>await stage.locator('.shader-node').count()===graph.nodes.length+1,'复制节点');
    const duplicate=(await serverRead()).paint.materialGraph;
    const copy=duplicate.nodes.at(-1);
    assert.deepEqual(input(duplicate,'value',copy.id),input(graph,'value','stretch'));
    assert.deepEqual(input(duplicate,'roughness'),input(graph,'roughness'));
    assert.equal(duplicate.links.filter(l=>l.from.node===copy.id).length,0);
    await undo();
  }
  await node('stretch').click({button:'right'});
  const reconnect=page.getByRole('menuitem',{name:'删除并重连'});
  assert.match(await reconnect.innerText(),/Ctrl.*Delete/);
  await snap('node-reconnect-menu');
  await reconnect.click();
  await node('stretch').waitFor({state:'detached'});
  assert.deepEqual((await serverRead()).paint.materialGraph,after);
  await undo();
});
