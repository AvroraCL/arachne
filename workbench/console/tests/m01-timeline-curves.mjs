// Exercise the real editor, command endpoint and project data with two tracks.
import assert from 'node:assert/strict';
import {withTimeline} from './timeline-browser.mjs';

await withTimeline(async({page,until,read,keys,initial,area,sheet,field,remove,focus,view,axis,press})=>{
  let revision=initial.revision;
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

const motion=[1,41,81].map(frame=>({frame,interpolation:'linear',values:[frame/100,0,0,0,0,0,1,1,1]}));
motion[0].curves={0:{mode:'bezier',right:[.3,.2]}};
const dense=Array.from({length:8300},(_,i)=>({
  frame:i+1,interpolation:'linear',values:[2,1,3,0,0,0,0,1,0,38,1,0]
}));
await withTimeline(async({area,view,axis,press,until,initial,read,page,sheet})=>{
  const cursor=area.locator('canvas.motion-playhead'),current=area.locator('[data-flow="timeline.frame"]');
  async function play(layered){
    await press('Space');
    await until(async()=>Number(await current.inputValue())>1,'开始播放曲线');
    assert.equal(await cursor.isVisible(),layered);
    if(layered){
      const position=()=>cursor.evaluate(el=>el.style.transform),first=await position();
      await until(async()=>await position()!==first,'移动播放指针');
    }
    await press('Escape');
    assert.equal(await current.inputValue(),'1');
    assert.ok(await cursor.isHidden());
  }
  await view('曲线编辑器');
  await play(false); // The X handle appears only on its key.
  await axis('位置 Y');await play(true);
  await view('插值曲线');await play(true);
  // Home reveals the dense camera row outside the playback range.
  await view('摄影表');await press('Home');
  const guide=area.locator('.motion-guide'),r=await sheet.boundingBox();
  const hover=u=>page.mouse.move(r.x+u*r.width,r.y+8);
  await hover(.3);
  assert.ok(await guide.isVisible());
  const x=await guide.evaluate(el=>el.style.transform);
  await hover(.7);
  assert.notEqual(await guide.evaluate(el=>el.style.transform),x);
  await page.mouse.down();assert.ok(await guide.isHidden());
  await press('Escape');await page.mouse.up();
  assert.equal(await current.inputValue(),'1');
  assert.equal((await read()).revision,initial.revision);
  console.log('PASS M-01 playback isolates the cursor on static curves and redraws component handles');
},{tracks:[{kind:'object',target:'*',keys:motion},{kind:'camera',target:'view',keys:dense}]});
