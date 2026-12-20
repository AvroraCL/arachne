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
    assert.deepEqual(errors,[]);
  }catch(error){console.error(errors);await shot('tabs-failure');throw error;}
}
