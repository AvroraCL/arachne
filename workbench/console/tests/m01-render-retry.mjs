// A failed job can be retried while a different render is still sampling.
// Only an active retry of that particular snapshot blocks a duplicate retry.
import assert from 'node:assert/strict';
import path from 'node:path';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';

await using tmp=await createTestRun('m01-render-retry-');
const project=await openM01Fixture(tmp.path);
await withTransferBrowser(tmp.path,project.id,async({page,until})=>{
  const origin=new URL(page.url()).origin,route=origin+'/api/projects/'+project.id+'/paint/';
  const post=async(operation,input)=>{
    const response=await fetch(route+operation,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:project.revision,requestId:crypto.randomUUID(),...input})});
    const job=await response.json();
    assert.ok(response.ok,job.error);
    return job;
  };
  const action=async(id,operation)=>{
    const [response]=await Promise.all([page.waitForResponse(route+operation),page.locator(id).click()]);
    const job=await response.json();
    assert.ok(response.ok(),job.error);
    return job;
  };
  const settings={width:192,height:144,samples:2,device:'cpu',maxBounces:2,bitDepth:16};
  const active=await post('render',{settings:{...settings,samples:4096}});
  const queued=await post('render',{settings});
  const row=job=>page.locator('#paint-render-list [data-job="'+job.id+'"]');
  try{
    assert.equal(queued.status,'queued');
    await page.locator('#render-background-status').click();
    await page.locator('#paint-render-history').click();
    await row(queued).click();
    const cancelled=await action('#cancel-paint-render','render-cancel');
    assert.equal(cancelled.id,queued.id);
    assert.equal(cancelled.status,'cancelled');
    const retry=page.locator('#retry-paint-render');
    await retry.waitFor();
    await page.locator('#start-paint-render:enabled').waitFor();
    assert.equal(await page.locator('#paint-render-download').getAttribute('href'),null);
    if(process.env.ARACHNE_RENDER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_RENDER_PROOFS,'render-retry.png')});
    assert.equal(await retry.isEnabled(),true,'unrelated sampling task should not block retry');
    const next=await action('#retry-paint-render','render-retry');
    assert.equal(next.retryOf,queued.id);
    assert.deepEqual(next.paintSettings,queued.paintSettings);
    await until(async()=>await row(next).getAttribute('aria-pressed')==='true','选中重试任务');
    await row(queued).click();
    assert.equal(await retry.isVisible(),false);
    assert.match(await page.locator('#paint-render-info').innerText(),/正在重试/);
    await row(active).click();
    assert.equal((await action('#cancel-paint-render','render-cancel')).id,active.id);
    await row(next).click();
    await page.locator('#paint-render-download').waitFor({timeout:180000});
    assert.ok((await page.locator('#paint-render-download').getAttribute('href')).includes(next.id));
    assert.match(await page.locator('#paint-render-info').innerText(),/16 位/);
    console.log('PASS M-01 cancelled and retried frozen render',next.id);
  }finally{
    await post('render-cancel',{jobId:active.id});
  }
});
