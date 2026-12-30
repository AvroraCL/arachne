import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data,until})=>{
  const url=base+'/api/projects/'+project;
  const headers={Origin:base,'Content-Type':'application/json'};
  const post=(url,body)=>fetch(url,{method:'POST',headers,body:JSON.stringify(body)});
  const read=async()=> (await fetch(url)).json();

  const width=8192,height=1,raw=new Uint8Array(width*height*4);
  for(let i=0;i<raw.length;i+=4)raw.set([200,115,46,255],i);
  const body=await sharp(raw,{raw:{width,height,channels:4}}).png().toBuffer();
  const options=encodeURIComponent(JSON.stringify({revision:(await read()).revision,name:'M-01-sRGB.png'}));
  const uploaded=await fetch(url+'/paint/assets?options='+options,{method:'POST',headers:{Origin:base,'Content-Type':'image/png'},body});
  assert.ok(uploaded.ok,uploaded.ok?'':await uploaded.text());
  const {asset,document}=await uploaded.json();
  const seed=await post(url+'/paint/commands',{revision:document.revision,operations:[{op:'add',kind:'fill',patch:{
    name:'原始贴图',maps:{color:asset.id}}}]});
  assert.equal(seed.status,200,seed.ok?'':await seed.text());
  const before=await read(),rowId=before.paint.layers.find(l=>l.name==='原始贴图').id;
  const shot=name=>page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,name+'.png')});
  await page.goto(base+'/paint.html?project='+project);
  const open=async where=>{
    await page.locator('[data-area-mode=material]').click({timeout:45000});
    const item=page.locator('#layers [data-layer-id="'+rowId+'"]');
    await item.locator(where).click({button:'right',timeout:8000});
    await page.getByRole('menuitem',{name:'在绘制工作区编辑副本',exact:true}).click({timeout:3500});
    const ed=page.locator('.editor-area[data-editor=image]:visible').first();
    await ed.getByLabel('图像文档画布',{exact:true}).waitFor({timeout:8000});
    const documentId=await ed.locator('select[aria-label="图像文档"]').inputValue(),after=await read();
    const copy=after.paint.imageDocuments[documentId];
    const response=await post(url+'/paint/image-export',{documentId,revision:after.revision});
    assert.ok(response.ok,response.ok?'':await response.text());
    const png=Buffer.from(await response.arrayBuffer());
    return {copy,after,png,documentId};
  };

  const live=async revision=>{
    const response=await post(url+'/paint/live',{revision,resolution:256,format:'legacy'});
    assert.ok(response.ok,response.ok?'':await response.text());
    return Buffer.from(await response.arrayBuffer());
  };
  const {copy,after,png,documentId}=await open('.layer-thumb-btn');
  const old=await live(after.revision);
  assert.deepEqual([copy.width,copy.height],[8192,1]);
  assert.ok((await sharp(png).ensureAlpha().raw().toBuffer()).equals(Buffer.from(raw)));
  assert.deepEqual([...old.subarray(0,3)],[200,115,46]);
  const updated=revision=>until(async()=>{const value=await read();return value.revision===revision+1&&value;},'更新材质引用');
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  await ed.getByRole('button',{name:'材质引用图层',exact:true}).click();
  await page.getByRole('option',{name:'原始贴图',exact:true}).click();
  await ed.getByRole('button',{name:'替换贴图',exact:true}).click();
  const linked=await updated(after.revision);
  assert.equal(linked.paint.layers.find(l=>l.id===rowId).documentMaps.color,documentId);
  assert.ok(old.equals(await live(linked.revision)),'an 8K single-row drawing must not disappear between preview samples');
  await ed.getByRole('button',{name:'图像尺寸操作',exact:true}).click();
  await page.getByRole('option',{name:'图像尺寸',exact:true}).click();
  const dialog=page.getByRole('dialog').filter({has:page.getByLabel('宽度（像素）')});
  await dialog.getByLabel('锁定宽高比').uncheck();
  await dialog.getByLabel('宽度（像素）').fill('4096');
  await dialog.getByRole('button',{name:'应用',exact:true}).click();
  const resized=await updated(linked.revision);
  assert.equal(resized.paint.imageDocuments[documentId].width,4096);
  assert.ok(old.equals(await live(resized.revision)));
  const canvas=ed.getByLabel('图像文档画布',{exact:true});
  await canvas.press((process.platform==='darwin'?'Meta':'Control')+'+z');
  const restored=await updated(resized.revision);
  assert.deepEqual(restored.paint.imageDocuments[documentId],copy);
  assert.ok(old.equals(await live(restored.revision)));
  await page.locator('[data-area-mode=material]').click();
  await page.locator('.editor-viewport[data-rendered-paint-revision="'+restored.revision+'"][data-rendered-paint-draft="false"]').first().waitFor({timeout:45000});
  await shot('drawing-material-strip');
  console.log('PASS M-01 8192×1 map, drawing replacement, independent resize and undo produce identical material pixels');
});
