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
  const prepared=await read(),[a,b,c]=['样本甲','样本乙','样本丙'].map(name=>prepared.paint.layers.find(l=>l.name===name));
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

  await label(a).click();
  await page.locator('#toggle-layer-search').click();
  await search.fill(c.name);
  await label(c).click({modifiers:[process.platform==='darwin'?'Meta':'Control']});
  assert.equal(await page.locator('#layers .layer-select[aria-pressed=true]').count(),1);
  await snapshot('partial-multiple');
  const count=writes.length;
  await page.keyboard.press('Delete');await idle();
  assert.match(await page.locator('#status').textContent(),/1 个所选图层未显示/);
  await snapshot('partial-warning');
  assert.equal(writes.length,count,'Delete cannot silently remove selected layers outside the current filter');
  await page.locator('#delete-material-layer').click();await idle();
  assert.equal(writes.length,count,'the toolbar button must respect the same filtered selection');
  await label(c).click({button:'right'});
  const remove=page.getByRole('menuitem',{name:'删除所选图层',exact:true});
  assert.ok(await remove.isDisabled());assert.match(await remove.getAttribute('title'),/清除搜索/);
  await page.keyboard.press('Escape');
  await search.press('Escape');
  assert.equal(await page.locator('#layers .layer-select[aria-pressed=true]').count(),2);
  await label(c).focus();await page.keyboard.press('Delete');
  await row(c).waitFor({state:'detached'});
  assert.equal(writes.length,count+1);
  assert.deepEqual(writes.at(-1),[{op:'remove',ids:[a.id,c.id]}]);
  await page.keyboard.press('Control+z');await row(c).waitFor();
  assert.deepEqual((await read()).paint.layers,hidden.paint.layers);
  console.log('PASS M-01 filtered multi-selection protects hidden layers until the full selection is shown');

  const side=page.locator('[data-area-id=side-bottom]');
  await side.getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('option',{name:'材质图层',exact:true}).click();
  const sideLabel=l=>side.locator('[data-material-layer-id="'+l.id+'"] .editor-layer-name');
  await sideLabel(a).click();
  await side.locator('input[type=search]').fill(c.name);
  await sideLabel(c).click({modifiers:[process.platform==='darwin'?'Meta':'Control']});
  assert.equal(await page.locator('#layers .layer-select[aria-pressed=true]').count(),2);
  await page.keyboard.press('Delete');await idle();
  assert.equal(writes.length,count+1,'the alternate list must use its own filter');
  await snapshot('side-filtered');
  console.log('PASS M-01 secondary layer list checks its own filter');
  await sideLabel(c).click();
  const slot=name=>page.locator('.texture-set-row[aria-label="'+name+'"]:visible');
  const signal=prepared.paint.textureSets.Signal.layers.at(-1);
  await slot('Signal').click();
  await row(signal).waitFor();
  await idle();
  await snapshot('side-signal');
  assert.equal(await sideLabel(a).count(),0);
  assert.equal(await side.locator('input[type=search]').inputValue(),'');
  assert.equal(await sideLabel(signal).count(),1);
  const eye=side.locator('[data-material-layer-id="'+signal.id+'"] .editor-visibility');
  await eye.click();
  const changed=await until(async()=>{
    const doc=await read();
    return doc.paint.textureSets.Signal.layers.at(-1).visible!==signal.visible&&doc;
  },'副列表切换 Signal 图层可见性');
  assert.deepEqual(changed.paint.layers,hidden.paint.layers);
  assert.deepEqual(writes.at(-1),[{op:'textureSet',name:'Signal',edit:{op:'update',id:signal.id,patch:{visible:!signal.visible}}}]);
  await side.locator('.editor-visibility:enabled').first().waitFor();
  await page.keyboard.press('Control+z');
  await until(async()=>(await read()).paint.textureSets.Signal.layers.at(-1).visible===signal.visible,'撤销副列表的可见性操作');
  await side.locator('.editor-visibility:enabled').first().waitFor();
  await slot(prepared.source.material).click();
  await row(a).waitFor();
  await idle();
  assert.equal(await sideLabel(signal).count(),0);
  assert.equal(await sideLabel(a).count(),1);
  console.log('PASS M-01 secondary layer list follows texture sets within the same revision');

  const pending=Promise.withResolvers();
  let received=false;
  await page.route(url+'/paint/commands',async route=>{
    received=true;
    await pending.promise;
    await route.continue();
  },{times:1});
  try{
    await label(c).click({button:'right'});
    await page.getByRole('menuitem',{name:'添加黑色蒙版',exact:true}).click();
    await until(()=>received,'保存蒙版请求');
    await sideLabel(a).click({timeout:8000});
    assert.equal(await label(a).getAttribute('aria-pressed'),'true');
  }finally{pending.resolve();}
  await row(c).locator('.layer-mask').waitFor();
  await idle();
  await snapshot('late-mask');
  assert.equal(await label(a).getAttribute('aria-pressed'),'true','a late save must not retarget painting');
  assert.equal(await row(c).locator('.layer-mask').getAttribute('aria-pressed'),'false');
  assert.equal((await read()).paint.layers.find(l=>l.id===c.id).maskBase,0);
  console.log('PASS M-01 selection remains on the new layer when an earlier mask edit finishes');
});
