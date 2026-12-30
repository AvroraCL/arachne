// Editing and saving a layer must not depend on a visible 3D viewport.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';

await using tmp=await createTestRun('m01-render-layer-settings-');
const project=await openM01Fixture(tmp.path);
await withTransferBrowser(tmp.path,project.id,async({page,serverRead})=>{
  const menu=async id=>{
    await page.locator('details.paint-menu').filter({has:page.locator(id)}).locator('summary').click();
    await page.locator(id).click();
  };
  await menu('#open-delivery');
  await page.getByRole('button',{name:'交付构图',exact:true}).click();
  await page.getByRole('option',{name:'当前三维视角',exact:true}).click();
  const defaults=await page.locator('#delivery-render-hint').innerText();
  await page.locator('#close-delivery').click();
  await page.locator('.editor-area[data-editor=viewport]:visible').first().getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('listbox').getByRole('option',{name:'渲染结果',exact:true}).click();
  assert.equal(await page.locator('.editor-area[data-editor=viewport]:visible').count(),0);
  const requests=[];
  page.on('request',req=>{if(req.url().endsWith('/paint/render-layers'))requests.push(req.url());});
  await menu('#open-view-layers');
  const dialog=page.locator('#view-layers-dialog'),title=dialog.locator('[name=title]'),samples=dialog.locator('[name=samples]');
  assert.equal(await title.inputValue(),'视图层 1');
  assert.ok(Number(await samples.inputValue())>0&&defaults.includes(await samples.inputValue()),defaults);
  await title.fill('机身');
  await dialog.locator('[data-add]').click();
  assert.equal(await dialog.locator('[name=current] option').count(),2);
  assert.equal(await dialog.locator('[name=current]').inputValue(),'1');
  await title.fill('右前腿');
  await dialog.locator('button[value=one]').click();
  await dialog.locator('output').filter({hasText:'请先打开三维视口'}).waitFor();
  assert.deepEqual(requests,[]);
  assert.equal((await serverRead()).revision,project.revision);
  assert.equal(await title.inputValue(),'右前腿');
  if(process.env.ARACHNE_RENDER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_RENDER_PROOFS,'render-layers-settings.png')});
  await dialog.locator('button[value=save]').click();
  await dialog.waitFor({state:'hidden'});
  const saved=await serverRead();
  assert.equal(saved.revision,project.revision+1);
  assert.deepEqual(saved.paint.renderViewLayers.map(layer=>layer.name),['机身','右前腿']);
  await menu('#open-view-layers');
  assert.equal(await title.inputValue(),'机身');
  console.log('PASS M-01 layer edit, capture error and save without viewport');
});
