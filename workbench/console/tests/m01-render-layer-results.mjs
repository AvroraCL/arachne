// Render separate view layers of one revision and identify the actual files
// from the editor, comparison slots, and downloaded image names.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {captureRenderPreset,updateDeliveryOptions} from '../public/paint-delivery-options.mjs';

await using tmp=await createTestRun('m01-render-layer-results-');
const project=await openM01Fixture(tmp.path);
const {runPaintCommands}=await import('../paint.mjs');
const {read,flushProject}=await import('../store.mjs');
const names=['机身','右前腿'];
const layers=names.map((name,i)=>({name,collections:[i?'RF':'body'],material:'Signal',samples:2,lights:null}));
const settings={width:192,height:144,maxBounces:2,samples:2,fileFormat:'PNG',bitDepth:8,transparent:true};
const preset=captureRenderPreset(updateDeliveryOptions({},settings));
await runPaintCommands(project,{revision:project.revision,operations:[{op:'renderViewLayers',layers},{op:'renderPreset',preset}]});
flushProject(project.id);
const {revision,id}=read(project.id);
await withTransferBrowser(tmp.path,id,async({page,until})=>{
  const origin=new URL(page.url()).origin,route=origin+'/api/projects/'+id;
  const snapshot=async name=>{
    if(process.env.ARACHNE_RENDER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_RENDER_PROOFS,name+'.png')});
  };
  await page.locator('details.paint-menu').filter({has:page.locator('#open-view-layers')}).locator('summary').click();
  await page.locator('#open-view-layers').click();
  const [response]=await Promise.all([page.waitForResponse(route+'/paint/render-layers'),
    page.locator('#view-layers-dialog button[value=all]').click()]);
  const batch=await response.json();
  assert.ok(response.ok(),batch.error);
  assert.equal(batch.jobs[0].revision,revision);
  assert.equal(batch.jobs[0].paintSettings.width,192);
  await page.locator('#close-task-monitor').click();
  const renders=[];
  for(const item of batch.jobs){
    const deadline=Date.now()+180000;
    for(;;){
      const job=await (await fetch(route+'/jobs/'+item.id)).json();
      if(job.status==='completed'){renders.push(job);break;}
      assert.ok(['queued','running'].includes(job.status)&&Date.now()<deadline,job.error||job.stage);
      await delay(300);
    }
  }
  assert.deepEqual(renders.map(job=>job.paintSettings.viewLayer),names);
  assert.notEqual(renders[0].render.sha256,renders[1].render.sha256);
  await page.locator('.editor-area[data-editor=viewport]:visible').first().getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('listbox').getByRole('option',{name:'渲染结果',exact:true}).click();
  const editor=page.locator('.editor-area[data-editor=renderResult]').first();
  const versions=editor.locator('select[aria-label="渲染结果版本"]');
  await until(async()=>await versions.locator('option').count()>=3,'渲染版本');
  const slots=editor.locator('.render-slot');
  for(const [i,job] of renders.entries()){
    await editor.getByRole('button',{name:'渲染结果版本',exact:true}).click();
    if(!i)await snapshot('render-layer-versions');
    await page.getByRole('option',{name:new RegExp(job.id.slice(0,8))}).click();
    await editor.locator('.render-result-image[src="'+job.renderUrl+'"]').waitFor();
    await slots.nth(i).click();
  }
  await slots.first().click({modifiers:['Alt']});
  await editor.locator('.render-result-reference').waitFor();
  await snapshot('render-layer-pair');
  const downloadLink=editor.locator('.render-result-download').first();
  const [download]=await Promise.all([page.waitForEvent('download'),downloadLink.click()]);
  const bytes=await fs.readFile(await download.path());
  assert.equal(createHash('sha256').update(bytes).digest('hex'),renders[1].render.sha256);
  assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20),bytes[24]],[192,144,8]);
  console.log('View layer labels',await versions.innerText(),await editor.locator('.render-result-compare-labels').innerText(),download.suggestedFilename());
  for(const [i,job] of renders.entries()){
    assert.ok((await versions.locator('option[value="'+job.id+'"]').innerText()).includes(names[i]));
    assert.ok((await slots.nth(i).getAttribute('title')).includes(names[i]));
    assert.ok((await editor.locator('.render-result-compare-labels span').nth(i).innerText()).includes(names[i]));
  }
  assert.ok(download.suggestedFilename().includes(names[1]));
  const stage=editor.locator('.render-result-stage'),current=editor.locator('.render-result-image:not(.render-result-reference)');
  const zoom=editor.locator('.render-result-zoom');
  await stage.focus();
  for(let i=0;i<5;i++)await page.keyboard.press('=');
  const bounds=await current.boundingBox();
  await page.mouse.move(bounds.x+80,bounds.y+70);await page.mouse.down();
  await page.mouse.move(bounds.x+115,bounds.y+82);await page.mouse.up();
  const pose=await current.boundingBox();
  assert.ok(pose.width>192&&pose.x>bounds.x);
  await editor.getByRole('button',{name:'渲染结果版本',exact:true}).click();
  await page.getByRole('option',{name:new RegExp(renders[0].id.slice(0,8))}).click();
  await current.waitFor();
  assert.deepEqual(await current.boundingBox(),pose);
  await snapshot('render-layer-detail');
  await stage.focus();
  await page.keyboard.press('j');
  await current.waitFor();
  assert.equal(await versions.inputValue(),renders[1].id);
  assert.deepEqual(await current.boundingBox(),pose);
  await page.keyboard.press('Home');
  assert.equal(await zoom.innerText(),'100%');
});
