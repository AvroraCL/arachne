// Compare real renders of one revision. Job labels and downloaded files
// must identify the image even if both started in the same minute.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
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
  async function render(shot,bitDepth,extra={}){
    const camera=project.paint.renderBookmarks.find(b=>b.id===shot).camera;
    const settings={camera,width:192,height:144,samples:2,device:'cpu',maxBounces:2,fileFormat:'PNG',bitDepth,...extra};
    const job=await api('/paint/render',{revision:project.revision,requestId:crypto.randomUUID(),settings});
    const deadline=Date.now()+180000;
    for(;;){
      const current=await api('/jobs/'+job.id);
      if(current.status==='completed')return current;
      assert.ok(['queued','running'].includes(current.status)&&Date.now()<deadline,current.error||current.stage);
      await delay(300);
    }
  }
  const first=await render('hero',8),second=await render('night',16);
  await page.locator('details.paint-menu').filter({has:page.locator('#open-paint-render')}).locator('summary').click();
  await page.locator('#open-paint-render').click();
  await page.locator('#paint-render-history').click();
  const image=page.locator('#paint-render-image'),anchor=page.locator('#paint-render-download');
  const button=job=>page.locator('#paint-render-list [data-job="'+job.id+'"]');
  const failOnce=job=>page.route('**'+job.renderUrl,request=>request.abort(),{times:1});
  const reload=host=>host.getByRole('button',{name:'重新加载',exact:true});
  await button(second).waitFor();
  await failOnce(first);
  const names=[];
  for(const job of [first,second]){
    await button(job).click();
    if(job===first){
      const retry=reload(page.locator('#paint-render-placeholder'));
      await retry.waitFor();
      assert.equal(await image.isVisible(),false);
      await retry.click();
    }
    await until(()=>image.evaluate((img,url)=>img.complete&&img.naturalWidth===192&&img.currentSrc.endsWith(url),job.renderUrl),'历史图像');
    await snapshot('render-history-'+job.render.bitDepth);
    assert.ok((await page.locator('#paint-render-samples').innerText()).includes(`PNG ${job.render.bitDepth} 位 sRGB`));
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
  const latest=await render('rear',8);
  console.log('PASS M-01 PNG renders',first.id,second.id,latest.id);
  await failOnce(latest);
  await page.locator('.editor-area[data-editor=viewport]:visible').first().getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('listbox').getByRole('option',{name:'渲染结果',exact:true}).click();
  const editor=page.locator('.editor-area[data-editor=renderResult]').first();
  const versions=editor.locator('select[aria-label="渲染结果版本"]');
  await until(async()=>await versions.locator('option').count()>=4,'历史版本');
  for(const job of [first,second]){
    assert.ok((await versions.locator('option[value="'+job.id+'"]').textContent()).includes(job.id.slice(0,8)));
  }
  const reference=editor.locator('.render-result-reference'),compare=editor.getByRole('button',{name:'对照',exact:true});
  await reload(editor).waitFor();
  await compare.click();
  await until(()=>reference.evaluate(img=>img.complete&&img.naturalWidth>0),'参考图加载');
  assert.equal(await reference.isVisible(),false,'a reference alone must not masquerade as a comparison');
  assert.equal(await editor.locator('.render-result-compare-labels').isVisible(),false);
  await snapshot('render-read-error');
  await reload(editor).click();
  await reference.waitFor();
  assert.equal(await editor.locator('.render-result-image:not(.render-result-reference)').getAttribute('src'),latest.renderUrl);
  await compare.click();
  const choose=async job=>{
    await editor.getByRole('button',{name:'渲染结果版本',exact:true}).click();
    await page.getByRole('option',{name:new RegExp(job.id.slice(0,8))}).click();
    await until(()=>editor.locator('.render-result-image:not(.render-result-reference)').evaluate(
      (img,url)=>img.complete&&img.naturalWidth===192&&img.currentSrc.endsWith(url),job.renderUrl),'渲染结果版本');
  };
  // Pin a current frame and let a new render finish during comparison.
  // The reference menu always names a specific frame.
  await choose(first);
  await compare.click();await reference.waitFor();
  const pair=await reference.getAttribute('src');
  assert.ok([latest.renderUrl,second.renderUrl].includes(pair));
  await snapshot('render-pair-before');
  const fourth=await render('night',16,{transparent:true,pngSpace:'display-p3'});
  await until(async()=>await versions.locator('option[value="'+fourth.id+'"]').count(),'后台渲染');
  await reference.waitFor();
  await snapshot('render-pair-after');
  assert.equal(await reference.getAttribute('src'),pair,'background result changed the chosen A/B pair');
  assert.equal(await editor.locator('.render-result-image:not(.render-result-reference)').getAttribute('src'),first.renderUrl);
  await page.reload({waitUntil:'domcontentloaded'});
  await reference.waitFor();
  assert.equal(await reference.getAttribute('src'),pair,'reopening changed the reference frame');
  assert.equal(await versions.inputValue(),first.id);
  await choose(fourth);
  const output=editor.locator('.render-result-download').first();
  const label='PNG 16 位 Display P3 透明';
  assert.ok((await editor.locator('.editor-status-value').innerText()).includes(label));
  assert.ok((await output.getAttribute('title')).includes(label));
  const [download]=await Promise.all([page.waitForEvent('download'),output.click()]);
  const data=await fs.readFile(await download.path());
  assert.equal(createHash('sha256').update(data).digest('hex'),fourth.render.sha256);
  const png=sharp(data),meta=await png.metadata();
  assert.deepEqual([meta.width,meta.height,meta.depth,meta.hasProfile],[192,144,'ushort',true]);
  const alpha=await png.extractChannel('alpha').raw().toBuffer();
  assert.ok(alpha.includes(0)&&alpha.includes(255)&&alpha.some(a=>a>0&&a<255));
  await snapshot('render-p3-download');
  await compare.click();
  const slot=editor.locator('.render-slot').first();
  await choose(first);await slot.click();
  await choose(second);await editor.locator('.render-slot').nth(1).click();
  await choose(fourth);await editor.locator('.render-slot').nth(3).click();
  // Skip the empty C slot in both directions and wrap to A.
  for(const [key,frame] of [['Alt+j',second],['j',fourth],['j',first],['Alt+j',fourth],['Shift+2',second]]){
    await page.keyboard.press(key);
    assert.equal(await versions.inputValue(),frame.id);
  }
  await slot.click({modifiers:['Alt']});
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
