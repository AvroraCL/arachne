// Camera data follows the selected scene camera. The active bookmark and
// the delivery camera should move together, while inactive shots stay local.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {activeRenderBookmark} from '../public/paint-delivery-options.mjs';

await using tmp=await createTestRun('m01-camera-properties-');
const project=await openM01Fixture(tmp.path);
await withTransferBrowser(tmp.path,project.id,async({page,until,serverRead})=>{
  const stage=page.locator('.editor-viewport-stage').first(),picker=stage.locator('.camera-hud-picker');
  const snapshot=async name=>{
    if(process.env.ARACHNE_CAMERA_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_CAMERA_PROOFS,name+'.png')});
  };
  const changed=revision=>until(async()=>{const d=await serverRead();return d.revision>revision&&d;},'相机设置');
  const select=id=>page.locator('[data-scene-camera-bookmark="'+id+'"] .editor-layer-name').first().click({timeout:6500});
  const shot=(doc,id)=>doc.paint.renderBookmarks.find(b=>b.id===id);
  assert.equal(activeRenderBookmark(project.paint)?.id,'hero');
  await stage.locator('button[title^="进入相机视图"]').click();
  await select('hero');
  await page.keyboard.press('F3');await page.locator('#command-search').fill('渲染设置');
  await page.keyboard.press('Enter');
  const props=page.locator('.editor-area[data-editor=renderSettings]').first();
  await props.getByRole('tab',{name:'摄像机属性'}).click({timeout:6500});
  await snapshot('camera-inspector');
  await props.getByRole('button',{name:'85mm',exact:true}).click({timeout:6500});
  const edited=await changed(project.revision);
  await props.locator('[data-focal="85"][aria-pressed="true"]:enabled').waitFor();
  await snapshot('camera-focal');
  const hero=shot(edited,'hero');
  assert.notEqual(hero.camera.fov,project.paint.renderCamera.fov);
  assert.deepEqual(edited.paint.renderCamera,hero.camera,'editing the active camera lens must also update the render camera');
  assert.equal(activeRenderBookmark(edited.paint)?.id,'hero');
  assert.equal(await picker.inputValue(),'hero');
  const travel=async(doc,key)=>{
    await stage.locator('.editor-viewport canvas').first().press(key);
    return changed(doc.revision);
  };
  const undone=await travel(edited,'Control+z');
  assert.deepEqual(undone.paint.renderCamera,project.paint.renderCamera);
  assert.deepEqual(undone.paint.renderBookmarks,project.paint.renderBookmarks);
  await props.locator('[data-focal="85"][aria-pressed="false"]:enabled').waitFor();
  const redone=await travel(undone,'Control+Shift+z');
  assert.deepEqual(redone.paint.renderCamera,hero.camera);
  assert.deepEqual(shot(redone,'hero'),hero);
  await select('night');
  await props.getByRole('button',{name:'35mm',exact:true}).click();
  const other=await changed(redone.revision);
  assert.notEqual(shot(other,'night').camera.fov,shot(redone,'night').camera.fov);
  assert.deepEqual(other.paint.renderCamera,hero.camera);
  assert.equal(activeRenderBookmark(other.paint)?.id,'hero');
  console.log('PASS M-01 selected active lens matches viewport and delivery camera');
});
