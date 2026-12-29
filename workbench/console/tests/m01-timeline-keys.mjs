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
  assert.equal((await read()).revision,initial.revision);
  console.log('PASS M-01 timeline navigation, cancel playback, pause, deselect, safe deletion and text focus');
});
