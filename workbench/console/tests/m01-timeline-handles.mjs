// The root key at frame 41 joins a Bezier segment and a linear segment.
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';
import {animationCurve} from '../public/paint-delivery-options.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=>await (await fetch(url)).json();
  const keys=[1,41,81].map((frame,i)=>({frame,values:[.1+.4*i,0,0,0,0,0,1,1,1],interpolation:i?'linear':'bezier'}));
  const clip={start:1,end:120,fps:24,tracks:[{kind:'object',target:'*',keys}]};
  const res=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[{op:'animation',clip}]})});
  if(!res.ok)throw Error(await res.text());
  const initial=await read(),revision=initial.revision;
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=animation]:enabled').click({timeout:45000});
  const area=page.locator('[data-editor=timeline]:visible').first();
  const sheet=area.locator('canvas.motion-sheet:visible');
  const setView=async name=>{
    await area.locator('.custom-select:has(select[aria-label="时间轴视图"]) .custom-select-button').click();
    await page.getByRole('option',{name,exact:true}).click();
    await sheet.hover();await sheet.focus();
  };
  const writes=[];
  page.on('request',r=>{if(r.url().includes('/paint/commands'))writes.push(r.url());});
  const box=await sheet.boundingBox();
  const x=n=>box.x+76+(box.width-76)*((n-1)/119+.06)/1.12;
  await setView('插值曲线');
  await page.mouse.click(x(1+40/3),box.y+box.height-16);
  await setView('曲线编辑器');await page.keyboard.press('ArrowDown');
  const y=box.y+box.height-17-.653*(box.height-64)/1.206;
  const incoming=x(41-40/3);
  await page.mouse.click(incoming,y);
  assert.equal(writes.length,0,'clicking a handle is not a history operation');
  await page.mouse.move(incoming,y);await page.mouse.down();
  await page.mouse.move(incoming+14,y-19,{steps:3});await page.mouse.up();
  const updated=await until(async()=>{const p=await read();return p.revision>revision&&p;},'左手柄调整');
  assert.equal(writes.length,1);assert.equal(updated.revision,revision+1);
  const sample=doc=>animationCurve(doc.paint.animation,0,81,[1,81]);
  const before=sample(initial),after=sample(updated);
  assert.notEqual(after[20],before[20]);
  assert.deepEqual(after.slice(40),before.slice(40),'the next segment is unchanged');
  await until(async()=>!(await area.locator('.motion-clock').textContent()).includes('正在保存'),'提交手柄');
  await page.keyboard.press('Control+z');
  const restored=await until(async()=>{const p=await read();return p.revision>updated.revision&&p;},'撤销手柄');
  assert.deepEqual(sample(restored),before);
  console.log('PASS M-01 incoming handle changes only the preceding segment and undoes in one step');
});
