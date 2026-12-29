// Exercise the still-render controls and multilayer output in one
// restored project. Read the EXR back via the real browser download.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {captureRenderPreset,updateDeliveryOptions} from '../public/paint-delivery-options.mjs';

await using tmp=await createTestRun('m01-render-output-');
const project=await openM01Fixture(tmp.path);
const settings={width:192,height:144,samples:2,maxBounces:2,fileFormat:'PNG',bitDepth:16};
project.paint.renderPreset=captureRenderPreset(updateDeliveryOptions({},settings));
await fs.writeFile(path.join(tmp.path,'projects',project.id,'project.json'),JSON.stringify(project));
await withTransferBrowser(tmp.path,project.id,async({page,until})=>{
  const route=new URL(page.url()).origin+'/api/projects/'+project.id+'/paint/';
  const snapshot=async name=>{
    if(process.env.ARACHNE_RENDER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_RENDER_PROOFS,name+'.png')});
  };
  const menu=async id=>{
    await page.locator('details.paint-menu').filter({has:page.locator(id)}).locator('summary').click();
    await page.locator(id).click();
  };
  const action=async(id,operation)=>{
    const [response]=await Promise.all([page.waitForResponse(route+operation),page.locator(id).click()]);
    const job=await response.json();
    assert.ok(response.ok(),job.error);
    return job;
  };
  await menu('#open-delivery');
  assert.equal(await page.locator('#delivery-format').inputValue(),'png16');
  const hint=await page.locator('#delivery-render-hint').innerText();
  assert.match(hint,/PNG 16 位/);
  await snapshot('delivery-png16');
  await page.getByRole('button',{name:'交付渲染格式',exact:true}).click();
  await page.getByRole('option',{name:'OpenEXR 16 位浮点',exact:true}).click();
  await page.locator('#delivery-layers').check();
  assert.match(await page.locator('#delivery-render-hint').innerText(),/多层 OpenEXR 16 位/);
  await snapshot('delivery-exr');
  await page.locator('#close-delivery').click();
  await menu('#open-paint-render');
  assert.equal(await page.locator('#paint-render-format').inputValue(),'exr16');
  assert.match(await page.locator('#paint-render-summary').innerText(),/多层 EXR/);
  const job=await action('#start-paint-render','render');
  assert.equal(job.paintSettings.multilayer,true);
  const anchor=page.locator('#paint-render-download');
  await anchor.waitFor({timeout:180000});
  await page.locator('#paint-render-history').click();
  await snapshot('render-exr');
  const [download]=await Promise.all([page.waitForEvent('download'),anchor.click()]);
  const exr=await fs.readFile(await download.path());
  assert.equal(exr.readUInt32LE(0),20000630);
  for(const channel of ['Object.ID','Material.ID','Depth.Z','Normal.X','Shadow.Y'])assert.ok(exr.includes(channel+'\0'),channel);
  console.log('PASS M-01 multi-layer render',job.id,download.suggestedFilename());
});
