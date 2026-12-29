import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const original=await read();
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=modeling]:enabled').click({timeout:45000});
  const area=page.locator('.editor-area[data-editor=viewport]:visible').first();
  const view=area.locator('.editor-viewport[data-state=ready]'),canvas=view.locator('canvas').first();
  const bar=area.locator('.editor-preview-status'),status=bar.locator('.editor-message');
  const ready=area.getByRole('button',{name:'建模选择',exact:true});
  const row=page.locator('[data-scene-object-id]:visible').first();
  await canvas.waitFor({timeout:45000});await row.locator('.editor-layer-name').click();
  const id=Number(await row.getAttribute('data-scene-object-id'));
  const keys=async(...list)=>{for(const key of list)await page.keyboard.press(key);};
  const shot=async name=>{
    if(process.env.ARACHNE_TRANSFORM_PROOF)await bar.screenshot({path:process.env.ARACHNE_TRANSFORM_PROOF+'-'+name+'.png'});
  };
  await canvas.hover();await canvas.focus();
  await keys('g','y','2','c');
  await shot('partial');
  await keys('Space');
  assert.equal(await view.getAttribute('data-modal-transform'),'translate');
  assert.equal((await read()).revision,original.revision);
  const partial=await status.textContent();
  await keys('m');
  await shot('complete');
  assert.match(await status.textContent(),/2cm/);
  assert.match(partial,/移动.*Y.*2c.*继续输入/);
  await keys('Space');
  assert.equal(await view.getAttribute('data-modal-transform'),'');
  const saved=async rev=>until(async()=>{
    const doc=await read();
    return doc.revision===rev&&await ready.isEnabled()&&doc;
  },'模型变换保存');
  const moved=await saved(original.revision+1);
  const step=moved.modeling.steps.at(-1);
  assert.deepEqual(step.targets.map(t=>t.id),[id]);
  const near=(v,n)=>assert.ok(Math.abs(v-n)<1e-7,v+' != '+n);
  near(step.matrix[12],0);near(step.matrix[13],0);near(step.matrix[14],-.02);
  await keys('Control+z');
  assert.deepEqual((await saved(original.revision+2)).modeling,original.modeling);
  console.log('PASS M-01 partial cm entry, modal Space confirmation, saved translation and undo');
});
