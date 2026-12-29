// Real material layer lists, property controls and keyboard commands on a private M-01.
import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const url=base+'/api/projects/'+project,read=async()=>await (await fetch(url)).json();
  const prepare=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[
      {op:'add',kind:'fill',patch:{name:'样本甲',maskEnabled:true,maskBase:.4}},
      {op:'add',kind:'fill',patch:{name:'样本乙',maskEnabled:true,maskBase:.75}},
      {op:'add',kind:'fill',patch:{name:'样本丙'}}
    ]})});
  if(!prepare.ok)throw Error(await prepare.text());
  const prepared=await read(),[a,b]=['样本甲','样本乙'].map(name=>prepared.paint.layers.find(l=>l.name===name));
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click({timeout:45000});
  const row=l=>page.locator('#layers [data-layer-id="'+l.id+'"]');
  const label=l=>row(l).locator('.layer-select');
  const snapshot=async name=>{
    if(process.env.ARACHNE_LAYER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_LAYER_PROOFS,'layers-'+name+'.png')});
  };
  const writes=[];
  page.on('request',req=>{if(req.url()===url+'/paint/commands')writes.push(req.postDataJSON().operations);});
  const idle=async()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  await label(a).click();
  await page.locator('#toggle-layer-search').click();
  const search=page.locator('#layer-search');
  await search.fill(b.name);
  await row(a).waitFor({state:'detached'});
  await row(b).locator('.layer-visibility').click();
  await until(async()=>!(await read()).paint.layers.find(l=>l.id===b.id).visible,'隐藏乙层');
  await row(b).locator('.layer-visibility[aria-label="显示 样本乙"]:enabled').waitFor();
  assert.equal(await page.evaluate(()=>document.activeElement.className),'layer-visibility');
  await snapshot('filtered-eye');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Backspace');await idle();
  assert.equal(writes.length,1,'Delete on another row visibility button must not remove a filtered-out layer');
  const hidden=await read();
  assert.deepEqual(hidden.paint.layers.find(l=>l.id===a.id),a);
  await label(b).click();
  await page.keyboard.press('Delete');
  await row(b).waitFor({state:'detached'});
  assert.equal(writes.length,2);
  assert.deepEqual(writes.at(-1),[{op:'remove',ids:[b.id]}]);
  await page.keyboard.press('Control+z');
  await row(b).waitFor();
  assert.deepEqual((await read()).paint.layers,hidden.paint.layers);
  await search.press('Escape');
  console.log('PASS M-01 filtered visibility retains the hidden selection without targeting it for deletion');
});
