// Blender passes the press on a selected node through to a potential drag.
// A plain click resolves to a single node only after releasing the button.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {defaultPaintStackGraph,makeNode} from '../public/material-graph.mjs';
import {editAppearance} from '../public/shader-workflow.mjs';

await using tmp=await createTestRun('m01-node-selection-');
const project=await openM01Fixture(tmp.path);
const {runPaintCommands}=await import('../paint.mjs');
const graph=defaultPaintStackGraph(project.paint);
graph.nodes.push(makeNode('checker',50,490,'pattern'),makeNode('mapRange',355,490,'stretch'));
graph.links.push({from:{node:'pattern',port:'value'},to:{node:'stretch',port:'value'}});
const grouped=editAppearance(graph,new Set(['pattern','stretch']),'group','纹理缩放');
const prepared=await runPaintCommands(project,{revision:project.revision,operations:[{op:'shader',graph:grouped}]});
await withTransferBrowser(tmp.path,project.id,async({page,until,serverRead})=>{
  const editor=page.locator('.editor-area[data-editor=shader]').first(),stage=editor.locator('.shader-stage');
  const snapshot=async name=>{
    if(process.env.ARACHNE_NODE_PROOFS)await editor.screenshot({path:path.join(process.env.ARACHNE_NODE_PROOFS,name+'.png')});
  };
  const title=id=>stage.locator(`[data-node="${id}"] .shader-node-title`);
  const chosen=()=>stage.locator('.shader-node.selected').evaluateAll(nodes=>nodes.map(n=>n.dataset.node).sort());
  const active=()=>stage.locator('.shader-node[data-active]').getAttribute('data-node');
  const press=async key=>{await stage.focus();await page.keyboard.press(key);};
  await press('Control+Space');await press('Home');
  const group=stage.locator('.shader-group-title'),both=['pattern','stretch'];
  await group.click();assert.deepEqual(await chosen(),both);
  await title('pattern').click();
  await snapshot('click');
  await press('Delete');
  await title('pattern').waitFor({state:'detached'});
  const deleted=await serverRead();
  assert.ok(deleted.paint.materialGraph.nodes.some(n=>n.id==='stretch'),'plain click then Delete must keep the other selected node');
  await press('Control+z');await title('pattern').waitFor();
  assert.deepEqual((await serverRead()).paint.materialGraph,prepared.paint.materialGraph);
  await snapshot('delete-undo');
  assert.deepEqual(await chosen(),['pattern'],'undo Delete must select the restored node');
  await title('paint').click();
  await group.click({modifiers:['Shift']});
  assert.deepEqual(await chosen(),['paint',...both]);
  await group.click({modifiers:['Shift']});
  assert.deepEqual(await chosen(),['paint']);
  await group.click();
  const before=await serverRead();
  const {x,y,width,height}=await title('pattern').boundingBox(),cx=x+width/2,cy=y+height/2;
  await page.mouse.move(cx,cy);await page.mouse.down();
  await page.mouse.move(cx+2,cy+1);await page.mouse.up();
  assert.deepEqual(await chosen(),['pattern']);
  assert.equal((await serverRead()).revision,before.revision);
  await group.click();await page.mouse.move(cx,cy);await page.mouse.down();
  await page.mouse.move(cx+72,cy-36,{steps:5});
  assert.match(await editor.locator('.shader-summary').textContent(),/移动 2 个节点.*Esc/);
  await snapshot('drag');
  assert.deepEqual(await chosen(),both);
  await page.mouse.up();
  const moved=await until(async()=>{const doc=await serverRead();return doc.revision>before.revision&&doc;},'多选移动');
  assert.equal(moved.revision,before.revision+1);
  for(const id of both){
    const a=grouped.nodes.find(n=>n.id===id),b=moved.paint.materialGraph.nodes.find(n=>n.id===id);
    assert.deepEqual([b.x-a.x,b.y-a.y],[72,-36]);
  }
  await press('Control+z');
  await until(async()=>JSON.stringify((await serverRead()).paint.materialGraph)===JSON.stringify(before.paint.materialGraph),'撤销整组选中移动');
  assert.deepEqual(await chosen(),both);
  await editor.locator('.shader-add:enabled').waitFor();
  const originalActive=await active();
  await page.route('**/paint/commands',route=>route.fulfill({
    status:400,json:{error:'节点副本未保存'}
  }),{times:1});
  await press('Shift+d');
  await editor.locator('.shader-error[data-tone=error]').waitFor();
  await snapshot('duplicate-rejected');
  assert.deepEqual(await chosen(),both,'a failed duplicate must retain the source selection');
  assert.equal(await active(),originalActive);
  assert.equal((await serverRead()).revision,moved.revision+1);
  await press('Shift+d');
  await group.nth(1).waitFor();
  await snapshot('duplicate-success');
  const copies=await chosen(),copyActive=await active(),duplicated=await serverRead();
  assert.equal(copies.length,2);
  assert.ok(copies.every(id=>!both.includes(id)));
  await press('Control+z');await group.nth(1).waitFor({state:'detached'});
  await snapshot('duplicate-undo');
  assert.deepEqual(await chosen(),both,'undo must restore the source selection');
  assert.equal(await active(),originalActive);
  assert.deepEqual((await serverRead()).paint.materialGraph,before.paint.materialGraph);
  await press('Control+Shift+z');await group.nth(1).waitFor();
  await snapshot('duplicate-redo');
  assert.deepEqual(await chosen(),copies,'redo must reselect both copies');
  assert.equal(await active(),copyActive);
  assert.deepEqual((await serverRead()).paint.materialGraph,duplicated.paint.materialGraph);
  // Deleting the duplicates reverses the same ID transition as undoing Shift D.
  // History must distinguish the two, including different active nodes.
  await title(copyActive).click();
  await title(copies.find(id=>id!==copyActive)).click({modifiers:['Shift']});
  const deleteActive=await active();
  assert.notEqual(deleteActive,copyActive);
  await press('Delete');await group.nth(1).waitFor({state:'detached'});
  assert.deepEqual(await chosen(),[]);
  await press('Control+z');await group.nth(1).waitFor();
  assert.deepEqual(await chosen(),copies);assert.equal(await active(),deleteActive);
  await press('Control+z');await group.nth(1).waitFor({state:'detached'});
  assert.deepEqual(await chosen(),both);assert.equal(await active(),originalActive);
  await press('Control+Shift+z');await group.nth(1).waitFor();
  assert.deepEqual(await chosen(),copies);assert.equal(await active(),copyActive);
  await press('Control+Shift+z');await group.nth(1).waitFor({state:'detached'});
  assert.deepEqual(await chosen(),[]);
  console.log('PASS M-01 failed duplicate, undo and redo restore the correct nodes');
});
console.log('PASS M-01 plain click, selective delete, Shift group toggles, click jitter, multi-drag and undo');
