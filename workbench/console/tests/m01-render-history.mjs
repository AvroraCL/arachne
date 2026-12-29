// Compare real renders of one revision. Job labels and downloaded files
// must identify the image even if both started in the same minute.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';

await using tmp=await createTestRun('m01-render-history-');
const project=await openM01Fixture(tmp.path);
await withTransferBrowser(tmp.path,project.id,async({page,until})=>{
  const origin=new URL(page.url()).origin,route=origin+'/api/projects/'+project.id;
  const snapshot=async name=>{
    if(process.env.ARACHNE_RENDER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_RENDER_PROOFS,name+'.png')});
  };
  const api=async(address,body)=>{
    const response=await fetch(route+address,body?{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
    const result=await response.json();
    assert.ok(response.ok,result.error);
    return result;
  };
  async function render(shot,bitDepth){
    const camera=project.paint.renderBookmarks.find(b=>b.id===shot).camera;
    const settings={camera,width:192,height:144,samples:2,device:'cpu',maxBounces:2,fileFormat:'PNG',bitDepth};
    const job=await api('/paint/render',{revision:project.revision,requestId:crypto.randomUUID(),settings});
    const deadline=Date.now()+180000;
    for(;;){
      const current=await api('/jobs/'+job.id);
      if(current.status==='completed')return current;
      assert.ok(['queued','running'].includes(current.status)&&Date.now()<deadline,current.error||current.stage);
      await delay(300);
    }
  }
  const first=await render('hero',8),second=await render('night',16),latest=await render('rear',8);
  console.log('PASS M-01 PNG renders',first.id,second.id,latest.id);
  await page.locator('details.paint-menu').filter({has:page.locator('#open-paint-render')}).locator('summary').click();
  await page.locator('#open-paint-render').click();
  await page.locator('#paint-render-history').click();
  const image=page.locator('#paint-render-image'),anchor=page.locator('#paint-render-download');
  const button=job=>page.locator('#paint-render-list [data-job="'+job.id+'"]');
  const names=[];
  for(const job of [first,second]){
    await button(job).click();
    await until(()=>image.evaluate((img,url)=>img.complete&&img.naturalWidth===192&&img.currentSrc.endsWith(url),job.renderUrl),'历史图像');
    await snapshot('render-history-'+job.render.bitDepth);
    const [download]=await Promise.all([page.waitForEvent('download'),anchor.click()]);
    const data=await fs.readFile(await download.path());
    assert.equal(createHash('sha256').update(data).digest('hex'),job.render.sha256);
    assert.equal(data[24],job.render.bitDepth);
    assert.ok((await button(job).textContent()).includes(job.id.slice(0,8)));
    assert.ok(download.suggestedFilename().endsWith('-'+job.id.slice(0,8)+'.png'));
    names.push(download.suggestedFilename());
  }
  assert.notEqual(names[0],names[1],'two different renders must not suggest the same output path');
  await page.locator('#close-paint-render').click();
  await page.locator('.editor-area[data-editor=viewport]:visible').first().getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('listbox').getByRole('option',{name:'渲染结果',exact:true}).click();
  const editor=page.locator('.editor-area[data-editor=renderResult]').first();
  const versions=editor.locator('select[aria-label="渲染结果版本"]');
  await until(async()=>await versions.locator('option').count()>=4,'历史版本');
  for(const job of [first,second]){
    assert.ok((await versions.locator('option[value="'+job.id+'"]').textContent()).includes(job.id.slice(0,8)));
  }
  const choose=async job=>{
    await editor.getByRole('button',{name:'渲染结果版本',exact:true}).click();
    await page.getByRole('option',{name:new RegExp(job.id.slice(0,8))}).click();
    await until(()=>editor.locator('.render-result-image:not(.render-result-reference)').evaluate(
      (img,url)=>img.complete&&img.naturalWidth===192&&img.currentSrc.endsWith(url),job.renderUrl),'渲染结果版本');
  };
  const slot=editor.locator('.render-slot').first();
  await choose(first);await slot.click();
  await choose(second);await slot.click({modifiers:['Alt']});
  const reference=editor.locator('.render-result-reference');
  await reference.waitFor();
  assert.equal(await reference.getAttribute('src'),first.renderUrl);
  await choose(first);
  await reference.waitFor();
  await snapshot('render-version');
  const swapped=await reference.getAttribute('src');
  await editor.getByRole('button',{name:'出图任务',exact:true}).click();
  await page.locator('#paint-render-history').click();
  await snapshot('render-open-task');
  const selected=await page.locator('#paint-render-list [aria-pressed=true]').getAttribute('data-job');
  assert.equal(swapped,second.renderUrl,'choosing the reference swaps the pair, just like a slot click');
  assert.equal(selected,first.id,'opening the task view should keep the selected historical frame');
  assert.equal(await anchor.getAttribute('href'),first.renderUrl);
  console.log('PASS M-01 comparison swap and historical task selection');
});
