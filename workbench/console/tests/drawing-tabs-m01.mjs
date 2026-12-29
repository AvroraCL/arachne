// node tests/workspace-appearance-integration.mjs --drawing-tabs-m01
import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkDrawingTabs({browser,origin,api,id,evidence}){
  const route='/api/projects/'+id,original=await api(route);
  const names=['底图','编号','蒙版稿'];
  const operations=names.flatMap((name,i)=>{
    const base={op:'image',documentId:'drawing'+i};
    return [{...base,action:'create',patch:{width:i?1024:2048,height:i===2?512:i?1024:2048,name}},
      {...base,action:'addLayer',layerId:'ink'+i,kind:'pixel',patch:{name:'画层'+i}}];
  });
  operations.push({op:'image',action:'stroke',documentId:'drawing2',layerId:'ink2',target:'pixels',
    stroke:{uv:true,rect:[.2,.45,.8,.55],color:'#ff6333',opacity:1,erase:false}});
  await api(route+'/paint/commands',{revision:original.revision,operations});
  const before=await api(route),errors=[];
  const page=await browser.newPage({viewport:{width:1440,height:940}});
  page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=editor.getByLabel('图像文档画布',{exact:true});
  const tab=name=>editor.getByRole('tab',{name,exact:true});
  const button=name=>editor.getByRole('button',{name,exact:true});
  const open=async()=>{
    await page.locator('[data-area-mode=drawing]').click({timeout:30000});
    await editor.waitFor();
  };
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png')});
  const picker=async name=>{
    await button('图像文档').click();
    await page.getByRole('option',{name,exact:true}).click();
  };
  try{
    await page.goto(origin+'/paint.html?project='+id);await open();
    await tab('底图').click();await canvas.waitFor();
    await button('实际像素').click();
    const width=(await canvas.boundingBox()).width;
    await tab('编号').click();
    assert.ok(await tab('编号').evaluate(el=>document.activeElement===el),'focus must follow the newly selected tab');
    await page.keyboard.press('Alt+Backspace');
    assert.notEqual((await canvas.boundingBox()).width,width);
    await tab('底图').click();
    assert.equal((await canvas.boundingBox()).width,width);
    await tab('底图').dragTo(tab('蒙版稿'),{targetPosition:{x:31,y:10}});
    const labels=()=>editor.getByRole('tab').allTextContents();
    assert.deepEqual(await labels(),['编号','蒙版稿','底图']);
    await shot('tabs-order');
    await tab('蒙版稿').click({button:'middle'});
    await tab('底图').press('Delete');
    await editor.getByRole('tab',{name:'编号',selected:true}).waitFor();
    assert.ok(await tab('编号').evaluate(el=>document.activeElement===el));
    await button('关闭标签 编号').click();await canvas.waitFor({state:'hidden'});
    const boards=page.getByRole('dialog',{name:'画板总览'}),boardButton=name=>boards.getByRole('button',{name,exact:true});
    await button('画板总览').click();
    await boards.locator('canvas').nth(2).waitFor();
    assert.equal(await boardButton('打开画板 蒙版稿').locator('canvas').evaluate(c=>{
      const [r,g,b,a]=c.getContext('2d').getImageData(c.width/2,c.height/2,1,1).data;
      return c.width===2*c.height&&r>g&&g>b&&a===255;
    }),true);
    await shot('board-overview');
    await boardButton('打开画板 编号').click();await canvas.waitFor();
    await picker('底图');await tab('编号').click();
    assert.deepEqual(await labels(),['编号','底图']);
    assert.equal((await api(route)).revision,before.revision);
    await page.waitForTimeout(600);await page.reload();await open();
    await tab('编号').waitFor();
    assert.deepEqual(await labels(),['编号','底图']);
    console.log('PASS tab views, sorting, middle and last close, reopen, unchanged revision, persistence');
    await tab('编号').click();await button('适应画布').click();await button('矩形选区').click();
    const bar=editor.getByRole('toolbar',{name:'选区操作栏'}),box=await canvas.boundingBox();
    const act=name=>bar.getByRole('button',{name,exact:true});
    await page.mouse.move(box.x+box.width*.2,box.y+box.height*.23);await page.mouse.down();
    await page.mouse.move(box.x+box.width*.68,box.y+box.height*.61,{steps:5});await page.mouse.up();
    await bar.waitFor();await shot('selection-actions');
    const place=await bar.boundingBox();
    assert.ok(place.y>=box.y+box.height*.61);
    await canvas.focus();await page.keyboard.down('Space');
    await bar.waitFor({state:'hidden'});
    await page.mouse.move(box.x+120,box.y+133);await page.mouse.down();
    await page.mouse.move(box.x+150,box.y+133,{steps:5});await page.mouse.up();
    await page.keyboard.up('Space');await bar.waitFor();
    assert.ok(Math.abs((await bar.boundingBox()).x-place.x-30)<2);
    await act('反选').click();
    const feather=bar.locator('.workspace-range-field');
    await feather.dblclick();
    const input=feather.getByLabel('输入数值',{exact:true});
    await input.fill('9');await input.press('Enter');
    assert.equal(await editor.locator('input[aria-label=选区羽化]').inputValue(),'9');
    await act('填充').click();
    async function verifyLayer(check){
      for(let i=0;i<80;i++){
        const layer=(await api(route)).paint.imageDocuments.drawing1.layers[0];
        if(check(layer))return layer;
        await page.waitForTimeout(100);
      }
      throw Error('Not saved '+check+' '+await page.locator('#status').textContent());
    }
    const layer=await verifyLayer(l=>l.strokes?.length===1);
    assert.equal(layer.strokes[0].feather,9);
    assert.ok(layer.strokes[0].regions);
    async function checkTabKeys(){
      const revision=(await api(route)).revision,commands=[];
      const observe=req=>{if(req.url().endsWith('/paint/commands'))commands.push(req.postDataJSON().operations);};
      page.on('request',observe);
      await tab('编号').click();
      for(const key of ['Backspace','Alt+Backspace','Control+Backspace','Alt+Delete'])await page.keyboard.press(key);
      assert.ok(await tab('编号').evaluate(el=>document.activeElement===el));
      assert.ok(await bar.isVisible());
      assert.equal((await api(route)).revision,revision);
      assert.deepEqual(commands,[]);
      page.off('request',observe);
    }
    await checkTabKeys();
    await act('创建蒙版').click();
    const result=await verifyLayer(l=>l.maskStrokes?.length===1);
    assert.equal(result.maskStrokes[0].feather,9);
    assert.deepEqual(result.maskStrokes[0].regions,layer.strokes[0].regions);
    await bar.waitFor();
    await checkTabKeys();
    await act('蒙版隐藏').click();
    const masked=await verifyLayer(l=>l.maskStrokes?.length===2);
    assert.equal(masked.maskStrokes[1].value,0);
    assert.equal(masked.maskStrokes[1].feather,9);
    assert.deepEqual(masked.maskStrokes[1].regions,layer.strokes[0].regions);
    await bar.waitFor();
    await act('关闭选区操作栏').click();await bar.waitFor({state:'hidden'});
    await button('画布视图').click();
    await editor.getByLabel('显示选区操作栏',{exact:true}).check();
    await page.keyboard.press('Escape');await bar.waitFor();
    await canvas.focus();await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+'+d');
    await bar.waitFor({state:'hidden'});
    console.log('PASS contextual invert, feathered fill, matching mask, hide and restore');
    await button('画板总览').click();
    await boardButton('重命名 蒙版稿').click();
    const nameInput=boards.getByLabel('画板名称');
    await nameInput.fill('横版稿');await nameInput.press('Enter');await boards.waitFor({state:'hidden'});
    await editor.getByRole('tab',{name:'编号',selected:true}).waitFor();
    await button('画板总览').click();await boardButton('复制 横版稿').click();
    await boards.waitFor({state:'hidden'});
    const documents=(await api(route)).paint.imageDocuments;
    assert.equal(documents.drawing2.name,'横版稿');
    const copied=Object.entries(documents).find(([id])=>!id.startsWith('drawing'));
    assert.equal(copied[1].height,512);
    await editor.getByRole('tab',{name:copied[1].name,selected:true}).waitFor();
    console.log('PASS board thumbnail geometry, saved color, reopen, rename and duplicate');
    await checkFreeLayout({page,editor,button,canvas,boards,boardButton,shot,open,api,route});
    assert.deepEqual(errors,[]);
  }catch(error){console.error(errors);await shot('tabs-failure');throw error;}
}

