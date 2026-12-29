import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const original=await read(),requests=[];
  page.on('request',request=>{
    if(request.url().endsWith('/paint/mesh-edit'))requests.push(request.postDataJSON());
  });
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=modeling]:enabled').click({timeout:45000});
  const area=page.locator('.editor-area[data-editor=viewport]:visible').first();
  const view=area.locator('.editor-viewport[data-state=ready]'),canvas=view.locator('canvas').first();
  const hud=area.locator('.area-header .mesh-gesture');
  const feedback=area.locator('.editor-preview-status .mesh-feedback');
  const hints=page.locator('.workbench-status [data-stat=hints]');
  const ready=area.getByRole('button',{name:'建模选择',exact:true});
  const key=k=>page.keyboard.press(k);
  const shot=async name=>{
    if(process.env.ARACHNE_MESH_PROOF)await area.screenshot({path:process.env.ARACHNE_MESH_PROOF+'-'+name+'.png'});
  };
  await canvas.waitFor({timeout:45000});await canvas.click();
  await canvas.press('Tab');await until(()=>ready.isEnabled(),'进入编辑模式');
  await key('3');await canvas.click();
  await key('e');
  for(const axis of ['x','y','z']){
    await key(axis);await until(()=>requests.some(r=>r.operation.axis===axis.toUpperCase()),'挤出轴 '+axis);
  }
  await key('z');assert.match(await hud.textContent(),/法线/);await key('Escape');
  await key('i');await key('i');await key('d');await page.keyboard.type('-0.1');
  await until(()=>requests.some(r=>r.operation.individual&&r.operation.depth===-.1),'逐面深度');
  await key('o');
  await until(()=>requests.some(r=>r.operation.outset&&!r.operation.individual),'向外');
  await key('Escape');
  const button=area.locator('[data-mesh-tool=extrude]');
  await button.hover();await page.mouse.down();
  const item=page.getByText('逐面挤出',{exact:true}).first();
  await item.waitFor({timeout:3000});await page.mouse.up();await item.click();
  await until(()=>requests.some(r=>r.operation.method==='individual'),'长按工具');
  await key('Escape');await canvas.hover();await canvas.press('e');await key('z');
  await page.keyboard.type('0.2');await key('Enter');
  const saved=n=>until(async()=> (await read()).revision===original.revision+n&&await ready.isEnabled(),'写入 '+n);
  await hud.waitFor({state:'hidden',timeout:6000}).catch(async()=>{throw Error(await feedback.textContent()+' '+JSON.stringify(requests.at(-1)?.operation).slice(0,300))});
  await saved(1);
  await area.locator('.mesh-redo').waitFor({timeout:6000});
  await canvas.hover();
  if(await view.getAttribute('data-element-count')==='0')await canvas.click();
  await canvas.press('Shift+r');
  await saved(2);
  const ops=requests.filter(r=>!r.preview);
  assert.equal(ops.length,2);
  assert.ok(ops.every(r=>r.operation.axis==='Z'&&r.operation.mm===.2));
  console.log('PASS M-01 extrusion axes, inset variants, tool hold and Shift+R');
});
