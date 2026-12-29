import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const original=await read();
  await a.load(project);
  const view=page.locator('.editor-area[data-editor=viewport]:visible .editor-viewport[data-state=ready]').first();
  const canvas=view.locator('canvas').first();
  const ready=page.getByRole('button',{name:'建模选择',exact:true});
  const elements=async()=>Number(await view.getAttribute('data-element-count'));
  const keys=async(...list)=>{for(const key of list)await page.keyboard.press(key);};
  await canvas.hover();await canvas.focus();
  await keys('a','Tab');
  await until(()=>ready.isEnabled(),'进入编辑模式');
  await keys('3','a');
  const faces=await elements();
  const owners=await view.getAttribute('data-object-selection');
  console.log('M-01 all mesh faces',faces);
  assert.ok(faces>64000);
  await keys('Tab','Tab');
  await until(()=>ready.isEnabled(),'重新进入编辑模式');
  if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-dense.png'});
  assert.equal(await view.getAttribute('data-object-selection'),owners);
  assert.equal(await elements(),faces);
  assert.equal((await read()).revision,original.revision);
  console.log('PASS M-01 dense multi-object face selection survives mode changes');
});
