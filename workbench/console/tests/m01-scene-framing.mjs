// Frame Selected should target the active camera/light, independent of the
// last mesh selection. Capture the resulting pose with Align Camera to View.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';

await using tmp=await createTestRun('m01-scene-framing-');
const project=await openM01Fixture(tmp.path);
await withTransferBrowser(tmp.path,project.id,async({page,until,serverRead})=>{
  const stage=page.locator('.editor-viewport-stage').first(),canvas=stage.locator('.editor-viewport canvas').first();
  const snapshot=async name=>{
    if(process.env.ARACHNE_CAMERA_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_CAMERA_PROOFS,name+'.png')});
  };
  const changed=revision=>until(async()=>{const d=await serverRead();return d.revision>revision&&d;},'保存取景');
  const shot=(doc,id)=>doc.paint.renderBookmarks.find(b=>b.id===id);
  const eye=shot(project,'night').camera.eye;
  await page.locator('[data-scene-camera-bookmark="night"] .editor-layer-name').first().click();
  await canvas.press('.');
  await snapshot('camera-framed');
  assert.equal((await serverRead()).revision,project.revision);
  await canvas.press('Control+Alt+Digit0');
  const saved=await changed(project.revision);
  assert.deepEqual(shot(saved,'night'),shot(project,'night'));
  const distance=Math.hypot(...saved.paint.renderCamera.target.map((c,i)=>c-eye[i]));
  assert.ok(distance<.0001,'frame camera missed selected eye by '+distance);
  console.log('PASS M-01 Frame Selected centers the selected camera without modifying its pose');
});
