import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,a,until})=>{
  const read=async()=> (await fetch(base+'/api/projects/'+project)).json();
  const initial=await read();
  await a.load(project);
  await a.menu('新建参数化图形');
  const dialog=page.locator('dialog.mk-dialog');
  const choose=async number=>{
    const picker=dialog.locator('.mk-pick>.custom-select button').first();
    const label=await dialog.locator('select[name=island] option').nth(number).textContent();
    console.log('choose',number,label);
    await picker.click();
    await page.getByRole('option',{name:label,exact:true}).click({timeout:4000});
  };
  const targets=dialog.locator('.mk-chip>button:first-child');
  const active=()=>dialog.locator('.mk-chip>button[aria-pressed=true]').textContent();
  const label=async tag=>{
    console.log(tag,await targets.allTextContents(),'active',await active(), 'horizontal',await dialog.locator('[data-flip=X]').getAttribute('aria-pressed'));
    if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-mirror-'+tag+'.png'});
  };
  await dialog.locator('select[name=island] option').nth(12).waitFor({state:'attached'});
  await choose(1);await targets.first().waitFor();
  const append=dialog.locator('[data-append]');
  await append.click();
  await choose(9);await targets.nth(1).waitFor();
  await dialog.locator('[data-mirror]').click();await targets.nth(2).waitFor();
  const flip=axis=>dialog.locator('[data-flip='+axis+']');
  const horizontal=()=>flip('X').getAttribute('aria-pressed');
  await label('before');
  assert.match(await active(),/左.*侧舱盖/);
  assert.equal(await horizontal(),'false');
  await choose(1);
  await label('after');
  assert.match(await active(),/左.*侧舱盖/);
  assert.equal(await horizontal(),'false');
  await append.click();
  await targets.nth(1).click();
  assert.equal(await horizontal(),'true');
  await flip('Y').click();
  await dialog.locator('[data-view=flat]').click();
  await label('right');
  await targets.first().click();
  await choose(12);
  await until(async()=>await targets.count()===1,'仅选择右舱盖');
  await label('right-only');
  assert.equal(await horizontal(),'true');
  assert.equal(await flip('Y').getAttribute('aria-pressed'),'true');
  await dialog.locator('[data-mirror]').click();
  await targets.nth(1).waitFor();
  await label('paired');
  await targets.nth(1).click();
  assert.match(await active(),/左.*侧舱盖/);
  assert.equal(await horizontal(),'false');
  assert.equal(await flip('Y').getAttribute('aria-pressed'),'true');
  await flip('Y').click();
  await dialog.locator('[type=submit]:enabled').click();
  await dialog.waitFor({state:'detached'});
  const saved=await read();
  const additions=saved.paint.layers.filter(l=>!initial.paint.layers.some(k=>k.id===l.id));
  const marks=additions.map(l=>l.maskStrokes[0].marking);
  console.log('marks',marks.map(m=>[m.mark.flipX,m.mark.flipY]));
  assert.equal(additions.length,2);
  assert.deepEqual(marks.map(m=>[!!m.mark.flipX,!!m.mark.flipY]),[[true,true],[false,false]]);
  await a.key('Control+z');
  await until(async()=>(await read()).revision===saved.revision+1,'撤销图形');
  assert.deepEqual((await read()).paint.layers,initial.paint.layers);
  await a.key('Control+Shift+z');
  await until(async()=>(await read()).revision===saved.revision+2,'重做图形');
  assert.deepEqual((await read()).paint.layers,saved.paint.layers);
  // The request for an extra island must not put a removed target back
  // into the list if its server response arrives after the click.
  await a.menu('新建参数化图形');
  await dialog.locator('select[name=island] option').nth(12).waitFor({state:'attached'});
  await choose(9);await targets.first().waitFor();
  await dialog.locator('[data-mirror]').click();await targets.nth(1).waitFor();
  await append.click();
  const pending=Promise.withResolvers(),release=Promise.withResolvers();
  await page.route('**/paint/uv-panels',async route=>{
    pending.resolve();await release.promise;await route.continue();
  },{times:1});
  const response=page.waitForResponse(r=>r.url().endsWith('/paint/uv-panels'));
  try{
    await choose(1);
    await pending.promise;
    await dialog.getByRole('button',{name:/移除 右.*侧舱盖/}).click({timeout:5000});
  }finally{release.resolve();}
  await (await response).finished();
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  assert.equal(await targets.count(),1);
  assert.match(await active(),/左.*侧舱盖/);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.equal((await read()).revision,saved.revision+2);
  console.log('PASS M-01 reducing a paired selection keeps the right target and flips through apply, undo and redo');
});
