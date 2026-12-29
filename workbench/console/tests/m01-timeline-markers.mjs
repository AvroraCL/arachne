import assert from 'node:assert/strict';
import {withTimeline} from './timeline-browser.mjs';

const markers=[{frame:1,name:'广角镜头向驾驶室连续推进'},{frame:4,name:'近景'},{frame:12,name:'前桥'},{frame:14,name:'车顶'},{frame:39,name:'左后轮复位'},{frame:98,name:'结尾'}];
await withTimeline(async({page,until,area,sheet,view,press,read,focus,initial})=>{
  page.setDefaultTimeout(6500);
  await page.setViewportSize({width:1570,height:920});
  const mod=process.platform==='darwin'?'Meta':'Control';
  const lane=area.locator('.motion-markers'),clock=area.locator('.motion-clock');
  const now=area.locator('[data-flow="timeline.frame"]');
  const mark=n=>lane.locator('button[data-frame="'+n+'"]');
  const selected=()=>lane.locator('[aria-pressed=true]').evaluateAll(nodes=>nodes.map(n=>+n.dataset.frame));
  const item=name=>page.getByRole('menuitem',{name,exact:true});
  const assertNames=async expected=>{
    await until(async()=>JSON.stringify(await selected())===JSON.stringify(expected),'选中标记 '+expected);
  };
  const verify=async(fn,label)=>{
    await until(async()=>fn((await read()).paint.animation.markers),label);
    await until(async()=>!(await clock.innerText()).includes('正在保存'),label+' 写入完成');
    assert.deepEqual((await read()).paint.animation.tracks,initial.paint.animation.tracks);
  };
  const capture=async name=>{
    if(process.env.ARACHNE_TIMELINE_PROOFS)
      await area.screenshot({path:process.env.ARACHNE_TIMELINE_PROOFS+'/markers-'+name+'.png'});
  };
  await focus();await mark(12).waitFor();
  for(const name of ['摄影表','曲线编辑器']){
    if(name==='曲线编辑器')await view(name);
    const spans=await lane.locator('button').evaluateAll(items=>items.map(el=>{
      const b=el.getBoundingClientRect();return [b.left,b.right];
    }));
    assert.equal(spans.length,markers.length);
    for(let i=1;i<spans.length;i++)assert.ok(spans[i-1][1]<=spans[i][0]&&spans[i][1]>spans[i][0]);
  }
  await mark(12).click();assert.equal(await now.inputValue(),'12');
  await mark(39).click({modifiers:['Shift']});await assertNames([12,39]);
  for(const [shortcut,count] of [['Shift+k',2],['Alt+k',3]]){
    await focus();await press('Alt+a');await press(shortcut);await press('g');
    assert.match(await clock.innerText(),new RegExp('移动\\s+'+count+' 项'));await press('Escape');
  }
  assert.equal((await read()).revision,initial.revision);
  console.log('PASS adjacent labels, graph marker columns and interval selection');

  const dialog=page.locator('.motion-rename-marker[open]'),input=dialog.locator('input');
  await mark(4).dblclick();await input.fill(' ');await press('Enter');
  assert.match(await dialog.getByRole('alert').innerText(),/请输入/);await press('Escape');
  await dialog.waitFor({state:'hidden'});await press('F2');await input.fill('前缘');await press('Enter');
  await verify(m=>m.find(x=>x.frame===4)?.name==='前缘','双击和 F2');
  await focus();await press('ArrowRight');
  const value=page.locator('input[data-flow="motion.object.0"]:visible').first();
  await value.dblclick();
  const edit=page.locator('.workspace-range-editor:visible');
  await edit.fill('5.5');await edit.press('Enter');await focus();await press('m');
  await verify(m=>m.length===7&&m.some(x=>x.frame===5),'添加标记');
  assert.equal(await value.inputValue(),'5.5','adding a marker must not discard a pending position');
  await mark(5).waitFor();const added=(await read()).revision;
  await press('m');await assertNames([5]);
  assert.equal((await read()).revision,added);
  const shot=initial.paint.renderBookmarks[0];
  await mark(12).click({button:'right'});await item('绑定机位').hover();await item(shot.name).click();
  await verify(m=>m.find(x=>x.frame===12)?.bookmark===shot.id,'绑定机位');
  await lane.locator('.cut[data-frame="12"]').waitFor();
  const bound=(await read()).paint.animation.markers.find(m=>m.frame===12);
  assert.equal(bound.name,'前桥');assert.ok(bound.camera);
  console.log('PASS marker validation, add without duplicates and direct binding to an existing M-01 shot');

  await mark(12).click();await mark(14).click({modifiers:['Shift']});
  await press('Shift+d');await press('6');await capture('copy');
  assert.match(await clock.innerText(),/复制标记.*\+6/);await press('Enter');
  await verify(m=>m.length===9&&m.some(x=>x.frame===18),'复制标记');await assertNames([18,20]);
  assert.deepEqual((await read()).paint.animation.markers.find(m=>m.frame===18),{...bound,frame:18});
  await mark(18).hover();await press('g');await press('-');await press('2');await press('Enter');
  await verify(m=>m.some(x=>x.frame===16),'同组标记移到上一标记位置');await assertNames([16,18]);
  const before=(await read()).revision;
  await mark(16).hover();await press('g');await press('-');await press('2');await press('Enter');
  assert.match(await clock.innerText(),/14 帧已有标记/);
  await press('Escape');await assertNames([16,18]);
  const drag=async(n,delta)=>{
    const a=await mark(n).boundingBox(),b=await mark(39).boundingBox();
    const start=a.x+a.width/2,y=a.y+a.height/2;
    await page.mouse.move(start,y);await page.mouse.down();
    await page.mouse.move(start+delta*(b.x+7-start)/(39-n),y,{steps:6});
  };
  await drag(16,7);await press('Escape');await page.mouse.up();await assertNames([16,18]);
  await drag(16,7);await page.mouse.down({button:'right'});await page.mouse.up({button:'right'});
  await page.mouse.up();
  assert.equal(await page.getByRole('menu',{name:'时间标记操作'}).count(),0);
  await assertNames([16,18]);
  assert.equal((await read()).revision,before);
  await drag(16,7);await page.mouse.up();
  await verify(m=>m.some(x=>x.frame===23),'标记拖动');await assertNames([23,25]);
  assert.deepEqual((await read()).paint.animation.markers.find(m=>m.frame===23),{...bound,frame:23});
  await mark(23).hover();await press('x');await item('删除所选标记').waitFor();await press('Escape');
  await mark(23).hover();await press('Delete');
  await verify(m=>m.length===7&&!m.some(x=>x.frame===23||x.frame===25),'只删标记');
  await focus();await press(mod+'+z');
  await verify(m=>m.length===9&&m.some(x=>x.frame===23&&x.bookmark===shot.id),'撤销删除标记');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=animation]:enabled').click({timeout:45000});
  await mark(23).waitFor();await capture('restored');
  assert.equal(await lane.locator('button.cut').count(),2);
  console.log('PASS marker group move, duplicate, collision, cancellation, Delete, undo and reload preserve keys and cuts');
},{markers});
