import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until,data})=>{
  const url=base+'/api/projects/'+project,headers={Origin:base,'Content-Type':'application/json'};
  const read=async()=> (await fetch(url)).json(),mod=process.platform==='darwin'?'Meta':'Control';
  const post=(path,body)=>fetch(url+'/paint/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  const edit=(documentId,action,fields)=>({op:'image',documentId,action,...fields});
  const docs=['small','wide','target'];
  const seed=await post('commands',{revision:(await read()).revision,operations:[
    ...docs.map((id,i)=>edit(id,'create',{patch:{
      width:i?8192:128,height:128,bitDepth:16,name:['小图','原稿','目标'][i]}})),
    ...docs.slice(0,2).map(id=>edit(id,'addLayer',{kind:'gradient',layerId:'ink',patch:{gradient:{
      kind:'linear',start:[0,0],end:[1,0],colors:['#ee3322','#2244cc'],alpha:[.5,.5]}}})),
    edit('target','addLayer',{layerId:'base',kind:'pixel'})
  ]});
  assert.equal(seed.status,200);
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const cv=ed.getByLabel('图像文档画布',{exact:true}),tab=name=>ed.getByRole('tab',{name,exact:true});
  const paste=ed.getByRole('button',{name:'粘贴为图像层',exact:true});
  const copy=()=>cv.press(mod+'+Shift+c');
  const copied=id=>until(()=>page.evaluate(async id=>
    (await import('/image-clipboard.mjs')).copiedImage()?.documentId===id,id),'复制 '+id);
  const shot=name=>page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,name+'.png')});
  const saved=revision=>until(async()=>{const doc=await read();return doc.revision===revision+1&&doc;},'粘贴图像');
  const pixels=async(documentId,revision)=>{
    const result=await post('image-export',{documentId,revision});
    assert.equal(result.status,200);
    const bytes=Buffer.from(await result.arrayBuffer());
    assert.equal(bytes[24],16);
    return sharp(bytes,{ignoreIcc:true}).ensureAlpha().toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
  };
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  // Isolate the desktop bridge. No user clipboard is read or overwritten.
  await page.evaluate(()=>{
    window.arachneDesktop={
      writeImageClipboard:async bytes=>{window.copiedPNG=bytes;return true;},
      readImageClipboard:async()=>window.copiedPNG
    };
  });
  await tab('原稿').click();await copy();await copied('wide');
  await page.waitForFunction(()=>window.copiedPNG instanceof ArrayBuffer,undefined,{timeout:4500});
  assert.deepEqual(await page.evaluate(()=>{
    const header=new DataView(window.copiedPNG);
    return [header.getUint32(16),header.getUint32(20),header.getUint8(24)];
  }),[8192,128,16]);
  const before=await read();
  await tab('目标').click();await paste.click();
  const after=await saved(before.revision);
  const source=await pixels('wide',after.revision);
  assert.ok(source.equals(await pixels('target',after.revision)));
  await shot('drawing-clipboard-native');
  console.log('PASS M-01 8K 16-bit desktop bridge payload and cross-board pixels');

  const hold=Promise.withResolvers(),uploads=[];
  await page.route('**/paint/image-clipboard',async r=>{await hold.promise;await r.continue();},{times:1});
  page.on('request',r=>{if(r.method()==='POST'&&new URL(r.url()).pathname.endsWith('/paint/assets'))uploads.push(r.url());});
  await tab('小图').click();
  const started=page.waitForRequest(req=>req.url().endsWith('/paint/image-clipboard'));
  await copy();await started;
  try{
    assert.ok(await paste.isDisabled());
    await cv.press(mod+'+Shift+v');
    await ed.getByText('请在复制完成后粘贴',{exact:true}).waitFor();
    await shot('drawing-clipboard-wait');
    assert.deepEqual(uploads,[]);
    assert.equal((await read()).revision,after.revision);
  }finally{hold.resolve();}
  await copied('small');
  assert.doesNotMatch(await ed.locator('.document-status-bar').innerText(),/正在复制/);
  await cv.press(mod+'+Shift+v');
  const final=await saved(after.revision);
  const layer=final.paint.imageDocuments.small.layers.at(-1);
  assert.equal(final.paint.assets[layer.asset].width,128);
  assert.equal(uploads.length,1);
  console.log('PASS M-01 pending copy never pastes previous artwork, retry inserts the new image once');

  await tab('目标').click();
  await page.evaluate(()=>{
    window.reads=[];
    window.arachneDesktop.readImageClipboard=()=>{
      const gate=Promise.withResolvers();
      window.reads.push(gate);
      return gate.promise;
    };
  });
  const notice=ed.getByText('正在读取剪贴板 · Esc 取消',{exact:true});
  const begin=async()=>{
    await cv.focus();
    assert.equal(await page.evaluate(()=>window.arachneNativeHost.command('paste')),true);
    await notice.waitFor();
  };
  const finish=index=>page.evaluate(async index=>{
    window.reads[index].resolve(window.copiedPNG);
    await new Promise(requestAnimationFrame);
  },index);
  await begin();
  await tab('原稿').click();await tab('目标').click();await cv.focus();
  assert.ok(await notice.isHidden());
  await finish(0);
  await begin();
  await shot('drawing-clipboard-read');
  await cv.press('Escape');
  assert.ok(await notice.isHidden());
  await finish(1);
  await begin();
  const select=id=>page.locator('[data-image-layer-id="'+id+'"] .document-layer-select:visible').click();
  await select('base');await select(after.paint.imageDocuments.target.layers.at(-1).id);await cv.focus();
  assert.ok(await notice.isHidden());
  await finish(2);
  await begin();await begin();
  await finish(3);
  assert.ok(await notice.isVisible());
  assert.equal(uploads.length,1);
  assert.equal((await read()).revision,final.revision);
  await finish(4);
  const pasted=await saved(final.revision);
  assert.equal(pasted.paint.imageDocuments.target.layers.length,3);
  assert.equal(uploads.length,2);
  assert.ok(await notice.isHidden());
  console.log('PASS M-01 switching boards or layers, Esc and superseded desktop reads cancel stale paste');
});
