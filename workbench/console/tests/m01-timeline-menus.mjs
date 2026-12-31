import assert from 'node:assert/strict';
import {withTimeline} from './timeline-browser.mjs';

await withTimeline(async({page,until,read,initial,area,sheet,field,focus,view,press})=>{
  page.setDefaultTimeout(6000);
  const btn=name=>area.getByRole('button',{name:'时间轴'+name,exact:true});
  const item=name=>page.getByRole('menuitem',{name,exact:true});
  const clock=area.locator('.motion-clock');
  const menu=page.getByRole('menu',{name:'关键帧操作'});
  const shot=async name=>{
    if(process.env.ARACHNE_TIMELINE_PROOFS)
      await page.screenshot({path:process.env.ARACHNE_TIMELINE_PROOFS+'/timeline-'+name+'.png'});
  };
  const checkCount=async n=>{
    await focus();await press('g');
    assert.match(await clock.innerText(),new RegExp('移动\\s+'+n+' 项'));
    await press('Escape');
  };
  await page.setViewportSize({width:1570,height:920});
  const object=area.locator('.motion-track[data-kind=object]');
  const camera=area.locator('.motion-track[data-kind=camera]');
  const fold=object.locator('..').locator('button').first();
  await fold.click();
  const first=await object.elementHandle();
  const cameraFold=camera.locator('..').locator('button').first();
  await cameraFold.click();
  await cameraFold.click();
  assert.equal(await object.evaluate((el,prior)=>el===prior,first),true);
  await camera.click();
  assert.equal(await camera.getAttribute('aria-pressed'),'true');
  assert.equal(await object.evaluate((el,prior)=>el===prior,first),true);
  await area.locator('.motion-channel-child').first().click();
  assert.equal(await object.getAttribute('aria-pressed'),'true');
  assert.equal(await camera.getAttribute('aria-pressed'),'false');
  await camera.click();await object.click();
  assert.equal(await object.getAttribute('aria-pressed'),'true');
  await fold.click();
  await focus();
  await btn('选择').click();
  await shot('select');
  await item('选择当前帧所在列').click();
  await checkCount(2);
  await press('Control+i');await checkCount(3);
  await press('Alt+a');await press('Control+k');await checkCount(2);
  const rect=await sheet.boundingBox();
  const point=n=>({x:((n-1)/119+.06)/1.12*rect.width,y:42});
  await sheet.click({position:point(1)});await press('k');await checkCount(2);
  await press('x');await menu.waitFor();await press('Escape');await checkCount(2);
  await press('Control+f');
  assert.ok(await field.evaluate(b=>document.activeElement===b));
  await field.fill('摄像机');await focus();await press('Control+k');await checkCount(1);
  await field.fill('');await focus();
  await sheet.click({button:'right',position:point(14)});
  await menu.waitFor();await shot('context');
  assert.equal(await item('删除当前关键帧').count(),0);
  await item('复制并移动').click();await press('3');
  assert.match(await clock.textContent(),/复制.*1 项.*\+3/);
  await press('Escape');
  assert.equal((await read()).revision,initial.revision);
  await press('x');await menu.waitFor();await press('Enter');
  const changed=await until(async()=>{const p=await read();return p.revision>initial.revision&&p;},'X 确认删除选中的关键帧');
  assert.deepEqual(changed.paint.animation.tracks[0].keys.map(k=>k.frame),[1,12,39]);
  assert.deepEqual(changed.paint.animation.tracks[1],initial.paint.animation.tracks[1]);
  console.log('PASS M-01 menus, additive columns, inverse selection, filtered search and targeted X confirmation');
  await view('曲线编辑器');
  const reachable=control=>control.evaluate(b=>{
    const r=b.getBoundingClientRect();
    return r.width>0&&b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  });
  for(const width of [1570,1200,1000,768]){
    await page.setViewportSize({width,height:920});
    await until(()=>reachable(area.locator('.motion-output')),'可见的导出按钮 '+width);
    assert.ok(await reachable(area.locator('[data-flow="timeline.frame"]').locator('..')),'当前帧 '+width);
    assert.ok(await reachable(area.locator('.motion-auto')),'自动关键帧 '+width);
  }
  await btn('编辑').click();await item('关键帧').hover();await item('关键帧与时间标记…').waitFor();
  await shot('compact');
  await item('关键帧与时间标记…').click();
  await page.locator('dialog.motion-export[open]').getByRole('button',{name:'关闭'}).click();
  assert.equal((await read()).revision,changed.revision);
  console.log('PASS M-01 compact graph controls and advanced options at 768 px');
});
