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
  for(const [name,label] of [['法线','法线'],['视图','视图'],['三维游标','三维游标'],['从选中项创建坐标系','自定义']]){
    await area.getByRole('button',{name:'变换坐标系',exact:true}).click();
    await page.getByRole('option',{name,exact:true}).click();
    await canvas.hover();await canvas.press('g');await key('z');await key('1');
    await until(async()=> (await area.locator('.editor-preview-status').innerText()).includes(label),'变换 '+label);
    await key('Escape');
  }
  console.log('PASS M-01 normal, view, cursor and custom keyboard transform frames');
});
