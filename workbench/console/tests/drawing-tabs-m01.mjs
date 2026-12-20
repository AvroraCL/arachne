// node tests/workspace-appearance-integration.mjs --drawing-tabs-m01
import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkDrawingTabs({browser,origin,api,id,evidence}){
  const route='/api/projects/'+id,original=await api(route);
  const names=['底图','编号','蒙版稿'];
  const operations=names.flatMap((name,i)=>{
    const base={op:'image',documentId:'drawing'+i};
    return [{...base,action:'create',patch:{width:1024,height:1024,name}},
      {...base,action:'addLayer',layerId:'ink'+i,kind:'pixel',patch:{name:'画层'+i}}];
  });
  await api(route+'/paint/commands',{revision:original.revision,operations});
  const before=await api(route),errors=[];
  const page=await browser.newPage({viewport:{width:1440,height:940}});
  page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=editor.getByLabel('图像文档画布',{exact:true});
  const tab=name=>editor.getByRole('tab',{name,exact:true});
  const button=name=>editor.getByRole('button',{name,exact:true});
  const open=async()=>{
    await page.locator('[data-area-mode=drawing]').click();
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
    assert.notEqual((await canvas.boundingBox()).width,width);
    await tab('底图').click();
    assert.equal((await canvas.boundingBox()).width,width);
    await tab('底图').dragTo(tab('蒙版稿'),{targetPosition:{x:31,y:10}});
    const labels=()=>editor.getByRole('tab').allTextContents();
    assert.deepEqual(await labels(),['编号','蒙版稿','底图']);
    await shot('tabs-order');
    await tab('蒙版稿').click({button:'middle'});
    await button('关闭标签 底图').click();
    await editor.getByRole('tab',{name:'编号',selected:true}).waitFor();
    await button('关闭标签 编号').click();await canvas.waitFor({state:'hidden'});
    await picker('编号');await canvas.waitFor();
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
    await act('创建蒙版').click();
    const result=await verifyLayer(l=>l.maskStrokes?.length===1);
    assert.equal(result.maskStrokes[0].feather,9);
    assert.deepEqual(result.maskStrokes[0].regions,layer.strokes[0].regions);
    await bar.waitFor();assert.equal(await act('创建蒙版').isDisabled(),true);
    await act('关闭选区操作栏').click();await bar.waitFor({state:'hidden'});
    await button('画布视图').click();
    await editor.getByLabel('显示选区操作栏',{exact:true}).check();
    await page.keyboard.press('Escape');await bar.waitFor();
    await canvas.focus();await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+'+d');
    await bar.waitFor({state:'hidden'});
    console.log('PASS contextual invert, feathered fill, matching mask, hide and restore');
    assert.deepEqual(errors,[]);
  }catch(error){console.error(errors);await shot('tabs-failure');throw error;}
}
