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
  const keys=async(...list)=>{for(const key of list)await page.keyboard.press(key);};
  const saved=step=>until(async()=>{
    const doc=await read();
    return doc.revision===original.revision+step&&await ready.isEnabled()&&doc;
  },'变换写入 '+step);
  const shot=async name=>{
    if(process.env.ARACHNE_MESH_PROOF)await panel.screenshot({path:process.env.ARACHNE_MESH_PROOF+'-f9-'+name+'.png'});
  };
  const values=()=>panel.locator('input[type=number]').evaluateAll(nodes=>nodes.map(n=>n.valueAsNumber));
  const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,a+' != '+b);
  await canvas.waitFor({timeout:45000});
  await page.locator('[data-scene-object-id]:visible').first().locator('.editor-layer-name').click();
  await canvas.hover();await canvas.focus();
  await keys('r','z','9','0','Enter');
  const turned=await saved(1);
  await keys('g','x','x','2','0','c','m','Enter');
  const moved=await saved(2);
  const delta=moved.modeling.steps.at(-1).matrix;
  near(delta[12],0);near(delta[13],0);near(delta[14],-.2);
  await keys('F9');await panel.waitFor({timeout:4000});await shot('local');
  assert.match(await panel.textContent(),/局部/);
  assert.deepEqual(await values(),[.2,0,0]);
  await panel.locator('input').first().fill('0.03');
  await panel.getByRole('button',{name:'应用'}).click();
  const adjusted=await saved(3);
  const next=adjusted.modeling.steps.at(-1).matrix;
  near(next[12],0);near(next[13],0);near(next[14],-.03);
  await canvas.hover();await canvas.press('Control+z');
  assert.deepEqual((await saved(4)).modeling,moved.modeling);
  await keys('Control+z');
  assert.deepEqual((await saved(5)).modeling,turned.modeling);
  await keys('Control+z');
  assert.deepEqual((await saved(6)).modeling,original.modeling);
  console.log('PASS M-01 F9 retains the local X frame picked by a repeated key');
});
