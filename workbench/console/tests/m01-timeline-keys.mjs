// Verify real workbench routing, including pointer changes without a click.
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=>await (await fetch(url)).json();
  const keys=[1,12,39].map(frame=>({frame,values:[frame/100,0,0,0,0,0,1,1,1],interpolation:'linear'}));
  const clip={start:1,end:120,fps:24,tracks:[{kind:'object',target:'*',keys}]};
  const res=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[{op:'animation',clip}]})});
  if(!res.ok)throw Error(await res.text());
  const initial=await read();
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=animation]:enabled').click({timeout:45000});
  const sheet=page.locator('canvas.motion-sheet:visible').first();
  const current=page.locator('[data-flow="timeline.frame"]:visible').first();
  const frame=async()=>Number(await current.inputValue());
  const press=async(k,expect)=>{
    await page.keyboard.press(k);
    if(expect!==undefined)assert.equal(await frame(),expect,k);
  };
  await sheet.hover();await sheet.focus();
  const run=['ArrowDown','ArrowDown','ArrowUp','Shift+ArrowRight','Shift+ArrowLeft','ArrowRight','ArrowLeft'];
  const seen=[];
  for(const k of run){await press(k);seen.push(await frame());}
  console.log('M-01 navigation',seen);
  const writes=[];
  page.on('request',req=>{if(req.url().includes('/paint/commands'))writes.push(req.url());});
  await press('a');await press('Alt+a');await press('Delete');
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.deepEqual(writes,[],'Delete after deselection must not write');
  assert.equal((await read()).revision,initial.revision);
  assert.deepEqual(seen,[12,39,12,120,1,2,1]);
  await press('ArrowDown',12);
  await press('Space');
  await until(async()=>await frame()>12,'播放');
  await press('Escape',12);
  await press('Space');
  await until(async()=>await frame()>12,'再次播放');
  await press('Space');
  const paused=await frame();
  assert.ok(paused>12);
  const field=page.getByRole('searchbox',{name:'搜索动画通道'}).first();
  await field.fill('a');
  await press('ArrowLeft',paused);
  await press('Delete',paused);
  assert.equal(await field.inputValue(),'');
  const toggle=page.locator('[data-flow="timeline.range"]').first();
  const fps=page.locator('[data-flow="timeline.fps"]').first();
  const output=page.locator('.motion-output:visible').first();
  await page.setViewportSize({width:768,height:920});
  await toggle.waitFor({state:'visible'});
  await until(()=>output.evaluate(el=>{
    const r=el.getBoundingClientRect();
    return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('button')===el;
  }),'窄屏导出按钮');
  await toggle.click();
  await fps.waitFor({state:'visible'});
  assert.equal(await fps.inputValue(),'24');
  await press('Escape',paused);
  await fps.waitFor({state:'hidden'});
  await toggle.click();
  await page.setViewportSize({width:1800,height:920});
  await toggle.waitFor({state:'hidden'});
  assert.ok(await fps.isVisible());
  assert.equal((await read()).revision,initial.revision);
  console.log('PASS M-01 timeline navigation, cancel playback, pause, deselect, safe deletion and text focus');
  const box=await sheet.boundingBox(),y=box.y+42;
  const x=n=>box.x+((n-1)/119+.06)/1.12*box.width;
  const frames=async()=>((await read()).paint.animation?.tracks||[]).flatMap(t=>t.keys.map(k=>k.frame));
  await sheet.hover();await sheet.focus();
  await press('a');
  await page.mouse.click(x(12),y);
  await press('Delete');
  await until(async()=>writes.length&&(await read()).revision>initial.revision,'删除单一关键帧');
  assert.deepEqual(await frames(),[1,39]);
  console.log('PASS single click isolates the hit key before deletion');
});
