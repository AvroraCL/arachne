// A completed delivery owns its own frame even when another single render
// has the same project revision and the same dimensions.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';

await using tmp=await createTestRun('m01-render-delivery-history-');
const project=await openM01Fixture(tmp.path);
await withTransferBrowser(tmp.path,project.id,async({page,until})=>{
  const origin=new URL(page.url()).origin,route=origin+'/api/projects/'+project.id;
  const snapshot=async name=>{
    if(process.env.ARACHNE_RENDER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_RENDER_PROOFS,name+'.png')});
  };
  async function submit(operation,options={}){
    const response=await fetch(route+'/paint/'+operation,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:project.revision,requestId:crypto.randomUUID(),...options})});
    const job=await response.json();
    assert.ok(response.ok,job.error);
    const deadline=Date.now()+240000;
    for(;;){
      const state=await (await fetch(route+'/jobs/'+job.id)).json();
      if(state.status==='completed')return state;
      assert.ok(['queued','running'].includes(state.status)&&Date.now()<deadline,state.error||state.stage);
      await delay(350);
    }
  }
  const preview=await submit('preview');
  const settings={width:192,height:144,samples:2,maxBounces:2,device:'cpu',fileFormat:'PNG',bitDepth:16,transparent:true};
  const delivery=await submit('export',{confirmed:true,previewId:preview.id,settings});
  const single=await submit('render',{settings:{...settings,bitDepth:8,transparent:false}});
  console.log('M-01 delivery',delivery.id,delivery.render.resolution,delivery.render.bitDepth,'single',single.id,single.render.bitDepth);
  await page.locator('.editor-area[data-editor=viewport]:visible').first().getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('listbox').getByRole('option',{name:'渲染结果',exact:true}).click();
  const editor=page.locator('.editor-area[data-editor=renderResult]').first();
  await until(async()=>await editor.locator('select[aria-label="渲染结果版本"] option').count()>=3,'渲染与交付');
  await editor.getByRole('button',{name:'渲染结果版本',exact:true}).click();
  await page.getByRole('option',{name:new RegExp(delivery.id.slice(0,8))}).click();
  await editor.locator('.render-result-image[src="'+delivery.renderUrl+'"]').waitFor();
  await snapshot('render-delivery-selected');
  await editor.getByRole('button',{name:'出图任务',exact:true}).click();
  await page.locator('#paint-render-history').click();
  const image=page.locator('#paint-render-image');
  await image.waitFor();await snapshot('render-delivery-history');
  assert.equal(await image.getAttribute('src'),delivery.renderUrl);
  const selected=page.locator('#paint-render-list button[aria-pressed=true]');
  assert.equal(await selected.getAttribute('data-job'),delivery.id);
  assert.match(await selected.innerText(),/交付/);
  assert.equal(await page.locator('#cancel-paint-render').isVisible(),false);
  assert.equal(await page.locator('#retry-paint-render').isVisible(),false);
  for(const width of [768,2160]){
    await page.setViewportSize({width,height:860});
    await snapshot('render-delivery-'+width);
    assert.ok(await page.locator('#paint-render-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth));
  }
  const link=page.locator('#paint-render-download');
  const [download]=await Promise.all([page.waitForEvent('download'),link.click()]);
  const data=await fs.readFile(await download.path());
  assert.equal(createHash('sha256').update(data).digest('hex'),delivery.render.sha256);
  assert.deepEqual([data.readUInt32BE(16),data.readUInt32BE(20),data[24]],[192,144,16]);
});