async function checkFreeLayout({page,editor,button,canvas,boards,boardButton,shot,open,api,route}){
  const before=await api(route),target=boardButton('打开画板 横版稿'),other=boardButton('打开画板 编号');
  const area=boards.locator('.board-grid');
  const point=async item=>{
    const {x,y,width,height}=await item.boundingBox();
    return [x+width/2,y+height/2];
  };
  const near=(a,b,label)=>assert.ok(a.every((v,i)=>Math.abs(v-b[i])<1),label+' '+a+' vs '+b);
  async function drag([x,y],dx,dy,button='left',cancel=false){
    await page.mouse.move(x,y);await page.mouse.down({button});
    await page.mouse.move(x+dx,y+dy,{steps:6});
    if(cancel)await page.keyboard.press('Escape');
    await page.mouse.up({button});
  }
  const key=async key=>{await canvas.focus();await page.keyboard.press(key);};
  await button('画板总览').click();
  const base=boardButton('打开画板 底图');
  await base.locator('canvas[width="256"]').waitFor();
  await boardButton('自由布局').click();
  await base.locator('canvas[width="512"]').waitFor();
  await target.locator('canvas').waitFor();
  const edge=await area.boundingBox(),blank=[edge.x+11,edge.y+12];
  const initial=await point(target);
  await drag(blank,95,77);
  near(await point(target),[initial[0]+95,initial[1]+77],'background pans all');
  await page.keyboard.press('Home');
  near(await point(target),initial,'home');
  await target.click();
  await page.keyboard.press('Shift+ArrowLeft');
  near(await point(target),[initial[0]-10,initial[1]],'shift nudge');
  await page.keyboard.press('Control+z');
  near(await point(target),initial,'keyboard undo');
  const pos=await point(target),fixed=await point(other);
  const box=await target.boundingBox();
  assert.ok(Math.abs(box.width/box.height-2)<.01);
  await drag(pos,-54,31);
  near(await point(target),[pos[0]-54,pos[1]+31],'move one');
  near(await point(other),fixed,'other unchanged');
  await boardButton('撤销排布').click();near(await point(target),pos,'undo');
  await boardButton('重做排布').click();
  const moved=await point(target);
  await drag(moved,72,14,'left',true);near(await point(target),moved,'escape');
  await page.mouse.move(...moved);
  await page.mouse.wheel(0,-130);
  await page.waitForFunction(w=>document.querySelector('.board-free [aria-pressed=true][aria-current]').getBoundingClientRect().width>w+10,box.width);
  near(await point(target),moved,'wheel anchor');
  await drag(moved,44,-46,'middle');
  const afterPan=await point(target);
  near(afterPan,[moved[0]+44,moved[1]-46],'middle pan');
  await shot('board-layout');
  await target.dblclick();await boards.waitFor({state:'hidden'});
  await editor.getByRole('tab',{name:'横版稿',exact:true,selected:true}).waitFor();
  await page.keyboard.press('Shift+Home');await boards.waitFor();
  near(await point(target),afterPan,'return to layout');
  await page.waitForTimeout(700);await page.reload();await open();
  await button('画板总览').click();await boardButton('自动排列').waitFor();
  near(await point(target),afterPan,'saved pose');
  await boardButton('定位画板').click();
  await page.getByRole('option',{name:'编号',exact:true}).click();
  assert.equal(await other.getAttribute('aria-pressed'),'true');
  await boardButton('定位画板').click();
  await page.getByRole('option',{name:'横版稿',exact:true}).click();
  await page.keyboard.press('f');
  const middle=await point(area),centre=await point(target);
  assert.ok(Math.abs(middle[0]-centre[0])<1&&Math.abs(middle[1]-centre[1])<42);
  await page.keyboard.press('Home');
  await boardButton('自动排列').click();
  await boardButton('网格').click();await target.click();await boards.waitFor({state:'hidden'});
  await button('适应画布').click();
  const origin=await point(canvas);
  await drag(origin,225,-121,'middle');
  await key('Home');near(await point(canvas),origin,'reset drawing view');
  assert.equal((await api(route)).revision,before.revision);
  console.log('PASS M-01 free boards, drag/undo/cancel, zoom anchor, pan, double-click, Home, reload and unchanged revision');
}
