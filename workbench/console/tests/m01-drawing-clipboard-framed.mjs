import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until,data})=>{
  const url=base+'/api/projects/'+project,headers={Origin:base,'Content-Type':'application/json'};
  const read=async()=> (await fetch(url)).json(),mod=process.platform==='darwin'?'Meta':'Control';
  const post=(path,body)=>fetch(url+'/paint/'+path,{method:'POST',headers,body:JSON.stringify(body)});
  const edit=(documentId,action,fields)=>({op:'image',documentId,action,...fields});
  const docs=['pixel','target'];
  const seed=await post('commands',{revision:(await read()).revision,operations:[
    ...docs.map((id,i)=>edit(id,'create',{patch:{
      width:i?8192:1,height:i?128:1,bitDepth:16,name:['单像素','目标'][i]}})),
    edit('pixel','addLayer',{kind:'gradient',layerId:'ink',patch:{gradient:{
      kind:'linear',start:[0,0],end:[1,0],colors:['#ee3322','#2244cc'],alpha:[.5,.5]}}}),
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
  await tab('单像素').click();await copy();await copied('pixel');
  const before=await read();await tab('目标').click();
  await paste.click();const after=await saved(before.revision);
  const png=await pixels('target',after.revision),opaque=[];
  for(let i=6;i<png.length;i+=8)if(png.readUInt16LE(i))opaque.push([(i-6)/8,png.readUInt16LE(i)]);
  assert.deepEqual(opaque,[[63*8192+4095,32768]]);
  console.log('PASS M-01 single translucent pixel pastes at native 8K density');
  await shot('drawing-clipboard-single-fixed');
});
