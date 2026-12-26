import assert from 'node:assert/strict';

// Uses the vector fixture's non-square board and path layers, including the
// one-pixel transparent edit border around the original 160 x 108 rectangle.
export async function checkAlignment({page,editor,row,read,until,api,projectRoute}){
  const first=await read(),[base,cut]=first.layers;
  const canvas=editor.getByLabel('图像文档画布',{exact:true});
  const button=name=>editor.getByRole('button',{name,exact:true});
  const menu=(name,host=page)=>host.getByRole('menuitem',{name,exact:true});
  const submenu=name=>page.getByRole('menu',{name,exact:true});
  const mod=process.platform==='darwin'?'Meta':'Control';
  const key=async name=>{await canvas.focus();await page.keyboard.press(name);};
  const align=button('对齐与分布'),outline=editor.locator('.layout-align-preview');
  const revision=async()=>(await api(projectRoute)).revision;
  async function undo(){
    const before=await revision();
    await key(mod+'+z');
    await until(async()=>await revision()>before,'撤销对齐');
    assert.deepEqual((await read()).layers,first.layers);
  }
  await row('base').click();await key('v');
  const start=await revision();
  await align.click();await menu('左对齐').hover();
  await outline.waitFor({state:'attached'});
  const preview=await outline.getAttribute('d');
  await page.keyboard.press('ArrowDown');
  assert.notEqual(await outline.getAttribute('d'),preview);
  await page.keyboard.press('Escape');
  await outline.waitFor({state:'detached'});
  assert.equal(await revision(),start);
  await align.click();await menu('左对齐').click();
  await until(async()=>(await read()).layers[0].x!==base.x,'左对齐画板');
  assert.equal((await read()).layers[0].x,.5-80/4096);
  assert.equal(await revision(),start+1);
  await undo();
  await row('base').click();await row('cut').click({modifiers:['Shift']});
  await align.click();
  await menu('对齐活动图层').hover();
  await menu('水平垂直居中',submenu('对齐活动图层')).click();
  await until(async()=>(await read()).layers[0].x!==base.x,'活动图层固定');
  const [moved,fixed]=(await read()).layers;
  assert.deepEqual(fixed,cut);
  assert.equal(moved.x,cut.x);assert.equal(moved.y,cut.y);
  await undo();
  await row('base').click();await row('cut').click({modifiers:['Shift']});
  await align.click();
  await menu('整体对齐画板').hover();
  await menu('水平垂直居中',submenu('整体对齐画板')).click();
  await until(async()=>(await read()).layers[0].x!==base.x,'保留相对位置居中');
  const [a,b]=(await read()).layers;
  assert.equal(a.x-b.x,base.x-cut.x);assert.equal(a.y-b.y,base.y-cut.y);
  await page.reload();
  await page.locator('[data-area-mode=drawing]:enabled').click();
  await row('base').waitFor();assert.deepEqual((await read()).layers.slice(0,2),[a,b]);
  await undo();
  await row('base').click();await button('矩形选区').click();
  const rect=await canvas.boundingBox();
  const at=(x,y)=>[rect.x+x*rect.width,rect.y+y*rect.height];
  await page.mouse.move(...at(.1,.1));await page.mouse.down();
  await page.mouse.move(...at(.6,.6),{steps:5});await page.mouse.up();
  await key('v');await align.click();await menu('对齐选区').hover();
  await menu('水平垂直居中',submenu('对齐选区')).click();
  await until(async()=>(await read()).layers[0].x!==base.x,'选区居中');
  const centered=(await read()).layers[0];
  assert.ok(Math.abs((centered.x-.5)*4096+48)<1);
  assert.ok(Math.abs((centered.y-.5)*4096+27)<1);
  await key(mod+'+d');await undo();
  const selectPair=async()=>{
    await row('base').click();await row('cut').click({modifiers:['Shift']});
    await row('cut').click({button:'right'});
  };
  for(const [label,property] of [['位置','positionLocked'],['图层','locked']]){
    await selectPair();
    const revisionBefore=await revision();
    await menu('锁定'+label).click();
    await until(async()=>(await read()).layers.slice(0,2).every(l=>l[property]),'批量锁定'+label);
    assert.ok(!(await read()).layers.slice(2).some(l=>l[property]));
    assert.equal(await revision(),revisionBefore+1);
    await until(()=>align.isDisabled(),'锁定时阻止对齐');
    await undo();
    await selectPair();await menu('锁定'+label).click();
    await until(async()=>(await read()).layers.slice(0,2).every(l=>l[property]),'重新锁定'+label);
    await selectPair();await menu('解锁'+label).click();
    await until(async()=>(await read()).layers.every(l=>!l[property]),'批量解锁'+label);
    await undoLocks(label,property);
  }
  async function undoLocks(label,property){
    await key(mod+'+z');await until(async()=>(await read()).layers[0][property],'撤销解锁'+label);
    await undo();
  }
  const dialog=page.getByRole('dialog',{name:'自定义间距',exact:true});
  const gap=dialog.getByRole('spinbutton',{name:'边缘间距'});
  const option=name=>dialog.getByRole('button',{name,exact:true});
  const spacing=async()=>{
    await row('base').click();await row('cut').click({modifiers:['Shift']});
    await key('v');await align.click();await menu('自定义间距…').click();await dialog.waitFor();
  };
  const initial=await revision();
  await spacing();await gap.fill('8.5');await outline.waitFor({state:'attached'});
  await gap.press('Escape');await outline.waitFor({state:'detached'});
  assert.equal(await revision(),initial);
  await spacing();await gap.fill('8.5');await option('应用').click();
  await outline.waitFor({state:'detached'});
  await until(async()=>(await read()).layers[1].x!==cut.x,'水平间距');
  const spaced=await read();
  assert.deepEqual(spaced.layers[0],base);
  assert.equal((spaced.layers[1].x-base.x)*4096-80-46,8.5);
  await undo();
  await spacing();await gap.fill('-6');await option('垂直').click();
  await dialog.getByRole('checkbox',{name:'复制移动项'}).check();
  const copyStart=await revision();await option('应用').click();
  const copied=await until(async()=>{const d=await read();return d.layers.length===5&&d;},'纵向复制');
  assert.equal(await revision(),copyStart+1);
  assert.deepEqual(copied.layers.filter(l=>first.layers.some(src=>src.id===l.id)),first.layers);
  const copy=copied.layers.find(l=>!first.layers.some(src=>src.id===l.id));
  assert.equal((copy.y-base.y)*4096-54-46,-6);
  await undo();
  await row('cut').click();await row('cut').click({button:'right'});
  await menu('锁定位置').click();
  await until(async()=>(await read()).layers[1].positionLocked,'固定参考层');
  await spacing();
  await option('已锁定').waitFor();
  await gap.fill('0');await option('应用').click();
  await until(async()=>(await read()).layers[0].x!==base.x,'固定层对齐');
  const pinned=await read();
  assert.equal(pinned.layers[1].x,cut.x);
  assert.equal((cut.x-pinned.layers[0].x)*4096,126);
  await key(mod+'+z');await until(async()=>(await read()).layers[0].x===base.x,'撤销固定间距');
  await undo();
  console.log('PASS M-01 8.5 px gap, negative spacing on copies, locked anchor, abort and single-step undo');
  console.log('PASS M-01 batch position and layer locks, atomic unlock and undo');
  console.log('PASS M-01 single-board, active reference, preserved group spacing, marquee, preview, undo and reload');
}
