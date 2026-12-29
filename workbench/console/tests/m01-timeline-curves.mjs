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
  // Verify the rendered selection, not just the label in the status bar.
  const box=await sheet.boundingBox();
  const x=n=>box.x+76+((n-1)/119+.06)/1.12*(box.width-76);
  const y=box.y+47+(box.height-64)*.17/1.34;
  const highlights=async frames=>sheet.evaluate((el,cols)=>{
    const ctx=el.getContext('2d'),dpr=el.width/el.clientWidth;
    return cols.map(px=>{
      const data=ctx.getImageData(Math.round(px*dpr)-3,Math.ceil(30*dpr),7,el.height-Math.ceil(30*dpr)).data;
      for(let i=0;i<data.length;i+=4)if(data[i]>245&&data[i+1]>194&&data[i+1]<215&&data[i+2]<130)return true;
      return false;
    });
  },frames.map(n=>x(n)-box.x));
  await page.mouse.move(x(39),y);await page.mouse.down();
  await page.mouse.move(x(49),y,{steps:3});
  assert.deepEqual(await highlights([11,22,24,49]),[true,true,true,true]);
  await press('Escape');await page.mouse.up();
  assert.deepEqual(await highlights([1,12,14,39]),[true,true,true,true]);
  assert.equal((await read()).revision,revision);
  await press('Shift+d');await press('2');
  assert.match(await area.locator('.motion-clock').textContent(),/已有关键帧/);
  await press('Escape');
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

  await field.fill('');await focus();
  let gate,waiting;
  await page.route('**/paint/commands*',async route=>{
    if(!gate||waiting)return route.continue();
    const response=await route.fetch();
    waiting=true;
    await gate.promise;
    await route.fulfill({response});
  });
  const delayed=async(work,{poll=false}={})=>{
    gate=Promise.withResolvers();
    waiting=false;
    // Start a real project poll before the POST and let it read the new
    // revision while the compact response is still on the wire.
    const resume=Promise.withResolvers();
    let polling,pollRevision;
    if(poll){
      await page.route('**/paint?knownRevision=*',async route=>{
        polling=route.request();
        await resume.promise;
        const response=await route.fetch();
        pollRevision=(await response.json()).document?.revision;
        await route.fulfill({response});
      },{times:1});
      await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    }
    try{
      if(poll)await until(()=>polling,'后台刷新在途');
      await press('ArrowRight');await press('i');
      await until(()=>waiting,'首个插帧请求');
      await press('ArrowRight');await press('ArrowRight');await press('i');
      if(poll){
        resume.resolve();
        const res=await polling.response();
        assert.equal(res.status(),200);
        assert.equal(pollRevision,revision+1);
      }
      assert.match(await area.locator('.motion-clock').textContent(),/正在保存动画/);
      await work();
    }finally{resume.resolve();gate.resolve();}
  };
  const xValue=page.locator('input[data-flow="motion.object.0"]:visible').first();
  await delayed(async()=>{
    await press('ArrowRight');
    await xValue.dblclick();
    const edit=page.locator('.workspace-range-editor:visible');
    await edit.fill('5.5');await edit.press('Enter');
    await focus();
    assert.equal(await xValue.inputValue(),'5.5');
  },{poll:true});
  const after=async count=>{
    revision+=count;
    await until(async()=>!((await area.locator('.motion-clock').textContent()).includes('正在保存'))&&
      (await read()).revision>=revision,'延迟操作已确认');
    const p=await read();
    assert.equal(p.revision,revision);
    assert.deepEqual(p.paint.animation.tracks[1],initial.paint.animation.tracks[1]);
    return p.paint.animation.tracks[0].keys;
  };
  const saved=await after(2);
  assert.deepEqual(saved.filter(k=>k.frame===3||k.frame===5).map(k=>k.channels),[[0],[0]]);
  assert.equal(await current.inputValue(),'6');
  assert.equal(await xValue.inputValue(),'5.5','an older receipt cannot erase a newer draft');
  await press('i');
  assert.equal((await after(1)).find(k=>k.frame===6).values[0],5.5);
  await delayed(()=>press('Control+z'));
  const undone=await after(3);
  assert.ok(undone.some(k=>k.frame===7));
  assert.ok(!undone.some(k=>k.frame===9));
  console.log('PASS M-01 delayed key insertion, navigation, draft value and immediate undo');
  await press('Shift+ArrowLeft');await press('ArrowRight');
  const inspector=page.locator('.editor-area[data-editor=motion]:visible').first();
  const axisY=inspector.locator('.motion-key-field[data-motion-axis="1"]:visible');
  const rail=inspector.locator('.motion-tabs button').first();
  await press('a');
  const before=writes.length;
  await rail.hover();await rail.focus();
  await press('Delete');await press('a');await press('Delete');await press('i');
  assert.equal(writes.length,before,'inspector cannot delete or insert a whole animation');
  await sheet.focus();await axisY.hover();await press('i');
  const insertedY=await after(1);
  assert.deepEqual(insertedY.find(k=>k.frame===2)?.channels,[0,1]);
  await axisY.hover();await press('Alt+i');
  assert.deepEqual((await after(1)).find(k=>k.frame===2)?.channels,[0]);
  console.log('PASS M-01 inspector I and Alt+I affect only the hovered property');
});
