import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';

await using tmp=await createTestRun('m01-light-sidebar-');
const project=await openM01Fixture(tmp.path);
await withTransferBrowser(tmp.path,project.id,async({page,until,serverRead})=>{
  const stage=page.locator('.editor-viewport-stage').first();
  const snapshot=async name=>{
    if(process.env.ARACHNE_CAMERA_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_CAMERA_PROOFS,name+'.png')});
  };
  const light=id=>page.locator('[data-scene-light-id="'+id+'"] .editor-layer-name').first();
  await light('main').click();
  await stage.locator('.model-sidebar-handle').click({timeout:6000});
  const axis=stage.getByRole('spinbutton',{name:'位置 X'});
  if(!await axis.isVisible())await stage.locator('[role=tab][data-tab=item]').click({timeout:6000});
  await snapshot('light-sidebar');
  const value=async()=>Number(await axis.getAttribute('aria-valuenow',{timeout:3000}));
  const initial=await value();
  const drag=async()=>{
    // A visible field can still be sliding in over the neighbouring outliner.
    // Let Playwright verify a stable hit target before reading screen coordinates.
    await axis.hover();
    const {x,y,width,height}=await axis.boundingBox();
    await page.mouse.down();
    await page.mouse.move(x+width/2+35,y+height/2,{steps:4});
    return [x+width/2+35,y+height/2];
  };
  await drag();
  assert.ok((await value())>initial);
  await snapshot('light-moving');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await snapshot('light-cancelled');
  assert.equal(await value(),initial,'Esc must discard the dragged light position');
  assert.equal((await serverRead()).revision,project.revision);
  await drag();
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  assert.equal(await value(),initial);
  const other=light('bounce');
  await drag();
  // A selection from another panel can change while the pointer is captured.
  await other.evaluate(button=>button.click());
  await page.mouse.up();
  const bounce=project.paint.renderLighting.lights.find(l=>l.id==='bounce');
  assert.equal(await value(),bounce.position[0]);
  assert.equal((await serverRead()).revision,project.revision);
  await axis.click();await axis.locator('input').fill('-4');
  await light('main').evaluate(button=>button.click());
  assert.equal(await value(),initial);
  assert.equal(await axis.locator('input').isVisible(),false);
  assert.equal((await serverRead()).revision,project.revision);
  const [x,y]=await drag();
  const coarse=await value();
  await page.keyboard.down('Shift');await page.mouse.move(x+10,y);
  const precise=await value();
  assert.ok(Math.abs(precise-coarse-.01)<.0001,'switching to Shift precision must preserve the earlier motion');
  await page.mouse.up();await page.keyboard.up('Shift');
  const saved=await until(async()=>{const d=await serverRead();return d.revision>project.revision&&d;},'灯光 X');
  assert.equal(saved.paint.renderLighting.lights.find(l=>l.id==='main').position[0],precise);
  assert.deepEqual(saved.paint.renderLighting.lights.find(l=>l.id==='bounce'),bounce);
  assert.equal(saved.revision,project.revision+1);
  await until(async()=>await value()===precise&&await axis.getAttribute('aria-disabled')==='false','刷新灯光 X');
  await stage.locator('.editor-viewport canvas').first().press('Control+z');
  await until(async()=>(await serverRead()).revision>saved.revision&&await value()===initial,'撤销灯光 X');
  assert.deepEqual((await serverRead()).paint.renderLighting,project.paint.renderLighting);
  console.log('PASS M-01 light scrub cancellation, target changes, precision and undo');
});
