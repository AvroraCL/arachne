// Native clipboard writes are async and can report failure without throwing.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {reopenTransfer} from './model-transfer-archive.mjs';
import {defaultPaintStackGraph,makeNode} from '../public/material-graph.mjs';
import {editAppearance} from '../public/shader-workflow.mjs';

await using tmp=await createTestRun('m01-node-clipboard-');
const project=await openM01Fixture(tmp.path);
const {runPaintCommands}=await import('../paint.mjs');
const {read}=await import('../store.mjs');
const graph=defaultPaintStackGraph(project.paint);
graph.nodes.push(makeNode('checker',50,490,'pattern'),makeNode('mapRange',355,490,'stretch'));
graph.links.push({from:{node:'pattern',port:'value'},to:{node:'stretch',port:'value'}});
const grouped=editAppearance(graph,new Set(['pattern','stretch']),'group','纹理缩放');
const source=editAppearance(grouped,new Set(['pattern']),'expose','scale');
const prepared=await runPaintCommands(project,{revision:project.revision,operations:[{op:'shader',graph:source}]});
await withTransferBrowser(tmp.path,project.id,async({page,until,serverRead})=>{
  const editor=page.locator('.editor-area[data-editor=shader]').first();
  const stage=editor.locator('.shader-stage');
  const snapshot=async name=>{
    if(process.env.ARACHNE_NODE_PROOFS)await editor.screenshot({path:path.join(process.env.ARACHNE_NODE_PROOFS,name+'.png')});
  };
  await page.evaluate(()=>{
    let text;
    window.arachneDesktop={
      writeNodeClipboard:value=>new Promise(resolve=>{
        window.releaseWrite=ok=>{if(ok)text=value;window.releaseWrite=null;resolve(ok);};
      }),
      readNodeClipboard:async()=>text,
    };
  });
  await stage.focus();await page.keyboard.press('Control+Space');
  await stage.focus();await page.keyboard.press('Home');
  const group=stage.locator('.shader-group-title');
  await group.click();await snapshot('group');
  const selected=stage.locator('.shader-node.selected');
  assert.equal(await selected.count(),2);
  const cut=async ok=>{
    await stage.focus();await page.keyboard.press('Control+x');
    await page.waitForFunction(()=>!!window.releaseWrite);
    await page.evaluate(ok=>window.releaseWrite(ok),ok);
  };
  await cut(false);
  await until(async()=>await group.count()===0||/剪贴板/.test(await editor.locator('.shader-error').textContent()),'拒绝写剪贴板');
  assert.deepEqual((await serverRead()).revision,prepared.revision,'clipboard rejection must not cut the nodes');
  assert.equal(await selected.count(),2);
  await snapshot('rejected');
  await cut(true);
  await group.waitFor({state:'detached'});
  assert.equal((await serverRead()).revision,prepared.revision+1);
  await stage.focus();await page.keyboard.press('Control+v');
  await group.waitFor();
  const pasted=await serverRead();
  assert.equal(pasted.revision,prepared.revision+2);
  const copies=pasted.paint.materialGraph.nodes.filter(n=>n.ui?.group);
  assert.equal(copies.length,2);
  assert.deepEqual(copies[0].ui.expose,['scale']);
  assert.ok(pasted.paint.materialGraph.links.some(l=>l.from.node===copies[0].id&&l.to.node===copies[1].id));
  assert.equal(await selected.count(),2);
  await snapshot('pasted');
  await stage.focus();await page.keyboard.press('Control+z');
  await group.waitFor({state:'detached'});
  await stage.focus();await page.keyboard.press('Control+z');
  await group.waitFor();
  assert.deepEqual((await serverRead()).paint.materialGraph,prepared.paint.materialGraph);
  assert.equal(await selected.count(),2,'undo Cut must select both restored nodes');
  await page.setViewportSize({width:590,height:660});
  await stage.focus();await page.keyboard.press('Home');
  await group.click();await snapshot('narrow');
  assert.equal(await stage.locator('.shader-node.selected[data-active]').count(),1);
  const port=(id,direction,name)=>stage.locator(`[data-node="${id}"] [data-direction="${direction}"][data-port="${name}"]`);
  async function point(locator){
    const {x,y,width,height}=await locator.boundingBox();
    await page.mouse.move(x+width/2,y+height/2,{steps:5});
  }
  await point(port('pattern','out','value'));await page.mouse.down();
  await point(port('pbr','in','roughness'));
  await stage.locator('[data-link-target]').waitFor();
  assert.match(await editor.locator('.shader-error').textContent(),/松开连接.*粗糙度/);
  await snapshot('valid');
  await point(port('pbr','in','color'));
  await stage.locator('[data-link-invalid]').waitFor();
  assert.match(await editor.locator('.shader-error').textContent(),/无法连接/);
  await snapshot('invalid');
  await page.keyboard.press('Escape');await page.mouse.up();
  assert.equal(await stage.locator('[data-link-target],[data-link-invalid],.pending').count(),0);
  assert.equal(await editor.locator('.shader-error').textContent(),'');
  assert.deepEqual((await serverRead()).paint.materialGraph,prepared.paint.materialGraph);
});
await reopenTransfer(read(project.id),tmp.path);
console.log('PASS M-01 rejected clipboard, cut/paste, group controls and wires, two undos and archive reopen');
