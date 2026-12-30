// Exercise the real save button, workspace switch and per-channel diamonds.
import assert from 'node:assert/strict';
import {withTimeline} from './timeline-browser.mjs';

await withTimeline(async({page,initial,read,until,focus,press})=>{
  const project=page.url();
  const save=page.locator('#project-save-button');
  const flow=id=>page.locator('[data-flow="'+id+'"]:visible').first();
  const input=i=>flow('motion.object.'+i);
  const pending=page.locator('.motion-pending:visible');
  const changed=page.locator('.motion-key-field[data-modified]:visible');
  const workspace=name=>page.locator('button[data-area-mode="'+name+'"]');
  const edit=async(i,n)=>{
    await input(i).dblclick();
    const box=page.locator('.workspace-range-editor:visible');
    await box.fill(String(n));await box.press('Enter');await focus();
  };
  const saved=[];
  page.on('request',r=>{if(r.url().endsWith('/save-checkpoint')&&r.method()==='POST')saved.push(r.postDataJSON());});
  const committed=async rev=>{
    await until(async()=>(await read()).revision===rev&&!await pending.count(),'仅插入已修改的分量');
    return (await read()).paint.animation.tracks[0].keys;
  };

  await edit(0,5.5);await edit(1,4.25);
  assert.equal(await changed.count(),2);
  await press('Shift+ArrowLeft');
  assert.equal(await changed.count(),2,'回到同一帧应保留修改');
  await page.locator('.motion-output:visible').first().click();
  assert.equal(await page.locator('dialog[open]').count(),0,'尚未插帧时不应按旧数据导出');
  assert.equal(await input(0).inputValue(),'5.5');
  await until(async()=>await page.locator('#project-save-state').textContent()==='动画未插帧','未插帧提示');
  await save.click();await workspace('material').click();
  assert.equal(await workspace('animation').getAttribute('aria-pressed'),'true');
  assert.equal(await input(0).inputValue(),'5.5');
  assert.equal(await input(1).inputValue(),'4.25');
  assert.equal((await read()).revision,initial.revision);
  assert.equal(saved.length,0);

  await flow('motion.object.0.key').click();
  await until(async()=>await changed.count()===1&&await flow('timeline.keyDraft').isEnabled(),'分量插帧');
  assert.deepEqual((await read()).paint.animation.tracks[0].keys[0].values.slice(0,2),[5.5,0]);
  assert.equal(await input(1).inputValue(),'4.25','X 插帧后保留 Y 的修改');
  await flow('timeline.keyDraft').click();
  const both=await committed(initial.revision+2);
  assert.deepEqual(both[0].values.slice(0,2),[5.5,4.25]);

  for(const cancel of ['Escape','Control+z','timeline.restoreDraft','motion.restoreDraft']){
    await edit(0,6);
    if(cancel.includes('.'))await flow(cancel).click();else await press(cancel);
    assert.equal(await pending.count(),0,cancel);
    assert.equal(await input(0).inputValue(),'5.5',cancel);
    assert.equal((await read()).revision,initial.revision+2,cancel);
  }
  await focus();await press('ArrowRight');await edit(2,3.75);
  await flow('timeline.keyDraft').click();
  const keys=await committed(initial.revision+3);
  assert.deepEqual(keys[1].channels,[2]);
  assert.equal(keys[1].frame,2);
  assert.equal(keys[1].values[2],3.75);
  assert.deepEqual(keys.slice(2),both.slice(1));
  await save.click();
  await until(async()=>saved.length&&await page.locator('#project-save-state').getAttribute('data-state')==='saved','保存正式工程');
  await page.goto(project,{waitUntil:'domcontentloaded'});
  await workspace('animation').click();
  await input(0).waitFor();
  assert.deepEqual((await read()).paint.animation.tracks[0].keys,keys);
  assert.equal(await pending.count(),0);
  console.log('PASS M-01 pending pose, partial key, cancel, sparse changes, save and reopen');
});
