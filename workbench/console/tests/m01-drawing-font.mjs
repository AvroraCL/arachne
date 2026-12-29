import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data})=>{
  const url=base+'/api/projects/'+project,documentId='label';
  const read=async()=> (await fetch(url)).json();
  const post=async(action,options)=>{
    const response=await fetch(url+'/paint/'+action,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...options})});
    const result=await response.json();assert.ok(response.ok,result.error);
    return result;
  };
  await post('commands',{operations:[{op:'image',action:'create',documentId,patch:{width:2048,height:2048,name:'标识'}}]});
  const name='IBMPlexMono-Bold.ttf';
  const bytes=await readFile(new URL('../public/fonts/ibm-plex-mono/'+name,import.meta.url));
  const font=await post('fonts',{name,data:bytes.toString('base64')});
  const text={content:'M01 123',font:font.id,fontSize:128,weight:700,align:'left',color:'#ffffff',tracking:8,leading:175};
  const {layerId,document:original}=await post('text',{documentId,text,placement:{x:.4,y:.5,anchor:'start'}});
  const shot=name=>page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,name+'.png')});
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=ed.getByLabel('图像文档画布',{exact:true});
  const input=ed.getByRole('textbox',{name:'画布文字',exact:true});
  const source=page.locator('[data-image-layer-id="'+layerId+'"] .document-layer-select:visible');
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  await source.click();await canvas.press('t');
  const edit=ed.getByRole('button',{name:'编辑文字',exact:true});
  const cancel=ed.getByRole('button',{name:'取消文字',exact:true});
  const ready=ed.getByText('正在载入工程字体…',{exact:true});
  const hold=Promise.withResolvers(),pathToFont='**/paint/fonts/'+font.id;
  await page.route(pathToFont,async route=>{
    await hold.promise;await route.continue();
  });
  const started=page.waitForRequest(pathToFont);
  try{
    await edit.click();await started;
    await ready.waitFor();
    await shot('drawing-text-font-waiting');
    await page.keyboard.press('Escape');
    assert.ok(await ready.isHidden());
    await edit.click();await ready.waitFor();
    await cancel.click();assert.ok(await ready.isHidden());
    assert.ok(await ed.locator('.document-image-stage').evaluate(el=>el===document.activeElement));
    await edit.click();await ready.waitFor();
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    assert.ok(await ready.isHidden());
  }finally{hold.resolve();}
  await page.waitForFunction(()=>[...document.fonts].some(face=>face.family.startsWith('ArachneFont-')));
  assert.ok(await input.isHidden());
  assert.equal((await read()).revision,original.revision);
  await edit.click();await input.waitFor();
  assert.equal(await input.inputValue(),text.content);
  await input.fill('M01 124');
  await input.press((process.platform==='darwin'?'Meta':'Control')+'+Enter');
  await input.waitFor({state:'hidden'});
  const saved=await read();
  assert.equal(saved.revision,original.revision+1);
  const layer=saved.paint.imageDocuments[documentId].layers.find(row=>row.id===layerId);
  assert.equal(layer.text.content,'M01 124');
  assert.equal(layer.text.font,font.id);
  console.log('PASS M-01 cancelling a pending project font does not steal focus when loaded, retry commits once');
});
