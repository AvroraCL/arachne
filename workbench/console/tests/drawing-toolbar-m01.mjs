// node tests/workspace-appearance-integration.mjs --drawing-toolbar-m01
import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkDrawingToolbar({browser,origin,api,id,evidence}){
  const route='/api/projects/'+id,original=await api(route);
  const base={op:'image',documentId:'toolbar'};
  await api(route+'/paint/commands',{revision:original.revision,operations:[
    {...base,action:'create',patch:{width:1024,height:1024,name:'工具栏测试'}},
    {...base,action:'addLayer',layerId:'ink',kind:'pixel'}
  ]});
  const before=await api(route),errors=[];
  const page=await browser.newPage({viewport:{width:1440,height:940}});
  page.setDefaultTimeout(7000);page.on('pageerror',e=>errors.push(e.message));
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=editor.getByLabel('图像文档画布',{exact:true});
  const list=editor.locator('.document-tool-list');
  const visible=()=>list.locator('button:visible').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-label')));
  const dialog=page.getByRole('dialog',{name:'自定义工具栏'});
  const row=name=>dialog.getByRole('group',{name,exact:true});
  const action=name=>dialog.getByRole('button',{name,exact:true}).click();
  const edit=async()=>{
    await editor.getByRole('button',{name:'自定义工具栏'}).click();
    await dialog.waitFor();
  };
  const open=async()=>{
    await page.locator('[data-area-mode=drawing]').click();
    await canvas.waitFor();
  };
  try{
    await page.goto(origin+'/paint.html?project='+id);await open();
    const initial=await visible();
    assert.equal(initial[0],'移动图层');assert.equal(initial.length,19);
    await edit();
    const count=await dialog.getByRole('group').count();
    assert.equal(count,25);
    await row('画笔').dragTo(row('移动图层'),{targetPosition:{x:80,y:3}});
    await action('显示 矩形选区');await action('显示 橡皮擦');
    await page.screenshot({path:path.join(evidence,'toolbar-settings.png')});
    await action('应用');
    const custom=await visible();
    assert.deepEqual(custom.slice(0,3),['画笔','移动图层','椭圆选区']);
    assert.ok(!custom.includes('橡皮擦'));
    assert.equal(await list.locator('[aria-label=椭圆选区]').getAttribute('aria-haspopup'),null);
    await canvas.focus();await page.keyboard.press('e');
    await list.locator('[aria-label=橡皮擦][aria-pressed=true]').waitFor({state:'attached'});
    assert.deepEqual(await visible(),custom);
    await page.reload();await open();assert.deepEqual(await visible(),custom);
    console.log('PASS drag, per-tool visibility, hidden shortcut and reload');
    await edit();await action('恢复默认');await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});assert.deepEqual(await visible(),custom);
    await edit();await action('下移 画笔');
    await dialog.getByLabel('合并相邻的同类工具').uncheck();
    await action('应用');
    assert.equal((await visible()).length,count-2);
    assert.deepEqual((await visible()).slice(0,2),['移动图层','画笔']);
    await edit();await action('恢复默认');
    const eyes=dialog.locator('button[aria-pressed]');
    for(let i=0;i<count;i++)await eyes.nth(i).click();
    await action('应用');assert.deepEqual(await visible(),[]);
    await page.setViewportSize({width:1250,height:600});
    await edit();await action('恢复默认');
    const merge=dialog.getByLabel('合并相邻的同类工具');
    assert.ok(await merge.evaluate(node=>node.parentElement.offsetHeight<34));
    await dialog.getByRole('button',{name:'显示 椭圆选区'}).press('Alt+ArrowDown');
    await page.screenshot({path:path.join(evidence,'toolbar-compact.png')});
    await action('应用');
    assert.deepEqual((await visible()).slice(0,5),['移动图层','矩形选区','套索','椭圆选区','多边形套索']);
    await edit();await action('恢复默认');await action('应用');
    assert.deepEqual(await visible(),initial);
    await list.getByRole('button',{name:'矩形选区'}).click({button:'right'});
    await page.getByRole('menuitem',{name:/椭圆选区/}).click();
    await list.locator('[aria-label=椭圆选区][aria-pressed=true]').waitFor();
    assert.equal((await api(route)).revision,before.revision);
    assert.deepEqual(errors,[]);
    console.log('PASS cancel, ungroup, all hidden, compact reset, flyout and unchanged M-01 revision');
  }finally{await page.close();}
}
