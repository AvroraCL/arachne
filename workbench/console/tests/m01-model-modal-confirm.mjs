import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const initial=await read();
  await a.load(project);
  const area=page.locator('.editor-area[data-editor=viewport]:visible').first();
  const view=area.locator('.editor-viewport[data-state=ready]'),canvas=view.locator('canvas').first();
  const ready=area.getByRole('button',{name:'建模选择',exact:true});
  const row=page.locator('[data-scene-object-id]:visible').first();
  await row.locator('.editor-layer-name').click();
  const box=await canvas.boundingBox(),x=Math.round(box.x+box.width*.5),y=Math.round(box.y+box.height*.5);
  const keys=async(...list)=>{for(const key of list)await page.keyboard.press(key);};
  const saved=delta=>until(async()=>{
    const doc=await read();
    return doc.revision===initial.revision+delta&&await ready.isEnabled()&&doc;
  },'保存变换 '+delta);
  const magnet=area.locator('.model-snapping button').first();
  const snapped=async()=>await magnet.getAttribute('aria-pressed')==='true';
  const status=area.locator('.editor-preview-status .editor-message');
  const start=await snapped();
  await canvas.hover();await canvas.focus();
  for(const tool of ['g','r','s']){
    await keys(tool,'Shift+Tab');
    assert.equal(await snapped(),!start,'Shift+Tab toggles snapping during '+tool);
    assert.equal(/吸附/.test(await status.textContent()),!start);
    await page.keyboard.down('Control');
    await page.mouse.move(x+30,y+35);
    assert.equal(/吸附/.test(await status.textContent()),start);
    await page.keyboard.up('Control');
    assert.equal(await snapped(),!start);
    assert.equal(/吸附/.test(await status.textContent()),!start);
    if(process.env.ARACHNE_UV_PROOF&&tool==='g')await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-modal-snap.png'});
    await keys('Escape');
    assert.equal(await snapped(),!start);
    await keys('Shift+Tab');
    assert.equal(await snapped(),start);
  }
  await keys('g','1','Tab','2','Shift+Tab');
  assert.equal(await snapped(),start);
  assert.match(await status.textContent(),/\[1\], 2/);
  await keys('Escape','n');
  const field=area.getByRole('spinbutton',{name:'侧栏位置 X',exact:true});
  await field.focus();await field.press('Shift+Tab');
  assert.equal(await snapped(),start);
  await canvas.hover();await canvas.focus();await keys('n');
  assert.equal((await read()).revision,initial.revision);
  if(start)await keys('Shift+Tab');
  const move=async(confirm,toggle=false)=>{
    await page.mouse.move(x,y);await canvas.focus();await keys('g','x');
    assert.equal(await view.getAttribute('data-modal-transform'),'translate');
    if(toggle)await keys('Shift+Tab');
    // A slow viewport can receive the last motion and confirmation before
    // drawing the next frame. Dispatch them together to exercise this path.
    await canvas.evaluate((el,{x,y,confirm})=>{
      const point={bubbles:true,cancelable:true,clientX:x+76,clientY:y+25};
      el.dispatchEvent(new PointerEvent('pointermove',point));
      if(confirm==='click')el.dispatchEvent(new PointerEvent('pointerdown',point));
      if(confirm==='Enter')el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    },{x,y,confirm});
    if(!confirm){
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-final-move.png'});
      await keys('Enter');
    }
    assert.equal(await view.getAttribute('data-modal-transform'),'');
  };
  let expected;
  for(const [i,confirm] of [null,'Enter','click'].entries()){
    await move(confirm);
    const doc=await saved(2*i+1);
    const step=doc.modeling.steps.at(-1);
    assert.ok(Math.abs(step.matrix[12])>1e-4);
    expected??=step;
    assert.deepEqual(step,expected);
    await keys('Control+z');
    assert.deepEqual((await saved(2*i+2)).modeling,initial.modeling);
  }
  await move('Enter',true);
  const snappedStep=(await saved(7)).modeling.steps.at(-1);
  const snappedX=Math.round(expected.matrix[12]*10)/10;
  assert.ok(Math.abs(snappedStep.matrix[12]-snappedX)<1e-7);
  assert.ok(Math.abs(expected.matrix[12]-snappedX)>1e-4);
  await keys('Control+z');
  assert.deepEqual((await saved(8)).modeling,initial.modeling);
  console.log('PASS M-01 Shift+Tab changes the saved move',expected.matrix[12],snappedX);
  console.log('PASS M-01 immediate Enter and click commit the same X movement as a rendered preview');
});
