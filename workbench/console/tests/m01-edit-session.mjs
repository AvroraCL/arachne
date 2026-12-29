import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=modeling]:enabled').click({timeout:45000});
  const area=page.locator('.editor-area[data-editor=viewport]:visible').first();
  const view=area.locator('.editor-viewport[data-state=ready]'),canvas=view.locator('canvas').first();
  const ready=area.getByRole('button',{name:'建模选择',exact:true});
  const key=k=>page.keyboard.press(k);
  await canvas.waitFor({timeout:45000});await canvas.click();
  await canvas.press('Tab');await until(()=>ready.isEnabled(),'进入编辑模式');
  await key('3');await canvas.click();
  const active=await view.getAttribute('data-active-object');
  assert.ok(active);
  await page.reload({waitUntil:'domcontentloaded'});
  await canvas.waitFor({timeout:45000});
  await until(()=>ready.isEnabled(),'恢复编辑模式');
  assert.equal(await view.getAttribute('data-active-object'),active);
  await canvas.click();
  assert.equal(await view.getAttribute('data-element-count'),'1');
  console.log('PASS M-01 reload keeps active mesh and face mode');
});
