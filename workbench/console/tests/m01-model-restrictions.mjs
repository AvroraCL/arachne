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
  const button=i=>rows.nth(i).locator('.editor-layer-name');
  const lock=i=>rows.nth(i).locator('.editor-selectable');
  const owners=async()=>JSON.parse(await view.getAttribute('data-object-selection'));
  const elements=async()=>Number(await view.getAttribute('data-element-count'));
  const shot=async name=>{
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-'+name+'.png'});
  };
  const keys=async(...list)=>{
    await canvas.hover();await canvas.focus();
    for(const key of list)await page.keyboard.press(key);
  };
  await button(0).click();await button(1).click({modifiers:['Shift']});
  const pair=await owners();
  assert.equal(pair.length,2);
  await keys('Tab');
  await until(()=>page.getByRole('button',{name:'建模选择',exact:true}).isEnabled(),'进入编辑模式');
  await keys('3','a');
  const both=await elements();
  const menu=page.getByLabel('大纲筛选与限制开关');
  await menu.click();
  await page.getByRole('checkbox',{name:'选区同步',exact:true}).uncheck();
  await menu.click();
  await button(0).click();
  await lock(0).click();
  await until(async()=>await lock(0).getAttribute('aria-pressed')==='false'&&(await owners()).length===1,'锁定第一件物体');
  assert.deepEqual(await owners(),[pair[1]]);
  const remaining=await elements();
  await shot('lock-peer');
  const move=async delta=>{
    await keys('g','x','1','m','m','Enter');
    const doc=await until(async()=>{
      const doc=await read();
      return doc.revision===original.revision+delta&&doc;
    },'移动保存');
    return doc.modeling.steps.at(-1).targets;
  };
  const targets=await move(2);
  console.log('M-01 locked-peer transform targets',targets.map(t=>t.mesh));
  await keys('Control+z');
  await until(async()=>(await read()).revision===original.revision+3,'撤销');
  await keys('a');
  const active=await elements();
  console.log('M-01 faces before lock, after lock, after selecting editable geometry',both,remaining,active);
  assert.ok(active>0&&active<both);
  assert.equal(remaining,active,'locked peer must drop out of the component selection immediately');
  assert.deepEqual(await move(4),targets);
});
