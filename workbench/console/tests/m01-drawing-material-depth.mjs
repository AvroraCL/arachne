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

  const width=128,height=48,raw=new Uint16Array(width*height*4);
  for(let i=0;i<raw.length;i+=4)raw.set([0x7200+(i/4%width),0xa987,0x4567,0xf543],i);
  const body=await sharp(raw,{raw:{width,height,channels:4}}).toColourspace('rgb16').png().toBuffer();
  const options=encodeURIComponent(JSON.stringify({revision:(await read()).revision,name:'M-01-16bit.png'}));
  const uploaded=await fetch(url+'/paint/assets?options='+options,{method:'POST',headers:{Origin:base,'Content-Type':'image/png'},body});
  assert.ok(uploaded.ok,uploaded.ok?'':await uploaded.text());
  const {asset,document}=await uploaded.json();
  const seed=await post(url+'/paint/commands',{revision:document.revision,operations:[{op:'add',kind:'fill',patch:{
    name:'原始贴图',maps:{color:asset.id},mask:asset.id}}]});
  assert.equal(seed.status,200,seed.ok?'':await seed.text());
  const before=await read(),rowId=before.paint.layers.find(l=>l.name==='原始贴图').id;
  const file=async id=>Buffer.from(await (await fetch(url+'/paint/assets/'+id)).arrayBuffer());
  const stored=await file(asset.id);
  const decode=bytes=>sharp(bytes,{ignoreIcc:true}).toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
  assert.equal(stored[24],16);assert.ok((await decode(stored)).equals(Buffer.from(raw.buffer)));
  for(const patch of [{width:width+1,height},{width,height,bitDepth:8}]){
    const rejected=await post(url+'/paint/commands',{revision:before.revision,
      operations:[edit('invalid','create',{sourceAsset:asset.id,patch:{name:'无效副本',...patch}})]});
    assert.ok(!rejected.ok);assert.equal((await read()).revision,before.revision);
  }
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
  let last;
  for(const [where,space] of [['.layer-thumb-btn','srgb'],['.layer-mask','linear']]){
    const {copy,after,png,documentId}=await open(where);
    assert.deepEqual(after.paint.layers,before.paint.layers);
    assert.deepEqual([copy.width,copy.height,copy.bitDepth,copy.colorSpace],[width,height,16,space]);
    assert.equal(copy.layers[0].asset,asset.id);
    assert.equal(png[24],16);
    assert.ok((await decode(png)).equals(Buffer.from(raw.buffer)),space+' copy must keep every RGBA sample');
    last={documentId,copy};
  }
  await shot('drawing-material16-copy');
  const canvas=page.getByLabel('图像文档画布',{exact:true}).first();
  const mod=process.platform==='darwin'?'Meta':'Control';
  await canvas.press(mod+'+z');
  await until(async()=>!(await read()).paint.imageDocuments[last.documentId],'撤销创建蒙版副本');
  await canvas.press(mod+'+Shift+z');
  const restored=await until(async()=>(await read()).paint.imageDocuments[last.documentId],'重做创建蒙版副本');
  assert.deepEqual(restored,last.copy);
  console.log('PASS M-01 material and mask drawing copies preserve every 16-bit RGBA sample and undo/redo');
});
