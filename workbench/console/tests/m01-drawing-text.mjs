import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data})=>{
  const url=base+'/api/projects/'+project,documentId='paragraph';
  const read=async()=>(await fetch(url)).json();
  const seed=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[
      {op:'image',action:'create',documentId,patch:{name:'标识设计',width:2048,height:2048}},
      {op:'image',action:'addLayer',documentId,layerId:'ink',kind:'pixel'}
    ]})});
  assert.equal(seed.status,200);
  const original=await read(),mod=process.platform==='darwin'?'Meta':'Control';
  const shot=name=>page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,name+'.png')});
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=editor.getByLabel('图像文档画布',{exact:true}),input=editor.getByRole('textbox',{name:'画布文字',exact:true});
  const form=editor.locator('.document-inline-text'),handle=editor.locator('.document-inline-text-resize');
  const size=()=>form.evaluate(el=>[el.style.width,el.style.height]);
  const key=k=>page.keyboard.press(k),blur=()=>page.evaluate(()=>window.dispatchEvent(new Event('blur')));
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  await canvas.press('t');
  const b=await canvas.boundingBox();
  async function paragraph(interrupt){
    await page.mouse.move(b.x+b.width*.12,b.y+b.height*.11);await page.mouse.down();
    await page.mouse.move(b.x+b.width*.72,b.y+b.height*.45,{steps:5});
    await interrupt?.();await page.mouse.up();
  }
  await paragraph(blur);
  assert.ok(!await input.isVisible(),'blur must cancel an unfinished paragraph placement');
  await paragraph();await input.waitFor();
  const content='逐野号\nM-01 标识';
  await input.fill('逐野号');await input.press('Enter');await page.keyboard.insertText('M-01 标识');
  assert.equal(await input.inputValue(),content);
  const before=await size();
  for(const interrupt of [blur,async()=>{
    await shot('drawing-text-resize');await page.keyboard.down('Escape');
    await page.keyboard.down('Escape');await page.keyboard.up('Escape');
  }]){
    const box=await handle.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
    await page.mouse.move(box.x+65,box.y+35,{steps:5});
    assert.notDeepEqual(await size(),before);
    await interrupt();await page.mouse.up();
    assert.ok(await input.isVisible());assert.equal(await input.inputValue(),content);
    assert.deepEqual(await size(),before);
    assert.ok(await input.evaluate(el=>el===document.activeElement));
    assert.equal((await read()).revision,original.revision);
  }
  await shot('drawing-text-restored');
  const hints=()=>editor.locator('.document-status-bar .editor-shortcut-item:visible').allTextContents();
  assert.ok((await hints()).includes('Enter换行'));
  const long=content+'\n第三行\n第四行\n第五行\n第六行\n第七行\n第八行';
  await input.fill(long);
  await input.evaluate(t=>{t.setSelectionRange(3,5);t.scrollTop=0;});
  await input.hover();await page.mouse.wheel(0,90);
  await page.waitForFunction(()=>document.querySelector('.document-inline-text textarea').scrollTop>0);
  assert.deepEqual(await canvas.boundingBox(),b);
  const screen=await form.boundingBox(),px=b.x+b.width*.8,py=b.y+b.height*.65;
  await page.mouse.move(px,py);await page.mouse.wheel(0,-180);
  await page.waitForFunction(w=>document.querySelector('.document-inline-text').getBoundingClientRect().width>w+5,screen.width);
  const zoomed=await form.boundingBox(),scale=zoomed.width/screen.width;
  assert.ok(Math.abs((screen.x-px)*scale+px-zoomed.x)<2);
  assert.ok(Math.abs((screen.y-py)*scale+py-zoomed.y)<2);
  assert.deepEqual(await size(),before);
  assert.equal(await input.inputValue(),long);
  assert.deepEqual(await input.evaluate(t=>[t===document.activeElement,t.selectionStart,t.selectionEnd]),[true,3,5]);
  await shot('drawing-text-scroll');
  console.log('PASS M-01 scroll overflowing text and zoom from outside without moving the caret or paragraph');
  await input.press('Escape');await input.waitFor({state:'hidden'});
  assert.equal((await read()).revision,original.revision);
  console.log('PASS M-01 cancel paragraph resize and incomplete placement without losing the Chinese draft');
});
