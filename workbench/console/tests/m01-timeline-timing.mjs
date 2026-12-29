import assert from 'node:assert/strict';
import {withTimeline} from './timeline-browser.mjs';

await withTimeline(async({page,until,area,initial,read,focus,press})=>{
  await page.setViewportSize({width:1680,height:970});
  const fps=area.locator('[data-flow="timeline.fps"]');
  const reads=[];
  for(const value of [30,48,60,25,24]){
    await fps.dblclick();
    const edit=page.locator('.workspace-range-editor:visible');
    await edit.fill(String(value));
    const sent=page.waitForResponse(r=>r.url().includes('/paint/commands')&&r.request().method()==='POST',{timeout:8000});
    await edit.press('Enter');
    const response=await sent,request=response.request(),size=request.postDataBuffer().length;
    assert.equal(response.status(),200);
    const body=await response.body(),times=request.timing();
    reads.push([value,size,body.length,Math.round(times.responseEnd-times.requestStart)]);
    await until(async()=>await fps.inputValue()===String(value)&&
      !/保存/.test(await area.locator('.motion-clock').textContent()),'帧率更新');
    assert.equal((await read()).paint.animation.fps,value);
  }
  console.log('M-01 timeline fps, request bytes, response bytes, request to response ms',JSON.stringify(reads));
  for(const [,request] of reads)assert.ok(request<512,'fps edits must not resend the rig');
  for(const [,,reply] of reads.slice(1))assert.ok(reply<512,'a warm receipt must be small');
  await focus();await press('Control+z');
  await until(async()=>await fps.inputValue()==='25','撤销只恢复帧率');
  const after=await read();
  assert.deepEqual(after.paint.animation,{...initial.paint.animation,fps:25});
  console.log('PASS M-01 timing patches and undo keep all 3,600 object keys, camera keys and markers');
},{markers:[{frame:24,name:'镜头'}],frames:Array.from({length:3600},(_,i)=>i+1)});
