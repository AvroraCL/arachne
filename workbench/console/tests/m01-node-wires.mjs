// Exercise cancellation with real pointer capture and both mouse buttons.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {defaultPaintStackGraph,makeNode} from '../public/material-graph.mjs';
import {editAppearance} from '../public/shader-workflow.mjs';

await using tmp=await createTestRun('m01-node-wires-');
const project=await openM01Fixture(tmp.path);
const {runPaintCommands}=await import('../paint.mjs');
const graph=defaultPaintStackGraph(project.paint);
graph.nodes.push(makeNode('checker',50,490,'pattern'),makeNode('mapRange',355,490,'stretch'));
graph.links.push({from:{node:'pattern',port:'value'},to:{node:'stretch',port:'value'}});
const grouped=editAppearance(graph,new Set(['pattern','stretch']),'group','纹理缩放');
const prepared=await runPaintCommands(project,{revision:project.revision,operations:[{op:'shader',graph:grouped}]});
await withTransferBrowser(tmp.path,project.id,async({page,serverRead,until})=>{
  const editor=page.locator('.editor-area[data-editor=shader]').first(),stage=editor.locator('.shader-stage');
  const snapshot=async name=>{
    if(process.env.ARACHNE_NODE_PROOFS)await editor.screenshot({path:path.join(process.env.ARACHNE_NODE_PROOFS,name+'.png')});
  };
  const press=async key=>{await stage.focus();await page.keyboard.press(key);};
  await press('Control+Space');await press('Home');
  const port=(id,direction,name)=>stage.locator(`[data-node="${id}"] [data-direction="${direction}"][data-port="${name}"]`);
  async function center(locator){
    const {x,y,width,height}=await locator.boundingBox();return [x+width/2,y+height/2];
  }
  const start=port('pattern','out','value'),end=port('stretch','in','value');
  const [sx,sy]=await center(start),[ex,ey]=await center(end),x=(sx+ex)/2,y=(sy+ey)/2;
  const box=await stage.boundingBox(),blank=[box.x+75,box.y+90];
  const idle=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const right=async()=>{await page.mouse.down({button:'right'});await page.mouse.up({button:'right'});};
  const writes=[];
  page.on('request',request=>{if(request.url().endsWith('/paint/commands'))writes.push(request.postDataJSON());});
  const arm=async command=>{
    await page.mouse.click(...blank,{button:'right'});
    await page.getByRole('menuitem',{name:command,exact:true}).click();
    await editor.locator('.shader-stage[data-cutting]').waitFor();
  };
  const shortcuts=editor.locator('.shader-hint kbd');
  assert.equal(await shortcuts.count(),3);
  await arm('切断连接');
  assert.match(await editor.locator('.shader-error').textContent(),/切断连接.*左键.*右键取消/);
  await page.mouse.move(x,y-32);await page.mouse.down();
  await page.mouse.move(x,y+36,{steps:6});
  assert.equal(await stage.locator('path.cut').count(),1);
  await snapshot('wire-cut');
  await right();await page.mouse.up();await idle();
  assert.equal(writes.length,0,'right click while cutting must cancel the pending stroke');
  assert.deepEqual((await serverRead()).paint.materialGraph,prepared.paint.materialGraph);
  assert.equal(await stage.locator('path.cut,.cut-stroke').count(),0);
  assert.equal(await shortcuts.count(),3);
  assert.equal(await editor.locator('.shader-error').textContent(),'');
  await snapshot('wire-cut-cancelled');
  // Ctrl+RMB starts the actual cut in Blender. Its initial RMB must not cancel itself.
  await page.mouse.move(x,y-32);await page.keyboard.down('Control');await page.mouse.down({button:'right'});
  await page.mouse.move(x,y+36,{steps:5});
  assert.equal(await stage.locator('path.cut').count(),1);
  await page.keyboard.press('Escape');await page.mouse.up({button:'right'});await page.keyboard.up('Control');
  assert.equal(await stage.locator('path.cut,.cut-stroke').count(),0);
  assert.equal(writes.length,0);
  console.log('PASS M-01 menu cut, right-button cancellation, Ctrl+RMB cut and Esc');

  const group=stage.locator('.shader-group-title');
  const selected=()=>stage.locator('.shader-node.selected').evaluateAll(nodes=>nodes.map(n=>[n.dataset.node,n.hasAttribute('data-active')]));
  await group.click();
  const before=await selected();
  assert.equal(before.length,2);
  for(const cancel of ['Escape','right','invalid']){
    await page.mouse.move(ex,ey);await page.mouse.down();
    await page.mouse.move(...await center(port('pbr','in','color')),{steps:5});
    await stage.locator('[data-link-invalid]').waitFor();
    if(cancel==='Escape')await page.keyboard.press('Escape');
    if(cancel==='right')await right();
    await page.mouse.up();await idle();
    await snapshot('wire-'+cancel);
    assert.equal(writes.length,0);
    assert.deepEqual(await selected(),before,'cancelled rewire must restore selection and active node');
    assert.deepEqual((await serverRead()).paint.materialGraph,prepared.paint.materialGraph);
  }
  await page.route('**/paint/commands',route=>route.fulfill({status:400,json:{error:'不能保存连线'}}),{times:1});
  await page.mouse.move(ex,ey);await page.mouse.down();
  await page.mouse.move(...await center(port('pbr','in','roughness')),{steps:5});
  await stage.locator('[data-link-target]').waitFor();
  await page.mouse.up();
  await editor.locator('.shader-error[data-tone=error]').waitFor();
  assert.equal(writes.length,1);
  assert.deepEqual(await selected(),before,'a rejected save must keep both selected nodes');
  assert.equal((await serverRead()).revision,prepared.revision);
  await end.click();
  assert.deepEqual(await selected(),[['stretch',false]],'a click still selects the socket owner');
  console.log('PASS M-01 cancelled reconnect, invalid drop and rejected save retain selection and active node');

  const pbr=stage.locator('[data-node="pbr"] .shader-node-title');
  for(const [where,destination] of [['toolbar',[box.x+box.width/2,box.y-12]],['title',await center(pbr)]]){
    await page.mouse.move(ex,ey);await page.mouse.down();
    await page.mouse.move(...destination,{steps:6});
    assert.match(await editor.locator('.shader-error').textContent(),/松开取消/);
    await snapshot('wire-drop-'+where);
    await page.mouse.up();await idle();
    assert.equal(writes.length,1,'dropping over '+where+' must not disconnect the original input');
    assert.deepEqual((await serverRead()).paint.materialGraph,prepared.paint.materialGraph);
  }

  await page.mouse.move(...await center(port('output','in','surface')));await page.mouse.down();
  await page.mouse.move(...blank,{steps:6});
  assert.match(await editor.locator('.shader-error').textContent(),/不可断开/);
  await page.mouse.up();await idle();
  assert.equal(writes.length,1,'the output still requires a surface connection');
  await page.mouse.move(ex,ey);await page.mouse.down();
  await page.mouse.move(...blank,{steps:6});
  assert.match(await editor.locator('.shader-error').textContent(),/松开将断开 1 条连线/);
  await snapshot('wire-detach');
  await page.mouse.up();
  const detached=await until(async()=>{const doc=await serverRead();return doc.revision>prepared.revision&&doc;},'断开连线');
  const original=prepared.paint.materialGraph;
  assert.deepEqual(detached.paint.materialGraph.links,original.links.filter(l=>l.to.node!=='stretch'));
  await editor.locator('.shader-add:enabled').waitFor();
  await press('Control+z');
  await until(async()=>JSON.stringify((await serverRead()).paint.materialGraph)===JSON.stringify(original),'撤销断开连线');
  console.log('PASS M-01 drop on toolbar and node title cancels, blank detaches one branch, undo restores it');
});
