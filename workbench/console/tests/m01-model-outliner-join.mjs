import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const original=await read();
  await a.load(project);
  const view=page.locator('.editor-area[data-editor=viewport]:visible .editor-viewport[data-state=ready]').first();
  const canvas=view.locator('canvas').first();
  const tree=page.getByLabel('场景物体列表',{exact:true});
  const rows=tree.locator('[data-scene-object-id]:visible');
  const name=i=>rows.nth(i).locator('.editor-layer-name');
  const rowId=async i=>Number(await rows.nth(i).getAttribute('data-scene-object-id'));
  const active=async()=>Number(await view.getAttribute('data-active-object'));
  const first=await rowId(0),second=await rowId(1),total=await rows.count();
  const menu=page.getByLabel('大纲筛选与限制开关');
  await name(0).click();
  await menu.click();
  await page.getByRole('checkbox',{name:'选区同步',exact:true}).uncheck();
  await menu.click();
  await name(1).click({modifiers:['Shift']});
  assert.equal(Number(await tree.locator('[data-scene-object-id][data-active-object]').getAttribute('data-scene-object-id')),second);
  assert.equal(await active(),first);
  await name(0).click({button:'right'});
  const join=page.getByRole('menuitem',{name:'合并到活动物体',exact:true});
  await join.waitFor();
  if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-join.png'});
  const [request]=await Promise.all([
    page.waitForRequest(r=>r.url().endsWith('/paint/mesh-edit')&&r.postDataJSON()?.operation?.type==='joinObjects'),
    join.click()
  ]);
  const operation=request.postDataJSON().operation;
  assert.deepEqual(new Set(operation.nodes),new Set([first,second]));
  assert.equal(operation.node,second,'join must keep the active outliner object');
  await until(async()=> (await read()).revision===original.revision+1&&await rows.count()===total-1,'合并物体');
  assert.equal(await active(),second);
  await canvas.hover();await canvas.press('Control+z');
  await until(async()=> (await read()).revision===original.revision+2&&await rows.count()===total,'撤销合并');
  assert.deepEqual((await read()).source.files,original.source.files);
  console.log('PASS M-01 outliner join preserves its own active object, undo restores both objects');
});
