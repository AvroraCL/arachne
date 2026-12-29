import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const initial=await read();
  await a.load(project);
  const tree=page.getByLabel('场景物体列表',{exact:true});
  const row=tree.locator('[data-scene-object-id]:visible').first();
  const collection=tree.locator('[data-scene-collection-id]:visible').first();
  const focus=locator=>locator.evaluate(el=>document.activeElement===el);
  let revision=initial.revision;
  async function toggleAndRestore(target,selector,title){
    const control=target.locator(selector);
    const initialValue=await control.getAttribute('aria-pressed');
    await control.click();
    await until(async()=>await control.getAttribute('aria-pressed')!==initialValue&&(await read()).revision===revision+1,title);
    revision++;
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-focus-'+title+'.png'});
    assert.equal(await focus(control),true,title+' must stay focused on its own column');
    await page.keyboard.press('Space');
    await until(async()=>await control.getAttribute('aria-pressed')===initialValue&&(await read()).revision===revision+1,title+' 重置');
    revision++;
    assert.equal(await focus(control),true);
  }
  await toggleAndRestore(row,'.editor-holdout-visibility','holdout');
  await toggleAndRestore(collection,'.editor-selectable','collection-lock');
  await toggleAndRestore(collection,'.editor-holdout-visibility','collection-holdout');
  // A restriction refresh while the pointer is over another editor must
  // not re-arm the outliner's stale destructive shortcuts.
  await row.locator('.editor-layer-name').click();
  const holdout=row.locator('.editor-holdout-visibility');
  await holdout.focus();
  const canvas=page.locator('.editor-area[data-editor=viewport]:visible .editor-viewport canvas').first();
  await canvas.hover();await page.keyboard.press('Space');
  await until(async()=>await holdout.getAttribute('aria-pressed')==='true'&&(await read()).revision===revision+1,'刷新列表');
  assert.equal(await focus(holdout),true);
  await page.keyboard.press('x');
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const deletion=page.getByRole('menuitem',{name:'删除所选物体',exact:true});
  assert.equal(await deletion.count(),0,'automatic focus restoration must not re-arm stale Delete shortcuts');
  await page.keyboard.press('Delete');
  await holdout.hover();await page.keyboard.press('x');
  await deletion.waitFor();await page.keyboard.press('Escape');
  await holdout.focus();await page.keyboard.press('Space');
  await until(async()=>await holdout.getAttribute('aria-pressed')==='false'&&(await read()).revision===revision+2,'恢复阻隔');
  assert.deepEqual((await read()).paint.sceneCollections,initial.paint.sceneCollections);
  console.log('PASS M-01 restriction shortcuts stay in the same row and column after object and collection updates');
});
