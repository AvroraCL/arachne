import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data,until})=>{
  const url=base+'/api/projects/'+project;
  const headers={Origin:base,'Content-Type':'application/json'};
  const post=(url,body)=>fetch(url,{method:'POST',headers,body:JSON.stringify(body)});
  const read=async()=> (await fetch(url)).json();
  const edit=(documentId,action,fields)=>({op:'image',documentId,action,...fields});

  const documentId='text';
  const seed=await post(url+'/paint/commands',{revision:(await read()).revision,operations:[
    edit(documentId,'create',{patch:{name:'文字定位',width:1024,height:512,bitDepth:16}}),
    edit('other','create',{patch:{name:'副画板',width:1024,height:512}}),
    edit('other','addLayer',{layerId:'ink',kind:'pixel'})
  ]});assert.equal(seed.status,200);
  const reply=await post(url+'/paint/text',{revision:(await read()).revision,documentId,patchStyle:true,
    placement:{x:.455,y:.49,anchor:'start'},text:{align:'right',fontSize:32,content:'M-01',color:'#ff1111'}});
  assert.equal(reply.status,201,reply.ok?'':await reply.text());
  const {layerId,document:initial}=await reply.json();
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=ed.getByLabel('图像文档画布',{exact:true});
  const input=ed.getByRole('textbox',{name:'画布文字',exact:true});
  const select=page.locator('[data-flow="image.select.'+layerId+'"]');
  async function bounds(name){
    const box=await canvas.boundingBox(),raw=await page.screenshot({clip:box,path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,name+'.png')});
    const {data:rgb,info:{width,height}}=await sharp(raw).removeAlpha().raw().toBuffer({resolveWithObject:true});
    let x0=width,x1=0,y0=height,y1=0;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=(y*width+x)*3;if(rgb[i]>140&&rgb[i+1]<80&&rgb[i+2]<80){
        x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
      }
    }
    return [x0,y0,x1,y1];
  }

  function visibleInk(name){
    return until(async()=>{
      const ink=await bounds(name);
      return ink[2]>ink[0]&&ink[3]>ink[1]&&ink;
    },'画布文字显示');
  }
  async function compare(doc,name){
    await ed.getByRole('tab',{name:'文字定位',exact:true}).click();
    await ed.getByRole('button',{name:'实际像素',exact:true}).click();
    await ed.locator('.document-image-stage[data-preview-revision="'+doc.revision+'"]').waitFor();
    const before=await visibleInk(name+'-rendered');
    await select.dblclick();await input.press('End');
    await page.evaluate(()=>document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve()))));
    const editing=await visibleInk(name+'-editing');
    for(const index of [0,1,2,3])
      assert.ok(Math.abs(before[index]-editing[index])<=2,name+' '+before+' vs '+editing);
    await input.fill('新的输入，取消后不应写回');
    await input.press('Escape');
    assert.deepEqual((await read()).paint.imageDocuments,doc.paint.imageDocuments);
    console.log('PASS M-01',name,before,'→',editing);
  }
  await compare(initial,'text-right');
  const replacement=await post(url+'/paint/text',{revision:initial.revision,documentId,layerId,patchStyle:true,
    text:{align:'center',content:'逐野号'}});
  assert.equal(replacement.status,201);
  const changed=await post(url+'/paint/commands',{revision:(await read()).revision,operations:[
    edit(documentId,'updateLayer',{layerId,patch:{rotation:90,stretch:[-1.25,.75]}})
  ]});
  assert.equal(changed.status,200);
  await page.reload();await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  const rotated=await read();
  await compare(rotated,'text-center-rotated');

  const tab=name=>ed.getByRole('tab',{name,exact:true});
  const pickers=page.getByRole('button',{name:'图像图层文档',exact:true});
  async function choose(picker,name){
    await picker.click();
    await page.getByRole('option',{name,exact:true}).click();
  }
  await select.dblclick();await input.fill('未提交的中文草稿');
  await input.dispatchEvent('compositionstart');
  const create=ed.getByRole('button',{name:'新建图像',exact:true});
  assert.ok(await create.isDisabled(),'creating a board must not strand a draft in another tab');
  const switches=await pickers.count();
  assert.ok(switches>0);
  for(const picker of await pickers.all()){
    await choose(picker,'副画板');
    assert.equal(await picker.textContent(),'文字定位');
    assert.equal(await tab('文字定位').getAttribute('aria-selected'),'true');
    assert.equal(await input.inputValue(),'未提交的中文草稿');
    await input.dispatchEvent('keydown',{key:'Enter',keyCode:229,isComposing:true,ctrlKey:true});
    assert.ok(await input.isVisible());
  }
  await page.getByText('请先完成或取消编辑，再切换画板',{exact:true}).first().waitFor();
  await page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,'text-board-guard.png')});
  await input.dispatchEvent('compositionend');
  await input.press('Escape');
  assert.equal((await read()).revision,rotated.revision);
  assert.ok(await create.isEnabled());
  await create.click();
  const dialog=page.getByRole('dialog',{name:'新建图像'});
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal((await read()).revision,rotated.revision);
  await choose(pickers.first(),'副画板');
  assert.equal(await tab('副画板').getAttribute('aria-selected'),'true');
  await choose(pickers.first(),'文字定位');
  await select.dblclick();await input.fill('确认后仅写入原板');
  await choose(pickers.first(),'副画板');
  assert.equal(await tab('文字定位').getAttribute('aria-selected'),'true');
  await input.press(process.platform==='darwin'?'Meta+Enter':'Control+Enter');
  const committed=await until(async()=>{const doc=await read();return doc.revision===rotated.revision+1&&doc;},'确认文字');
  assert.equal(committed.paint.imageDocuments.text.layers[0].text.content,'确认后仅写入原板');
  assert.deepEqual(committed.paint.imageDocuments.other,rotated.paint.imageDocuments.other);
  await input.waitFor({state:'hidden'});
  await create.click();
  await dialog.getByRole('button',{name:'创建',exact:true}).click();
  const created=await until(async()=>{const doc=await read();return doc.revision===committed.revision+1&&doc;},'新建画板');
  const fresh=Object.values(created.paint.imageDocuments).find(doc=>!['副画板','文字定位'].includes(doc.name));
  await until(async()=>await tab(fresh.name).getAttribute('aria-selected')==='true','新建后切换画板');
  assert.deepEqual(created.paint.imageDocuments.text,committed.paint.imageDocuments.text);
  console.log('PASS M-01',switches,'panel picker(s) respect IME input, Escape, confirmation and board ownership');
});
