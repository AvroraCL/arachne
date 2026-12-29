// Exercise the real editor, command endpoint and project data with two tracks.
import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const url=base+'/api/projects/'+project;
  const read=async()=>await (await fetch(url)).json();
  const keys=[1,12,14,39].map(frame=>({frame,values:[frame/100,0,0,0,0,0,1,1,1],interpolation:'linear'}));
  const camera={kind:'camera',target:'view',keys:[{frame:1,values:[2,1,3,0,0,0,0,1,0,38,1,0],interpolation:'linear'}]};
  const clip={start:1,end:120,fps:24,tracks:[{kind:'object',target:'*',keys},camera]};
  const res=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[{op:'animation',clip}]})});
  if(!res.ok)throw Error(await res.text());
  const initial=await read();
  let revision=initial.revision;
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=animation]:enabled').click({timeout:45000});
  const area=page.locator('[data-editor=timeline]:visible').first();
  const sheet=area.locator('canvas.motion-sheet:visible');
  const field=area.getByRole('searchbox',{name:'搜索动画通道'});
  const remove=area.locator('[data-flow="timeline.remove"]');
  const focus=async()=>{await sheet.hover();await sheet.focus();};
  const choose=async(which,label)=>{
    await area.locator('.custom-select:has(select[aria-label="'+which+'"]) .custom-select-button').click();
    await page.getByRole('option',{name:label,exact:true}).click();
    await focus();
  };
  const view=name=>choose('时间轴视图',name);
  const axis=name=>choose('曲线通道',name);
  const press=k=>page.keyboard.press(k);
  const changed=async label=>{
    const project=await until(async()=>{const p=await read();return p.revision>revision&&p;},label);
    assert.equal(project.revision,++revision,'one edit, one revision');
    const [object,second]=project.paint.animation.tracks;
    assert.deepEqual(second,initial.paint.animation.tracks[1],'unrelated camera must not change');
    return object.keys;
  };
  await focus();
  await press('a');await press('Control+c');
  await view('曲线编辑器');
  assert.ok(await remove.isEnabled());
  // The selection came from a dope sheet, including the whole camera row.
  await press('Delete');
  const rest=[1,2,3,4,5,6,7,8];
  assert.deepEqual((await changed('删除位置 X')).map(k=>k.channels),keys.map(()=>rest));
  await until(()=>remove.isDisabled(),'X 无关键帧');
  await axis('位置 Y');assert.ok(await remove.isEnabled());
  await press('ArrowDown');
  const current=area.locator('[data-flow="timeline.frame"]');
  assert.equal(await current.inputValue(),'12');
  await axis('位置 X');await press('ArrowDown');assert.equal(await current.inputValue(),'12');
  await press('Shift+ArrowLeft');await press('Control+v');
  const pasted=await changed('仅粘贴 X 分量');
  assert.deepEqual(pasted.map(k=>k.values),initial.paint.animation.tracks[0].keys.map(k=>k.values));
  await until(()=>remove.isEnabled(),'粘贴 X');
  await remove.click();
  assert.deepEqual((await changed('工具栏仅删除 X'))[0].channels,rest);
  await until(()=>remove.isDisabled(),'删除 X');
  await focus();await press('ArrowRight');await press('i');
  const inserted=await changed('仅插入 X');
  assert.deepEqual(inserted.find(k=>k.frame===2)?.channels,[0]);
  await until(()=>remove.isEnabled(),'插入 X');
  await field.fill('摄像机');await focus();
  assert.ok(await remove.isDisabled());
  const writes=[];
  page.on('request',req=>{if(req.url().includes('/paint/commands'))writes.push(req.url());});
  await press('a');await press('Delete');await press('i');
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.deepEqual(writes,[],'a filtered-out graph has no editable keys');
  assert.equal((await read()).revision,revision);
  console.log('M-01 graph: sparse axes, paste, toolbar, I, filtered Delete and key navigation preserved the camera');
});
