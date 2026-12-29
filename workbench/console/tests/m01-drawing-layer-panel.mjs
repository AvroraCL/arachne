import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data,until})=>{
  const url=base+'/api/projects/'+project,headers={Origin:base,'Content-Type':'application/json'};
  const read=async()=> (await fetch(url)).json();
  const boards=['first','second'];
  function fixture(documentId){
    const op=(action,args)=>({op:'image',action,documentId,...args});
    return [
      op('create',{patch:{name:documentId==='first'?'原画板':'副画板',width:512,height:512,bitDepth:16}}),
      op('addLayer',{layerId:'ink',kind:'pixel',patch:{name:'蒙版图层'}}),
      op('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.44,.44,.56,.56],opacity:.5,color:'#3366cc',erase:false}}),
      op('createMask',{layerId:'ink',reveal:true,rect:[.44,.44,.5,.56]}),
      op('addLayer',{layerId:'line',kind:'pixel',patch:{name:'前景轮廓'}}),
      op('groupLayers',{layerId:'inner',layerIds:['ink','line']}),
      op('groupLayers',{layerId:'folder',layerIds:['inner']}),
      op('addLayer',{layerId:'free',kind:'pixel',patch:{name:'背景图层'}})
    ];
  }
  const seed=await fetch(url+'/paint/commands',{method:'POST',headers,
    body:JSON.stringify({revision:(await read()).revision,operations:boards.flatMap(fixture)})});
  assert.equal(seed.status,200,seed.ok?'':await seed.text());
  const initial=await read(),mod=process.platform==='darwin'?'Meta':'Control';
  const shot=name=>page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,name+'.png')});
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=ed.getByLabel('图像文档画布',{exact:true});
  const tab=name=>ed.getByRole('tab',{name,exact:true});
  const row=id=>page.locator('[data-image-layer-id="'+id+'"]');
  const select=id=>row(id).locator('.document-layer-select');
  const mask=row('ink').locator('.document-layer-mask');
  const input=page.locator('input.document-layer-rename');
  const fold=id=>row(id).locator('.document-group-disclosure');
  const layer=(doc,id,board='first')=>doc.paint.imageDocuments[board].layers.find(item=>item.id===id);
  await tab('原画板').click();
  await select('free').click();
  await fold('folder').click();
  assert.ok(await mask.isHidden());
  await tab('副画板').click();
  assert.equal(await fold('folder').getAttribute('aria-expanded'),'true');
  assert.ok(await mask.isVisible());
  await fold('inner').click();
  await tab('原画板').click();
  assert.equal(await fold('folder').getAttribute('aria-expanded'),'false');
  await fold('folder').click();
  assert.ok(await mask.isVisible());
  await page.reload();await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  await tab('副画板').click();
  assert.equal(await fold('inner').getAttribute('aria-expanded'),'false');
  await shot('drawing-layer-folds');
  await tab('原画板').click();
  assert.ok(await mask.isVisible());
  assert.equal((await read()).revision,initial.revision);
  console.log('PASS M-01 nested layer groups with identical IDs keep independent collapse states after switching and reload');

  const changed=revision=>until(async()=>{const doc=await read();return doc.revision===revision+1&&doc;},'图层更新');
  const remove=page.getByRole('dialog',{name:'删除图层蒙版',exact:true});
  const trash=page.locator('.document-layer-actions').getByRole('button',{name:'删除图层蒙版',exact:true});
  await select('ink').click();await canvas.press(mod+'+a');
  await select('ink').click();await page.keyboard.press('Delete');
  await page.getByText('有像素选区，未删除图层',{exact:true}).waitFor({timeout:3500});
  await mask.click();await page.keyboard.press('Delete');
  await page.getByText('有像素选区，未删除蒙版',{exact:true}).waitFor({timeout:3500});
  await trash.click();assert.ok(await remove.isHidden());
  await canvas.press(mod+'+d');
  await mask.click();
  await page.keyboard.press('Delete');
  await remove.waitFor();
  await shot('drawing-mask-delete');
  await page.keyboard.press('Escape');await remove.waitFor({state:'hidden'});
  assert.equal((await read()).revision,initial.revision);
  await trash.click();await remove.waitFor();
  await remove.getByRole('button',{name:'取消'}).click();
  await mask.click({modifiers:['Shift']});
  const disabled=await changed(initial.revision);
  assert.equal(layer(disabled,'ink').maskEnabled,false);
  await row('ink').locator('.document-layer-mask[data-disabled]').waitFor();
  await mask.press('Backspace');await remove.waitFor();
  await remove.getByRole('button',{name:'删除蒙版',exact:true}).click();
  const cleared=await changed(disabled.revision);
  assert.deepEqual(layer(cleared,'ink').strokes,layer(initial,'ink').strokes);
  assert.equal(layer(cleared,'ink').maskStrokes,undefined);
  await mask.waitFor({state:'hidden'});
  await canvas.press(mod+'+z');
  const restored=await changed(cleared.revision);
  assert.deepEqual(restored.paint.imageDocuments,disabled.paint.imageDocuments);
  await page.reload();await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  await tab('原画板').click();
  await row('ink').locator('.document-layer-mask[data-disabled]').waitFor();
  assert.deepEqual((await read()).paint.imageDocuments,disabled.paint.imageDocuments);
  await select('free').click();await mask.click({modifiers:['Shift']});
  const enabled=await changed(restored.revision);
  assert.equal(layer(enabled,'ink').maskEnabled,true);
  await row('ink').locator('.document-layer-mask:not([data-disabled])').waitFor();
  await page.keyboard.press('Delete');
  assert.ok(await remove.isHidden());
  assert.equal((await read()).revision,enabled.revision,'Shift-clicking another mask never deletes the selected layer');
  console.log('PASS M-01 mask Delete and Backspace preserve artwork, disabled mask survives undo and reopen');

  await select('ink').click();await canvas.press(mod+'+a');await canvas.press('Delete');
  const erased=await changed(enabled.revision);
  assert.deepEqual(layer(erased,'ink').maskStrokes,layer(enabled,'ink').maskStrokes);
  assert.notDeepEqual(layer(erased,'ink').strokes,layer(enabled,'ink').strokes);
  await canvas.press(mod+'+z');
  const undone=await changed(erased.revision);
  assert.deepEqual(undone.paint.imageDocuments,enabled.paint.imageDocuments);
  await canvas.press(mod+'+d');
  console.log('PASS M-01 canvas Delete still clears pixels within a selection and preserves the mask');

  await mask.click();await page.keyboard.press('F2');
  await input.waitFor({timeout:3000});
  await input.fill('改名草稿');
  for(const key of ['Enter','Escape']){
    await input.dispatchEvent('keydown',{key,isComposing:true,keyCode:229});
    assert.equal(await input.inputValue(),'改名草稿');
  }
  await input.press('Escape');
  assert.ok(await mask.evaluate(el=>el.getAttribute('aria-pressed')==='true'&&document.activeElement===el));
  await mask.press('F2');
  for(const invalid of ['　 ','错'.repeat(101),'字'.repeat(99)+'🐾']){
    await input.fill(invalid);await input.press('Enter');
    assert.ok(await input.evaluate(el=>document.activeElement===el&&!el.validity.valid));
    assert.equal(await input.inputValue(),invalid);
  }
  assert.equal((await read()).revision,undone.revision);
  await input.fill('二层文件夹内的蒙版图层');await input.press('Enter');
  const renamed=await changed(undone.revision);
  assert.equal(layer(renamed,'ink').name,'二层文件夹内的蒙版图层');
  assert.equal(layer(renamed,'ink','second').name,'蒙版图层');
  assert.ok(await mask.evaluate(el=>el.getAttribute('aria-pressed')==='true'&&document.activeElement===el));
  await row('folder').locator('[aria-label^="锁定 "]').click();
  const locked=await changed(renamed.revision);
  await row('ink').locator('[aria-label^="由「"]').waitFor();
  await mask.click();await page.keyboard.press('F2');
  assert.ok(await input.isHidden());
  await mask.press('Delete');assert.ok(await remove.isHidden());
  assert.equal((await read()).revision,locked.revision);
  await canvas.press(mod+'+z');
  const unlocked=await changed(locked.revision);
  assert.deepEqual(unlocked.paint.imageDocuments,renamed.paint.imageDocuments);
  await row('ink').locator('[aria-label^="锁定 "]').waitFor();
  console.log('PASS M-01 mask F2 retains focus and Chinese input through IME, invalid names and inherited locks');

  await page.getByRole('button',{name:'图层缩略图大小'}).click();
  await page.getByRole('menuitem',{name:'大缩略图'}).click();
  await page.setViewportSize({width:790,height:750});
  await mask.click();await page.keyboard.press('F2');
  const field=await input.boundingBox(),bounds=await row('ink').boundingBox();
  assert.ok(field.width>=bounds.width*.65&&field.x>=bounds.x&&field.x+field.width<=bounds.x+bounds.width);
  assert.ok(await input.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await shot('drawing-mask-rename-narrow');
  await input.press('Escape');
  assert.ok(await mask.evaluate(el=>el.getAttribute('aria-pressed')==='true'&&document.activeElement===el));
  assert.ok(await select('ink').isVisible());
  assert.equal((await read()).revision,unlocked.revision);
  console.log('PASS M-01 790 px large-thumbnail mask rename leaves enough room for a Chinese layer name');

  await page.setViewportSize({width:1570,height:940});
  const text=ed.locator('textarea[aria-label="画布文字"]');
  await select('free').click();await canvas.press('t');await canvas.click();
  await text.fill('蒙版前草稿');await mask.click();
  await text.waitFor({state:'hidden',timeout:6000});
  const written=await changed(unlocked.revision);
  await until(async()=>await mask.getAttribute('aria-pressed')==='true','文字提交后激活蒙版');
  const added=written.paint.imageDocuments.first.layers.find(l=>l.text?.content==='蒙版前草稿');
  assert.ok(added&&!added.parentId);
  assert.deepEqual(layer(written,'ink'),layer(unlocked,'ink'));
  assert.deepEqual(written.paint.imageDocuments.second,unlocked.paint.imageDocuments.second);
  await select(added.id).dblclick();await text.fill('');
  await mask.click({modifiers:['Alt']});
  await ed.getByText('请输入文字，或按 Esc 保留原文字').waitFor({timeout:3000});
  assert.equal(await mask.getAttribute('aria-pressed'),'false');
  assert.ok(await text.evaluate(el=>document.activeElement===el));
  await text.press('Escape');
  assert.equal((await read()).revision,written.revision);
  await canvas.press(mod+'+z');
  const reverted=await changed(written.revision);
  assert.deepEqual(reverted.paint.imageDocuments,unlocked.paint.imageDocuments);
  console.log('PASS M-01 switching to a mask commits text to the source layer stack and respects failed validation');

  async function delayWrite(action,start,interrupt){
    let release;
    const held=new Promise(resolve=>{release=resolve;});
    await page.route('**/paint/commands',async route=>{await held;await route.continue();},{times:1});
    const request=page.waitForRequest(req=>req.url().endsWith('/paint/commands'));
    try{
      await start();
      assert.equal((await request).postDataJSON().operations[0].action,action);
      await interrupt();
    }finally{release();}
  }
  const lineMask=row('line').locator('.document-layer-mask');
  await mask.click();
  await delayWrite('transferMask',async()=>{
    await page.keyboard.down('Alt');
    try{await mask.dragTo(row('line'));}finally{await page.keyboard.up('Alt');}
  },async()=>{
    await select('ink').click();
    assert.equal(await select('ink').getAttribute('aria-pressed'),'true');
  });
  await lineMask.waitFor({timeout:6000});
  const transferred=await changed(reverted.revision);
  assert.deepEqual(layer(transferred,'line').maskStrokes,layer(reverted,'ink').maskStrokes);
  assert.equal(await select('ink').getAttribute('aria-pressed'),'true');
  await delayWrite('duplicateLayers',()=>page.keyboard.press(mod+'+j'),async()=>{
    await mask.click();
    assert.equal(await mask.getAttribute('aria-pressed'),'true');
  });
  const copied=await changed(transferred.revision);
  const duplicate=copied.paint.imageDocuments.first.layers.find(item=>!layer(transferred,item.id));
  await row(duplicate.id).waitFor();
  assert.equal(await mask.getAttribute('aria-pressed'),'true');
  await mask.dragTo(row(duplicate.id));
  const replace=page.getByRole('dialog',{name:'替换蒙版'});
  await replace.waitFor({timeout:4500});
  await shot('drawing-mask-panel-replace');
  await replace.getByRole('button',{name:'替换蒙版'}).click();
  await mask.waitFor({state:'hidden',timeout:6000});
  const moved=await changed(copied.revision);
  const targetMask=row(duplicate.id).locator('.document-layer-mask');
  await until(async()=>await targetMask.getAttribute('aria-pressed')==='true','未中断时跟随移动的蒙版');
  assert.deepEqual(layer(moved,duplicate.id).maskStrokes,layer(reverted,'ink').maskStrokes);
  console.log('PASS M-01 late mask and layer copies preserve new pixel/mask focus, uninterrupted moves still follow');

  await tab('副画板').click();
  assert.equal(await fold('inner').getAttribute('aria-expanded'),'false');
  await fold('inner').click();
  await select('ink').click();
  await row('free').locator('[aria-label^="锁定 "]').click();
  await row('free').locator('[aria-label^="解锁 "]').waitFor();
  const backgroundLocked=await changed(moved.revision);
  const warning=page.getByText('请先选中要删除的图层或蒙版',{exact:true});
  const writes=[];
  const record=req=>{if(req.url().endsWith('/paint/commands'))writes.push(req.postDataJSON().operations);};
  page.on('request',record);
  await page.keyboard.press('Delete');
  await warning.waitFor({timeout:2500});
  await select('ink').click();
  const focused=target=>target.evaluate(el=>document.activeElement===el);
  for(let n=0;n<8&&!await focused(select('line'));n++)await page.keyboard.press('Shift+Tab');
  assert.ok(await focused(select('line')));
  assert.equal(await select('ink').getAttribute('aria-pressed'),'true');
  await page.keyboard.press('Backspace');
  const fill=target=>target.evaluate(el=>getComputedStyle(el).backgroundColor);
  assert.ok(await select('line').evaluate(el=>el.matches(':focus-visible')));
  const mark=target=>target.locator('canvas').evaluate(el=>getComputedStyle(el).boxShadow);
  assert.notEqual(await mark(select('line')),'none');
  assert.notEqual(await mark(select('line')),await mark(select('ink')));
  assert.notEqual(await fill(row('line')),await fill(row('ink')));
  await shot('drawing-layer-delete-focus');
  await mask.click();await select('ink').focus();await page.keyboard.press('Delete');
  assert.ok(await remove.isHidden());
  assert.equal((await read()).revision,backgroundLocked.revision);
  assert.deepEqual(writes,[]);
  await select('line').click();await page.keyboard.press('Delete');
  const deleted=await changed(backgroundLocked.revision);
  page.off('request',record);
  assert.equal(layer(deleted,'line','second'),undefined);
  assert.deepEqual(layer(deleted,'ink','second'),layer(backgroundLocked,'ink','second'));
  assert.equal(writes.length,1);
  await row('line').waitFor({state:'hidden'});
  await canvas.press(mod+'+z');
  const recovered=await changed(deleted.revision);
  assert.deepEqual(recovered.paint.imageDocuments,backgroundLocked.paint.imageDocuments);
  console.log('PASS M-01 lock buttons and keyboard traversal cannot delete a different row or mask');
});
