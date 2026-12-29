import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data,until})=>{
  const url=base+'/api/projects/'+project,headers={Origin:base,'Content-Type':'application/json'};
  const read=async()=> (await fetch(url)).json();
  const op=(action,args)=>({op:'image',action,documentId:'first',...args});
  const operations=[
    op('create',{patch:{name:'原画板',width:512,height:512,bitDepth:16}}),
    op('addLayer',{layerId:'ink',kind:'pixel',patch:{name:'蒙版图层'}}),
    op('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.44,.44,.56,.56],opacity:.5,color:'#3366cc',erase:false}}),
    op('createMask',{layerId:'ink',reveal:true,rect:[.44,.44,.5,.56]}),
    op('addLayer',{layerId:'line',kind:'pixel',patch:{name:'前景轮廓'}}),
    op('groupLayers',{layerId:'inner',layerIds:['ink','line']}),
    op('groupLayers',{layerId:'folder',layerIds:['inner']}),
    op('addLayer',{layerId:'free',kind:'pixel',patch:{name:'背景图层'}})
  ];
  const seed=await fetch(url+'/paint/commands',{method:'POST',headers,
    body:JSON.stringify({revision:(await read()).revision,operations})});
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
  await tab('原画板').click();

  await page.evaluate(()=>{
    window.clipWrites=0;
    window.arachneDesktop={writeImageClipboard:async()=>{window.clipWrites++;return true;}};
  });
  const notice=ed.locator('.document-clipboard-notice');
  const clear=ed.getByRole('button',{name:'清除内容',exact:true});
  const overlay=ed.locator('.document-selection-actions');
  await select('ink').click();await canvas.press(mod+'+a');await overlay.waitFor();
  await canvas.press(mod+'+c');
  await until(()=>page.evaluate(async()=>{
    const {copiedImage}=await import('/image-clipboard.mjs');
    if(window.clipWrites!==1||!copiedImage())return false;
    window.priorCopy=copiedImage();
    return true;
  }),'复制单层选区');
  await select('ink').press(mod+'+a');
  assert.equal(await page.locator('.document-layer-row[data-selected]').count(),5);
  const writes=[];
  page.on('request',req=>{
    if(req.method()==='POST'&&/\/paint\/(commands|image-clipboard)$/.test(req.url()))writes.push(req.postDataJSON());
  });
  for(const [key,action] of [['Delete','清除选区内容'],['Backspace','清除选区内容'],['Alt+Backspace','填充'],[mod+'+x','剪切选区内容']]){
    await canvas.press(key);
    assert.equal(await notice.textContent(),action+'前，请只选择一个图层');
  }
  for(const control of [clear,overlay.getByText('填充',{exact:true}),overlay.getByText('蒙版隐藏',{exact:true})]){
    assert.ok(await control.isDisabled());
    assert.equal(await control.getAttribute('title'),'请只选择一个图层');
  }
  await shot('drawing-multi-selection-safe');
  const viewport=page.viewportSize();
  await page.setViewportSize({width:790,height:600});
  await canvas.press(mod+'+x');
  await shot('drawing-multi-selection-narrow');
  assert.ok(await notice.evaluate(node=>node.clientWidth>=node.scrollWidth));
  await page.setViewportSize(viewport);
  await select('ink').press('Delete');
  await page.getByText('有像素选区，未删除图层',{exact:true}).waitFor();
  await canvas.press(mod+'+d');await select('ink').press('Delete');
  const dialog=page.getByRole('dialog').filter({has:page.getByRole('heading',{name:'删除所选图层',exact:true})});
  await dialog.waitFor({timeout:4000});
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  assert.deepEqual(writes,[]);
  assert.equal((await read()).revision,initial.revision);
  assert.ok(await page.evaluate(async()=>{
    const {copiedImage}=await import('/image-clipboard.mjs');
    return window.clipWrites===1&&window.priorCopy===copiedImage();
  }));
  console.log('PASS M-01 multi-layer selection protects pixel edits, layer-list Delete and clipboard on cancel');

  await select('ink').click();await canvas.press(mod+'+a');
  assert.ok(await clear.isEnabled());
  await canvas.press(mod+'+x');
  const saved=revision=>until(async()=>{const doc=await read();return doc.revision===revision+1&&doc;},'剪切或撤销');
  const cut=await saved(initial.revision);
  assert.equal(writes.at(-1).operations[0].action,'cutPixels');
  assert.equal(await page.evaluate(()=>window.clipWrites),2);
  await ed.getByText(/已剪切/).first().waitFor();
  await canvas.press(mod+'+z');
  assert.deepEqual((await saved(cut.revision)).paint.imageDocuments,initial.paint.imageDocuments);
  console.log('PASS M-01 single-layer cut writes the clipboard once and undo restores the entire masked stack');
});
