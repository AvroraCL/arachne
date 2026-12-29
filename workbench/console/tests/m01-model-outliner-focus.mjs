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
  assert.deepEqual((await read()).paint.sceneCollections,initial.paint.sceneCollections);
  console.log('PASS M-01 restriction shortcuts stay in the same row and column after object and collection updates');
});
