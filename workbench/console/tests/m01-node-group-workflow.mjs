// A presentation edit in one material must not silently delete another
// material's linked nodes or replace custom labels unrelated to the edit.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {defaultPaintStackGraph,makeNode} from '../public/material-graph.mjs';
import {editAppearance} from '../public/shader-workflow.mjs';

await using tmp=await createTestRun('m01-node-group-workflow-');
const project=await openM01Fixture(tmp.path);
const {runPaintCommands}=await import('../paint.mjs');
const graph=defaultPaintStackGraph(project.paint);
graph.nodes.push(makeNode('checker',50,490,'pattern'),makeNode('mapRange',355,490,'stretch'));
graph.links.push({from:{node:'pattern',port:'value'},to:{node:'stretch',port:'value'}});
const grouped=editAppearance(graph,new Set(['pattern','stretch']),'group','纹理缩放');
grouped.nodes.at(-2).ui.label='棋盘尺寸';
grouped.nodes.at(-1).ui.label='对比范围';
const prepared=await runPaintCommands(project,{revision:project.revision,operations:[
  {op:'shader',graph:grouped},
  {op:'textureSet',name:'Signal',edit:{op:'shader',linkFrom:project.source.material,group:grouped.nodes.at(-1).ui.group}}
]});
await withTransferBrowser(tmp.path,project.id,async({page,until,serverRead})=>{
  const editor=page.locator('.editor-area[data-editor=shader]').first(),stage=editor.locator('.shader-stage');
  const snapshot=async name=>{
    if(process.env.ARACHNE_NODE_PROOFS)await editor.screenshot({path:path.join(process.env.ARACHNE_NODE_PROOFS,name+'.png')});
  };
  const press=async key=>{await stage.focus();await page.keyboard.press(key);};
  const group=stage.locator('.shader-group-title');
  const slots=doc=>[doc.paint.materialGraph,doc.paint.textureSets.Signal.materialGraph];
  const labels=graph=>graph.nodes.filter(n=>['pattern','stretch'].includes(n.id)).map(n=>n.ui.label);
  const changed=async revision=>until(async()=>{const d=await serverRead();return d.revision>revision&&d;},'节点操作');
  await press('Control+Space');await press('Home');
  await group.click();await press('F2');
  const dialog=page.locator('.shader-style-dialog');
  await dialog.getByLabel('分组名称').fill('耐磨涂层');
  await snapshot('shared-group-rename');
  await dialog.getByRole('button',{name:'应用'}).click();
  const renamed=await changed(prepared.revision);
  await group.filter({hasText:'耐磨涂层'}).waitFor();
  await snapshot('shared-group-renamed');
  assert.deepEqual(slots(renamed).map(labels),slots(prepared).map(labels));
  await press('Control+z');
  const undone=await changed(renamed.revision);
  assert.deepEqual(slots(undone),slots(prepared));
  console.log('PASS M-01 shared group rename preserves individual node labels');
  await group.filter({hasText:'纹理缩放'}).waitFor();
  await stage.locator('[data-node="pattern"] .shader-node-title').click();
  assert.equal(await stage.locator('.shader-node.selected').count(),1);
  await press('Control+j');
  await until(async()=> (await serverRead()).revision>undone.revision||/独立节点组/.test(await editor.locator('.shader-error').textContent()),'框架');
  await snapshot('shared-group-frame');
  const framed=await serverRead();
  assert.deepEqual(slots(framed)[1],slots(undone)[1]);
  assert.equal(framed.revision,undone.revision);
  await group.click();
  await press('Control+g');
  assert.match(await editor.locator('.shader-error').textContent(),/独立节点组/);
  assert.equal((await serverRead()).revision,undone.revision);
  console.log('PASS M-01 regroup and frame shortcuts cannot detach a shared group or lose linked nodes');

  const slot=async name=>{
    await editor.getByRole('button',{name:'节点编辑材质',exact:true}).click();
    await page.getByRole('option',{name:new RegExp('^'+name)}).click();
    await until(async()=>await editor.locator('.shader-material-name').inputValue()===name,'材质 '+name);
    await press('Home');
  };
  await page.evaluate(()=>{
    let contents;
    window.arachneDesktop={
      writeNodeClipboard:async text=>{contents=text;return true;},
      readNodeClipboard:()=>new Promise(resolve=>{window.finishRead=()=>resolve(contents);})
    };
  });
  await press('Control+c');await press('Control+v');
  await page.waitForFunction(()=>!!window.finishRead);
  await slot('Signal');
  assert.equal(await stage.locator('.shader-node.selected').count(),0);
  await stage.locator('[data-node="stretch"] .shader-node-title').click();
  await slot(project.source.material);
  await stage.locator('[data-node="paint"] .shader-node-title').click();
  await page.evaluate(()=>window.finishRead());
  await until(async()=> (await serverRead()).revision>undone.revision||/粘贴/.test(await editor.locator('.shader-error').textContent()),'延迟粘贴');
  await snapshot('shared-group-stale-paste');
  assert.equal((await serverRead()).revision,undone.revision,'a late clipboard response must not paste into a revisited slot');
  assert.equal(await stage.locator('.shader-node.selected').getAttribute('data-node'),'paint');
  await page.evaluate(()=>{window.finishRead=null;});
  await press('Control+v');
  await page.waitForFunction(()=>!!window.finishRead);
  await stage.locator('[data-node="pattern"] .shader-node-title').click();
  await page.evaluate(()=>window.finishRead());
  await until(async()=> (await serverRead()).revision>undone.revision||/取消粘贴/.test(await editor.locator('.shader-error').textContent()),'重新选择');
  assert.equal((await serverRead()).revision,undone.revision);
  assert.equal(await stage.locator('.shader-node.selected').getAttribute('data-node'),'pattern');
  console.log('PASS M-01 deferred clipboard read does not overwrite a later slot selection');
  // Blender keeps the selection and active node on each material's node tree.
  const chosen=()=>stage.locator('.shader-node.selected').evaluateAll(nodes=>nodes.map(n=>n.dataset.node));
  const active=()=>stage.locator('.shader-node[data-active]').getAttribute('data-node');
  await group.click();
  const primaryActive=await active();
  await slot('Signal');
  await snapshot('shared-group-signal');
  assert.deepEqual(await chosen(),['stretch']);
  assert.equal(await editor.locator('.shader-error').textContent(),'');
  await slot(project.source.material);
  await snapshot('shared-group-primary');
  assert.deepEqual(await chosen(),['pattern','stretch']);
  assert.equal(await active(),primaryActive);
  assert.equal((await serverRead()).revision,undone.revision);
  await press('Shift+d');await group.nth(1).waitFor();
  await slot('Signal');
  assert.deepEqual(await chosen(),['stretch']);
  await slot(project.source.material);
  await press('Control+z');await group.nth(1).waitFor({state:'detached'});
  assert.deepEqual(await chosen(),['pattern','stretch']);
  assert.equal(await active(),primaryActive);
  assert.deepEqual(slots(await serverRead()),slots(undone));
  console.log('PASS M-01 linked materials retain independent node selections and active nodes');
});
