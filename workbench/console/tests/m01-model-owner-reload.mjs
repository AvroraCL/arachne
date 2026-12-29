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
  const hud=area.locator('.area-header .mesh-gesture');
  const count=async()=>Number(await view.getAttribute('data-element-count'));
  const active=async()=>Number(await view.getAttribute('data-active-object'));
  const owners=async()=>JSON.parse(await view.getAttribute('data-object-selection'));
  const tree=page.getByLabel('场景物体列表',{exact:true});
  const row=id=>tree.locator('[data-scene-object-id="'+id+'"]');
  const hidden=id=>row(id).evaluate(el=>el.hasAttribute('data-object-hidden'));
  const key=async k=>{await canvas.hover();await canvas.press(k);};
  const saved=async step=>until(async()=>{
    const doc=await read();
    return doc.revision===original.revision+step&&await ready.isEnabled()&&doc;
  },'网格历史 '+step);
  await canvas.waitFor({timeout:45000});await canvas.click();
  const edited=await active();
  await row(1).locator('.editor-layer-name').click({modifiers:['Shift']});
  await row(0).locator('.editor-eye-visibility').click();
  assert.equal(await hidden(0),true);
  await key('Tab');await until(()=>ready.isEnabled(),'进入多物体编辑');
  await key('3');await canvas.click();
  assert.equal(await count(),1);assert.equal(await active(),edited);
  const pair=await owners();assert.deepEqual(new Set(pair),new Set([edited,1]));
  await key('e');await hud.waitFor({timeout:4000});
  await page.keyboard.type('0.5');await page.keyboard.press('Enter');await hud.waitFor({state:'hidden'});
  const changed=await saved(1);
  await until(async()=>await count()>0,'挤出后选面');
  const check=async step=>{
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-owner-'+step+'.png'});
    console.log(step,await owners(),await active(),await hidden(0),await count());
    assert.deepEqual(new Set(await owners()),new Set(pair),'editing a single owner must not drop other edit-mode objects');
    assert.equal(await active(),edited);
    assert.equal(await hidden(0),true,'a bystander must stay hidden across the topology rebuild');
    assert.equal(await count(),1);
  };
  await check('extrude');
  await key('Control+z');assert.deepEqual((await saved(2)).source.files,original.source.files);await check('undo');
  await key('Control+Shift+z');assert.deepEqual((await saved(3)).source.files,changed.source.files);await check('redo');
  console.log('PASS M-01 multi-object edit membership and visibility survive topology edits and undo/redo');
});
