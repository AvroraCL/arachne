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
  const tools=()=>page.locator('.editor-area[data-editor=viewport]:visible [data-mesh-tool]').evaluateAll(buttons=>
    Object.fromEntries(buttons.filter(b=>['extrude','inset','bevel','weld'].includes(b.dataset.meshTool))
      .map(b=>[b.dataset.meshTool,b.dataset.ready==='true'])));
  const keys=async(...list)=>{for(const key of list)await page.keyboard.press(key);};
  await canvas.hover();await canvas.focus();
  await keys('a','Tab');
  await until(()=>ready.isEnabled(),'进入编辑模式');
  await keys('3','a');
  const faces=await elements();
  const owners=await view.getAttribute('data-object-selection');
  console.log('M-01 all mesh faces',faces);
  assert.ok(faces>64000);
  const faceTools=await tools();
  assert.deepEqual(faceTools,{extrude:true,inset:true,bevel:false,weld:true});
  await keys('g','x','0','.','2');
  const status=page.locator('.editor-area[data-editor=viewport]:visible .editor-preview-status').first();
  await until(async()=>/全局 X.*0\.2/.test(await status.textContent()),'预览全选网格移动');
  await keys('Escape');
  assert.equal(await elements(),faces);
  assert.deepEqual(await tools(),faceTools);
  await keys('Tab','Tab');
  await until(()=>ready.isEnabled(),'重新进入编辑模式');
  if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-dense.png'});
  assert.equal(await view.getAttribute('data-object-selection'),owners);
  assert.equal(await elements(),faces);
  assert.deepEqual(await tools(),faceTools);
  await keys('Alt+a');
  assert.deepEqual(await tools(),{extrude:false,inset:false,bevel:false,weld:false});
  await keys('1','a');
  assert.deepEqual(await tools(),{extrude:false,inset:false,bevel:false,weld:true});
  await keys('2','a');
  assert.deepEqual(await tools(),{extrude:true,inset:false,bevel:true,weld:true});
  assert.equal((await read()).revision,original.revision);
  console.log('PASS M-01 dense multi-object face selection survives mode changes');
});
