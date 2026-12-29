// A locked lens edit can leave a saved camera and an independent bookmark
// at the same pose. The filled helper and its hit target must agree with the HUD.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';

await using tmp=await createTestRun('m01-camera-picking-');
const project=await openM01Fixture(tmp.path);
const {runPaintCommands}=await import('../paint.mjs');
const edited=await runPaintCommands(project,{revision:project.revision,operations:[
  {op:'renderCamera',camera:{...project.paint.renderCamera,fov:27}}
]});
await withTransferBrowser(tmp.path,project.id,async({page,serverRead})=>{
  const stage=page.locator('.editor-viewport-stage').first(),canvas=stage.locator('.editor-viewport canvas').first();
  const main=page.locator('[data-scene-camera="main"][data-active-camera]').first();
  await main.locator('.editor-layer-name').click();
  await canvas.press('.');
  // Deselect the camera so its transform gizmo does not intercept the pick.
  await page.locator('[data-scene-light-id="bounce"] .editor-layer-name').first().click();
  await canvas.click({button:'right'});
  await page.getByRole('menuitem',{name:'设为活动摄像机并查看'}).waitFor({timeout:5000});
  if(process.env.ARACHNE_CAMERA_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_CAMERA_PROOFS,'camera-pick.png')});
  const row=page.locator('.editor-scene-camera-row[data-active-object]');
  assert.equal(await row.getAttribute('data-scene-camera'),'main','matching only eye and target can pick the wrong camera');
  assert.equal((await serverRead()).revision,edited.revision);
  console.log('PASS M-01 coincident bookmark and render camera hit the active camera');
});
