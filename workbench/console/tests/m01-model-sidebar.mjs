import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const original=await read();
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=modeling]:enabled').click({timeout:45000});
  const area=page.locator('.editor-area[data-editor=viewport]:visible').first();
  const view=area.locator('.editor-viewport[data-state=ready]'),canvas=view.locator('canvas').first();
  const ready=area.getByRole('button',{name:'建模选择',exact:true});
  const panel=area.locator('.last-transform');
  const saved=step=>until(async()=>{
    const doc=await read();
    return doc.revision===original.revision+step&&await ready.isEnabled()&&doc;
  },'变换写入 '+step);
  const shot=async name=>{
    if(process.env.ARACHNE_MESH_PROOF)await area.screenshot({path:process.env.ARACHNE_MESH_PROOF+'-f9-'+name+'.png'});
  };
  await canvas.waitFor({timeout:45000});
  await page.locator('[data-scene-object-id]:visible').first().locator('.editor-layer-name').click();
  await canvas.hover();await canvas.focus();

  page.setDefaultTimeout(6000);
  await area.getByRole('button',{name:'变换坐标系',exact:true}).click();
  await page.getByRole('option',{name:'局部',exact:true}).click();
  await canvas.hover();await canvas.press('n');
  const x=area.getByRole('spinbutton',{name:'侧栏位置 X',exact:true});
  await x.waitFor();await x.fill('0.12');await x.press('Enter');
  const moved=await saved(1);
  assert.ok(Math.abs(moved.modeling.steps.at(-1).matrix[12]-.12)<1e-7);
  await canvas.hover();await canvas.press('F9');
  const history=page.getByRole('dialog',{name:'建模操作栈'});
  await history.waitFor();
  await shot('sidebar');
  assert.equal(await panel.count(),0,'direct property edits do not re-run the active tool');
  await page.keyboard.press('Escape');await history.waitFor({state:'hidden'});
  await canvas.hover();await canvas.press('Control+z');
  assert.deepEqual((await saved(2)).modeling,original.modeling);
  console.log('PASS M-01 sidebar edit in local mode, F9 and undo');
});
