// Locks belong to the viewport. Both views following the saved render camera
// should observe the same pose, lighting and undo without inheriting a lock.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {activeRenderBookmark} from '../public/paint-delivery-options.mjs';

await using tmp=await createTestRun('m01-camera-views-');
const project=await openM01Fixture(tmp.path);
await withTransferBrowser(tmp.path,project.id,async({page,until,serverRead})=>{
  const views=page.locator('.editor-area[data-editor=viewport]:visible');
  const menu=views.first().locator('details.area-menu');
  await menu.locator('summary').click();
  await menu.getByRole('button',{name:'左右分割',exact:true}).click({noWaitAfter:true});
  const [left,right]=[views.first(),views.nth(1)];
  for(const view of [left,right]){
    await view.locator('.editor-viewport[data-state=ready]').waitFor({timeout:60000});
    await view.locator('button[title^="进入相机视图"]').click();
  }
  const lock=view=>view.locator('.camera-hud-lock');
  const picker=view=>view.locator('.camera-hud-picker');
  await lock(left).click();
  const check=async id=>{
    await until(async()=>await picker(left).inputValue()===id&&await picker(right).inputValue()===id,'双视口机位同步');
    assert.equal(await lock(left).getAttribute('aria-pressed'),'true');
    assert.equal(await lock(right).getAttribute('aria-pressed'),'false');
    const doc=await serverRead(),shot=doc.paint.renderBookmarks.find(entry=>entry.id===id);
    assert.equal(activeRenderBookmark(doc.paint)?.id,id);
    assert.deepEqual(doc.paint.renderCamera,shot.camera);
    assert.deepEqual(doc.paint.renderLighting,shot.lighting);
    return doc;
  };
  await check('hero');
  await right.getByRole('button',{name:'下一个摄像机'}).click();
  const changed=await check('night');
  if(process.env.ARACHNE_CAMERA_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_CAMERA_PROOFS,'camera-views.png')});
  await right.locator('.editor-viewport canvas').first().press('Control+z');
  const undone=await check('hero');
  assert.equal(undone.revision,changed.revision+1);
  console.log('PASS M-01 independent viewport locks, camera and lighting switches, undo');
});
