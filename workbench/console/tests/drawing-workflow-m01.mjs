// node tests/workspace-appearance-integration.mjs --drawing-workflow-m01
import assert from 'node:assert/strict';
import path from 'node:path';
import {importProjectFile} from '../release-support/windows/project-file.mjs';

export async function checkDrawingWorkflow({browser,origin,api,id,evidence,data}){
  const route='/api/projects/'+id,original=await api(route);
  const op=(action,args)=>({op:'image',action,documentId:'doc',...args});
  await api(route+'/paint/commands',{revision:original.revision,operations:[
    op('create',{patch:{width:4096,height:4096}}),
    ...['bottom','top'].flatMap((layerId,i)=>[
      op('addLayer',{layerId,kind:'pixel',patch:{name:i?'上层':'下层'}}),
      op('stroke',{layerId,target:'pixels',stroke:{uv:true,rect:[.25,.25,.6,.6],opacity:1,color:i?'#2277dd':'#000000',erase:false}})
    ])
  ]});
  const page=await browser.newPage({viewport:{width:1440,height:940}}),errors=[];
  page.setDefaultTimeout(8500);page.on('pageerror',e=>errors.push(e.message));
  const mod=process.platform==='darwin'?'Meta':'Control';
  const ed=page.locator('.editor-area[data-editor=image]:visible').first(),cv=ed.getByLabel('图像文档画布',{exact:true});
  const ctl=n=>ed.getByRole('button',{name:n,exact:true});
  const eye=n=>page.locator('[data-flow="image.visibility.'+n+'"]');
  const menu=n=>page.getByRole('menuitem',{name:n,exact:true});
  const layers=async()=>(await api(route)).paint.imageDocuments.doc.layers;
  async function waitFor(test){
    for(let i=0;i<60;i++){
      const items=await layers();if(test(items))return items;
      await page.waitForTimeout(120);
    }
    throw Error('Not saved: '+test+' '+await page.locator('#status').textContent());
  }
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png'),animations:'disabled'});
  const select=name=>page.locator('[data-flow="image.select.'+name+'"]');
  const writes=[];
  page.on('request',request=>{
    if(request.url().endsWith('/paint/commands'))writes.push(request.postDataJSON().operations);
  });
  async function delayProbe(match){
    const pattern='**/image-layout-probe';
    let release;
    const held=new Promise(resolve=>{release=resolve;});
    const arrived=page.waitForRequest(request=>request.url().endsWith('/image-layout-probe')&&match(request.postDataJSON()));
    const block=async route=>{
      if(match(route.request().postDataJSON()))await held;
      await route.continue().catch(error=>{if(!/already handled/i.test(error.message))throw error;});
    };
    await page.route(pattern,block);
    return {arrived,async resume(){
      release();
      await page.unroute(pattern,block);
    }};
  }
  try{
    await page.goto(origin+'/paint.html?project='+id);await page.locator('[data-area-mode=drawing]').click({timeout:35000});
    await cv.waitFor();await select('bottom').click();
    await ctl('画笔').click();
    const before=await api(route);
    const bounds=await delayProbe(req=>req.layerIds.length);
    await cv.press(mod+'+t');
    try{
      await bounds.arrived;
      await page.locator('.status-hints [aria-label="Esc 取消等待"]').waitFor();
      await shot('drawing-transform-waiting');
      assert.equal(await ed.locator('.document-current-tool').textContent(),'读取边界…');
      assert.deepEqual(await ed.locator('.editor-shortcut-item:visible').allTextContents(),['Esc取消等待']);
      await page.keyboard.press('ArrowRight');await page.keyboard.press('Escape');
      const brush=ed.getByRole('button',{name:'画笔',exact:true,pressed:true});
      await brush.waitFor();
      await cv.press(mod+'+t');await ctl('取消变换').click();await brush.waitFor();
      await cv.press(mod+'+t');await page.evaluate(()=>window.dispatchEvent(new Event('blur')));await brush.waitFor();
      await cv.press(mod+'+t');await select('top').click();await brush.waitFor();
      await cv.press('Enter');
      assert.equal(await select('top').getAttribute('aria-pressed'),'true');
    }finally{await bounds.resume();}
    assert.deepEqual(writes,[],'an arrow during a pending transform must not be committed as a standalone nudge');
    await ed.getByRole('button',{name:'画笔',exact:true,pressed:true}).waitFor();
    assert.equal((await api(route)).revision,before.revision);
    console.log('PASS M-01 cancel while waiting for transform bounds returns to the brush without committing');
    await ctl('移动图层').click();
    await cv.click({button:'right'});
    await menu('下层').waitFor();
    assert.deepEqual(await page.getByRole('menuitem').allInnerTexts(),['上层','下层']);
    await menu('下层').click();
    await page.locator('[data-flow="image.select.bottom"][aria-pressed=true]').waitFor();
    console.log('PASS stacked native hit test');
    const board=await cv.boundingBox();
    await page.mouse.click(board.x+.8*board.width,board.y+.8*board.height);
    await page.locator('[data-image-layer-id][data-active]').waitFor({state:'hidden'});
    const pick=await delayProbe(req=>req.point&&!req.allHits);
    try{
      const x=board.x+.45*board.width,y=board.y+.45*board.height;
      await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+42,y+31);await page.mouse.up();
      await pick.arrived;
      await select('bottom').click();
    }finally{await pick.resume();}
    const response=await (await pick.arrived).response();
    await response?.finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.deepEqual(writes,[],'a delayed hit must not drag another layer after selecting a new target');
    assert.equal(await select('bottom').getAttribute('aria-pressed'),'true');
    assert.equal((await api(route)).revision,before.revision);
    console.log('PASS M-01 selecting a layer cancels a delayed move on another layer');
    await cv.press(mod+'+a');
    const transforming=ed.locator('.area-selection-overlay[data-transforming]');
    for(const change of [()=>select('top').click(),()=>ctl('画笔').click(),
      ()=>page.evaluate(()=>window.dispatchEvent(new Event('blur')))]){
      await cv.press(mod+'+t');await transforming.waitFor();
      await page.keyboard.press('Shift+ArrowRight');
      await change();await transforming.waitFor({state:'hidden'});
      await cv.press('Enter');
    }
    async function blockedSelectionTransform(reason){
      const count=writes.length,rev=(await api(route)).revision;
      assert.ok(await ctl('变换选区内容').isDisabled());
      await cv.press(mod+'+t');await cv.press('Enter');
      assert.ok(!await transforming.isVisible());
      assert.ok(await ed.locator('.area-selection-overlay').isVisible());
      await page.getByText(reason).filter({visible:true}).first().waitFor();
      assert.equal(writes.length,count);assert.equal((await api(route)).revision,rev);
    }
    await cv.press(mod+'+t');await transforming.waitFor();
    await page.keyboard.press('Shift+ArrowRight');
    await select('top').press(mod+'+a');
    assert.equal(await page.locator('.document-layer-row[data-selected]').count(),2);
    await transforming.waitFor({state:'hidden'});await cv.press('Enter');
    await blockedSelectionTransform(/只选择一个图层/);await shot('drawing-selection-multiple');
    await select('top').click();
    assert.ok(await ctl('变换选区内容').isEnabled());
    await cv.press(mod+'+d');
    assert.equal((await api(route)).revision,before.revision);
    assert.deepEqual(writes,[]);
    console.log('PASS M-01 switching layer, tool or focus cancels the selection transform before Enter');
    await select('bottom').click();await ctl('移动图层').click();
    const auto=ed.getByLabel('自动选择',{exact:true});
    await auto.uncheck();await cv.click();
    assert.ok(await page.locator('[data-flow="image.select.bottom"][aria-pressed=true]').count());
    await auto.check();await ed.getByLabel('显示变换控件').check();
    await ed.locator('.document-layout-handles [data-layout-handle=se]').waitFor();
    await cv.hover({position:{x:260,y:260}});
    await ed.locator('.layout-hover[points]').waitFor({state:'attached'});
    await ctl('画笔').click();await cv.focus();await page.keyboard.press(mod+'+t');
    await ctl('参考点 左中').click();
    await cv.click({button:'right',force:true});await menu('水平翻转').click();
    const grid=ed.locator('.layout-pivot-grid');
    assert.ok(await grid.evaluate(el=>Array.from(el.children).every(b=>b.offsetHeight===8)));
    await page.waitForTimeout(500);
    await shot('drawing-transform');await ctl('应用').click();
    const flipped=await waitFor(rows=>rows[0].strokes.length===2);
    const mirror=flipped[0].strokes[1].transformUV;
    assert.deepEqual(mirror.scale,[-1,1]);assert.equal(mirror.pivot[0],.25);
    await ed.getByRole('button',{name:'画笔',exact:true,pressed:true}).waitFor();
    await cv.focus();await page.keyboard.press(mod+'+z');
    await waitFor(rows=>rows[0].strokes.length===1);
    console.log('PASS brush shortcut, reference, flip, undo');
    const solo=async()=>eye('bottom').click({modifiers:['Alt']});
    await solo();await waitFor(rows=>rows[0].visible&&!rows[1].visible);
    await solo();await waitFor(rows=>rows.every(l=>l.visible));
    // The API can show a saved revision before the client has restored the eye controls.
    await page.locator('[data-flow="image.visibility.top"][aria-label="隐藏 上层"]:enabled').waitFor();
    const a=await eye('top').boundingBox(),b=await eye('bottom').boundingBox();
    const sweepRevision=(await api(route)).revision,writeCount=writes.length;
    const preview=page.locator('[data-eye-preview]'),hint=page.getByText('松开隐藏图层，Esc 取消',{exact:true});
    async function interruptEyes(key,sweep=true){
      await page.mouse.move(a.x+10,a.y+12);await page.mouse.down();
      if(sweep){
        await page.mouse.move(b.x+10,b.y+12,{steps:5});
        assert.equal(await preview.count(),2);assert.ok(await hint.isVisible());
        if(key==='Escape')await shot('drawing-visibility-preview');
      }
      if(key)await page.keyboard.press(key);
      else await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
      assert.equal(await preview.count(),0);assert.ok(!await hint.isVisible());
      await page.mouse.up();
      assert.equal((await api(route)).revision,sweepRevision);
      assert.equal(writes.length,writeCount);
    }
    await interruptEyes('Escape');
    await interruptEyes('Escape',false);
    await interruptEyes(mod+'+z');
    await interruptEyes('Delete');
    await interruptEyes(null);
    await page.mouse.move(a.x+10,a.y+12);await page.mouse.down();
    await page.mouse.move(b.x+10,b.y+12,{steps:5});await page.mouse.up();
    await waitFor(rows=>rows.every(l=>!l.visible));
    await cv.focus();await page.keyboard.press(mod+'+z');
    await waitFor(rows=>rows.every(l=>l.visible));
    console.log('PASS isolate, restore, sweep and one-step undo');
    await page.locator('[data-flow="image.select.bottom"]').click({button:'right'});
    await menu('颜色标签').click();await menu('橙色').click();
    await waitFor(rows=>rows[0].colorTag==='orange');
    await page.getByRole('button',{name:'图层缩略图大小'}).click();await menu('大缩略图').click();
    await page.getByRole('button',{name:'锁定位置',exact:true}).click();
    await waitFor(rows=>rows[0].positionLocked);
    await page.reload();await page.locator('[data-area-mode=drawing]').click();
    await eye('bottom').waitFor();
    assert.equal(await page.locator('.document-layer-row .document-layer-thumb').first().evaluate(el=>el.offsetWidth),46);
    assert.ok((await layers())[0].positionLocked);
    await select('bottom').click();await cv.press(mod+'+a');
    await blockedSelectionTransform(/图层位置已锁定/);await cv.press(mod+'+d');
    console.log('PASS position lock, multi-selection transform guards, color tag, large thumbnails and reload');
    await ctl('矩形选区').click({button:'right'});
    await menu('椭圆选区').click();
    await ed.getByRole('button',{name:'椭圆选区',exact:true,pressed:true}).waitFor();
    const rect=await ctl('套索').boundingBox();
    await page.mouse.move(rect.x+12,rect.y+12);await page.mouse.down();
    await menu('多边形套索').waitFor();await page.mouse.up();
    await menu('多边形套索').click();
    await ctl('画笔').click();await cv.click({button:'right'});
    const panel=page.getByRole('dialog',{name:'快捷笔刷'});
    await panel.getByLabel('搜索笔刷').fill('柔');
    await panel.getByRole('button',{name:'收藏 柔笔'}).click();
    await panel.getByText('柔笔',{exact:true}).click();await page.keyboard.press('Escape');
    await cv.click({button:'right'});await panel.getByText('最近',{exact:true}).click();
    await panel.getByText('柔笔',{exact:true}).waitFor();
    await panel.getByText('收藏',{exact:true}).click();
    await panel.getByText('柔笔',{exact:true}).waitFor();
    await panel.getByText('全部',{exact:true}).click();
    assert.ok(await panel.locator('canvas').count()>=3);
    await shot('drawing-brushes');
    console.log('PASS flyouts, long press, brush search, favorites, recent and previews');
    await page.keyboard.press('Escape');
    await page.locator('[data-flow="image.select.top"]').click();
    await cv.focus();await page.keyboard.press(mod+'+t');
    await ctl('参考点 中心').waitFor();
    const pivot=await ed.locator('.layout-reference').boundingBox();
    const x=pivot.x+pivot.width/2,y=pivot.y+pivot.height/2;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+17,y-25,{steps:3});await page.mouse.up();
    assert.equal(Math.round((await ed.locator('.layout-reference').boundingBox()).x-pivot.x),17);
    await ctl('参考点 中心').click();
    const outline=await ed.locator('.document-layout-outline').boundingBox();
    await page.mouse.move(outline.x+outline.width+9,outline.y+outline.height/2);
    await page.mouse.down();await page.mouse.move(outline.x+outline.width+9,outline.y+outline.height,{steps:5});await page.mouse.up();
    assert.ok(Math.abs(Number(await ed.locator('.document-layout-options input[aria-label=旋转]').inputValue()))>15);
    await page.keyboard.press('Escape');await cv.focus();await page.keyboard.press(mod+'+t');
    await ctl('参考点 中心').waitFor();await cv.click({button:'right',force:true});
    await menu('应用并转为内嵌对象后变形').click();await menu('透视').click();
    await ctl('取消变形').waitFor();
    assert.equal(await ed.locator('.document-warp-options select[aria-label=变形方式]').inputValue(),'perspective');
    await ctl('取消变形').click();
    console.log('PASS manual selection, hover, handles, outside rotation and embedded perspective');
    const fileMenu=page.locator('.paint-menu').filter({has:page.locator('#create-paint-backup')}).locator('summary').first();
    await fileMenu.click();
    const downloading=page.waitForEvent('download',{timeout:60000});
    await page.locator('#create-paint-backup').click();
    const archive=path.join(data,'M01-drawing.arcd');
    await (await downloading).saveAs(archive);
    const restored=await importProjectFile(archive,origin);
    const restoredDoc=await api('/api/projects/'+restored);
    assert.deepEqual(restoredDoc.paint.imageDocuments,(await api(route)).paint.imageDocuments);
    console.log('PASS M-01 .arcd drawing round trip');
    const ops=[op('groupLayers',{layerId:'folder',layerIds:['top']})];
    const current=await api(route);
    await api(route+'/paint/commands',{revision:current.revision,operations:ops});
    await page.reload();await page.locator('[data-area-mode=drawing]').click();
    await ctl('移动图层').click();
    await ctl('自动选择目标').click();
    await page.locator('.custom-select-option:visible').getByText('组',{exact:true}).first().click();
    await cv.click();
    await page.locator('[data-image-layer-id=folder][data-active]').waitFor();
    console.log('PASS select group on canvas');
    assert.deepEqual(errors,[]);
  }catch(e){await shot('drawing-failure');console.error(errors);throw e;}
}
