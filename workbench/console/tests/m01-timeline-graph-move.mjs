import assert from 'node:assert/strict';
import {withTimeline} from './timeline-browser.mjs';

const undo=(process.platform==='darwin'?'Meta':'Control')+'+z';
await withTimeline(async({page,until,area,read,initial,sheet,focus,press,view})=>{
  await page.setViewportSize({width:1570,height:920});
  await view('曲线编辑器');await press('a');
  const clock=area.locator('.motion-clock'),clip=initial.paint.animation;
  let revision=initial.revision;
  const saved=async label=>{
    const d=await until(async()=>{
      const d=await read();
      if(d.revision>revision&&!/保存/.test(await clock.textContent()))return d;
    },label);
    assert.equal(d.revision,++revision);
    return d.paint.animation;
  };
  const revert=async()=>{
    await focus();await press(undo);
    assert.deepEqual(await saved('撤销曲线'),clip);
    await focus();await press('a');
  };
  const check=next=>{
    const keys=next.tracks[0].keys;
    const dy=keys[0].values[0]-.01;
    assert.equal(keys.length,4);
    for(const [j,k] of keys.entries()){
      const original=clip.tracks[0].keys[j];
      assert.equal(k.frame,original.frame);
      assert.ok(Math.abs(k.values[0]-original.values[0]-dy)<1e-7);
      assert.deepEqual(k.values.slice(1),original.values.slice(1));
    }
    assert.deepEqual(next.tracks[1],clip.tracks[1]);
    return dy;
  };
  const b=await sheet.boundingBox(),x=b.x+76+(b.width-76)*(11/119+.06)/1.12;
  const y=b.y+b.height-17-(.12+.39*.17)*(b.height-64)/(.39*1.34);
  const grab=async(dx,dy)=>{
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:5});
  };
  await grab(0,-24);
  assert.match(await clock.textContent(),/移动\s+4 项.*Y \+/);
  await page.mouse.up();
  assert.ok(check(await saved('整体上移'))>0);
  await revert();

  await grab(90,-12);await press('y');
  assert.match(await clock.textContent(),/移动\s+4 项\s+Y \+/);
  await press('Escape');await page.mouse.up();
  assert.equal((await read()).revision,revision);
  await focus();await press('a');await press('g');await press('y');
  for(const k of ['-','.','0','2','5'])await press(k);
  assert.match(await clock.textContent(),/Y -\.025/);
  await press('Enter');
  assert.ok(Math.abs(check(await saved('数值偏移'))+.025)<1e-7);
  await revert();
  await press('g');await press('x');await page.mouse.move(x+88,y-20);
  await press('3');await press('Enter');
  const shifted=await saved('仅移动时间');
  assert.deepEqual(shifted.tracks[0].keys.filter(k=>k.channels?.length===1).map(k=>k.frame),[4,15,17,42]);
  assert.deepEqual(shifted.tracks[1],clip.tracks[1]);

  // A maximized viewport suspends the timeline without unmounting it.
  // Undo must retire the previous row even before restoring the layout.
  const count=page.locator('[data-editor=timeline] .motion-track[data-kind=object] small').first();
  assert.equal(await count.textContent(),'8');
  const camera=area.locator('.motion-track[data-kind=camera]');
  const original=await camera.elementHandle();
  const viewport=page.locator('[data-editor=viewport]:visible canvas').first();
  await viewport.hover();await viewport.focus();await press('Control+Space');
  await sheet.waitFor({state:'hidden'});
  await press(undo);
  await until(async()=>await count.textContent()==='4','隐藏时间轴同步撤销');
  await press('Control+Space');await sheet.waitFor();
  assert.deepEqual(await saved('撤销轨道移位'),clip);
  assert.ok(await camera.evaluate((el,prior)=>el===prior,original));
  console.log('PASS M-01 graph group drag, relative decimal, axis locks, cancel, undo and untouched sibling tracks');
});

const keys=[{frame:5,fov:115},{frame:50,fov:45}].map(({frame,fov})=>({
  frame,values:[2,1,3,0,0,0,0,1,0,fov,1,0],interpolation:'linear'
}));
await withTimeline(async({page,area,until,read,initial,view,axis,press})=>{
  await view('曲线编辑器');await axis('视场角 °');
  await page.setViewportSize({width:814,height:710});
  await press('a');await press('g');await press('y');await press('5');await press('0');
  const clock=area.locator('.motion-clock');
  assert.match(await clock.textContent(),/范围边界/);
  await press('Enter');
  await until(async()=> (await read()).revision>initial.revision,'镜头极限');
  const readLens=async()=>(await read()).paint.animation.tracks[0].keys.map(k=>k.values[9]);
  assert.deepEqual(await readLens(),[120,50]);
  await page.reload({waitUntil:'domcontentloaded'});await area.waitFor();
  assert.deepEqual(await readLens(),[120,50]);
  console.log('PASS M-01 lens was bounded as one shape, saved and reopened');
},{tracks:[{kind:'camera',target:'view',keys}]});
