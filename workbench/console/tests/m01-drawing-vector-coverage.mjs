import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,data,until})=>{
  const url=base+'/api/projects/'+project;
  const headers={Origin:base,'Content-Type':'application/json'};
  const post=(url,body)=>fetch(url,{method:'POST',headers,body:JSON.stringify(body)});
  const read=async()=> (await fetch(url)).json();
  const edit=(documentId,action,fields)=>({op:'image',documentId,action,...fields});
  const width=8192,height=512;
  const board=(id,name)=>edit(id,'create',{patch:{name,width,height,bitDepth:16}});
  const rectangle=(size,color)=>({kind:'rectangle',width:size,height:size,fill:color,stroke:null,strokeWidth:0,cornerRadius:0});
  const result=await post(url+'/paint/commands',{revision:(await read()).revision,operations:[
    edit('resize','create',{patch:{name:'非等比缩放',width:512,height:256,bitDepth:16}}),
    edit('resize','addLayer',{layerId:'turned',kind:'shape',patch:{
      name:'旋转矩形',shape:rectangle(32,'#2d8dff'),scale:32/4096,rotation:90,stretch:[1,.5]}}),
    edit('resize','addLayer',{layerId:'tip',kind:'shape',patch:{
      name:'缩放描边',x:.48,scale:32/4096,
      shape:{...rectangle(32,null),kind:'path',stroke:'#ef7722',strokeWidth:2,
        geometry:{closed:false,anchors:[[.5,0],[.5,1]].map(point=>({point}))}}}}),
    edit('resize','resizeImage',{patch:{width:256,height:512}}),
    board('source','原始矢量'),board('print','镜像送印'),board('paths','钢笔描边'),
    edit('paths','addLayer',{layerId:'outline',kind:'shape',patch:{
      name:'拉伸路径',scale:32/4096,stretch:[-8,.125],shape:{...rectangle(32,'#2d8dff'),kind:'path',
        geometry:{closed:true,anchors:[[0,0],[1,0],[1,1],[0,1]].map(point=>({point}))}}}}),
    edit('paths','addLayer',{layerId:'hair',kind:'shape',patch:{
      name:'单像素描边',scale:32/4096,stretch:[8,.125],x:.5+.5/8192,y:.5-64/8192,
      shape:{...rectangle(32,null),kind:'path',stroke:'#ef7722',strokeWidth:.0625,
        geometry:{closed:false,anchors:[[.5,0],[.5,1]].map(point=>({point}))}}}}),
    edit('source','addLayer',{layerId:'bar',kind:'shape',patch:{
      name:'拉伸矩形',shape:rectangle(32,'#2d8dff'),scale:32/4096,stretch:[8,.125]}}),
    edit('source','addLayer',{layerId:'hair',kind:'shape',patch:{
      name:'细线',shape:rectangle(1,'#ef7722'),scale:1/4096,stretch:[8,.125],y:.5-32.5/8192}}),
    edit('source','copyToDocument',{target:'print',layerIds:['bar','hair'],copyIds:['copy','mark']}),
    edit('print','updateLayer',{layerId:'copy',patch:{stretch:[-8,.125]}})
  ]});
  assert.equal(result.status,200,result.ok?'':await result.text());
  const before=await read();
  const png=async(doc,documentId)=>{
    const res=await post(base+'/api/projects/'+doc.id+'/paint/image-export',{documentId,revision:doc.revision});
    assert.equal(res.status,200);
    return Buffer.from(await res.arrayBuffer());
  };
  const source=await png(before,'source');
  assert.equal(source[24],16);
  assert.ok(source.equals(await png(before,'print')));
  const raster=async bytes=>sharp(bytes,{ignoreIcc:true}).ensureAlpha().toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
  const pixels=await raster(source);
  function alpha(data,x,y){return data.readUInt16LE(8*((height/2+y)*width+width/2+x)+6);}
  // Each pixel centre in the 512 × 8 rectangle is fully covered. No
  // extra fringe may cross its edges, even at the original tile seam.
  for(let y=-5;y<=4;y++)for(let x=-289;x<=288;x++){
    const inside=x>=-256&&x<256&&y>=-4&&y<4;
    assert.equal(alpha(pixels,x,y),inside?65535:0,'alpha at '+[x,y]);
  }
  for(let y=-34;y<=-32;y++)for(let x=-9;x<=8;x++){
    const inside=x>=-8&&x<8&&y===-33;
    assert.equal(alpha(pixels,x,y),inside?16384:0,'quarter pixel at '+[x,y]);
  }
  console.log('PASS M-01 8K mirrored rectangles and quarter-pixel coverage across a 16-bit board copy');
  const pathPNG=await png(before,'paths');
  const ink=await raster(pathPNG);
  for(let y=-5;y<=4;y++)for(let x=-289;x<=288;x++){
    assert.equal(alpha(ink,x,y),alpha(pixels,x,y),'mirrored path at '+[x,y]);
  }
  for(let y=-67;y<=-61;y++)for(let x=-32;x<=32;x++){
    assert.equal(alpha(ink,x,y),x===0?65535:0,'single-pixel stroke at '+[x,y]);
  }
  console.log('PASS M-01 mirrored paths match rectangle edges and a one-pixel pen stroke stays fully opaque');
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const tab=name=>ed.getByRole('tab',{name,exact:true});
  const button=name=>ed.getByRole('button',{name,exact:true});
  await tab('镜像送印').click();
  await ed.locator('.document-image-stage[data-preview-size="4096"] canvas[width="4096"]').first().waitFor();
  await button('实际像素').click();
  await page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,'drawing-stretched-rectangle.png')});
  const download=page.waitForEvent('download');
  await button('导出当前图像 PNG').click();
  const file=await download;
  assert.equal(file.suggestedFilename(),'镜像送印.png');
  assert.ok(source.equals(await readFile(await file.path())));
  assert.equal((await read()).revision,before.revision);
  await tab('钢笔描边').click();
  await ed.locator('.document-image-stage[data-preview-size="4096"] canvas[width="4096"]').first().waitFor();
  await button('实际像素').click();
  const penDownload=page.waitForEvent('download');
  await button('导出当前图像 PNG').click();
  const penFile=await penDownload;
  assert.equal(penFile.suggestedFilename(),'钢笔描边.png');
  assert.ok(pathPNG.equals(await readFile(await penFile.path())));
  await page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,'drawing-stretched-pen.png')});
  const field=name=>page.locator('.document-shape-properties input[aria-label="'+name+'"]:enabled');
  const select=id=>page.locator('[data-flow="image.select.'+id+'"]');
  const metrics=async()=>[Number(await field('宽度').inputValue()),Number(await field('高度').inputValue())];
  const canvas=ed.getByLabel('图像文档画布',{exact:true});
  await tab('非等比缩放').click();await select('turned').click();
  assert.deepEqual(await metrics(),[64,8]);
  await select('tip').click();
  assert.deepEqual(await metrics(),[16,64]);
  assert.equal(await field('描边宽度').inputValue(),'2');
  await tab('钢笔描边').click();await select('outline').click();
  assert.deepEqual(await metrics(),[512,8]);
  await tab('镜像送印').click();await select('mark').click();
  assert.deepEqual(await metrics(),[16,.25]);
  await select('copy').click();
  assert.deepEqual(await metrics(),[512,8]);
  await field('宽度').fill('128');await field('宽度').press('Enter');
  const changed=revision=>until(async()=>{
    const doc=await read();return doc.revision===revision+1&&doc;
  },'调整画板像素宽度');
  const resized=await changed(before.revision);
  assert.deepEqual(resized.paint.imageDocuments.print.layers[0].stretch,[-2,.125]);
  assert.deepEqual(resized.paint.imageDocuments.source,before.paint.imageDocuments.source);
  const row=await raster(await png(resized,'print'));
  for(let x=-256;x<=256;x++){
    assert.equal(alpha(row,x,0),x>=-64&&x<64?65535:0,'128 px mirror at '+x);
  }
  await until(async()=>Number(await field('宽度').inputValue())===128,'宽度面板回显');
  await page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,'drawing-board-pixel-size.png')});
  await canvas.press(process.platform==='darwin'?'Meta+z':'Control+z');
  const undone=await changed(resized.revision);
  assert.deepEqual(undone.paint.imageDocuments,before.paint.imageDocuments);
  assert.ok(source.equals(await png(undone,'print')));
  console.log('PASS M-01 128 px numeric width stays 128 px after mirroring, export and undo');
  const job=await (await post(url+'/paint/backup',{requestId:'shape-output',revision:undone.revision})).json();
  const saved=await until(async()=>{
    const state=await (await fetch(url+'/jobs/'+job.id)).json();
    if(state.status==='failed')throw Error(state.error);
    return state.status==='completed'&&state;
  },'备份矢量画板');
  const archive=await fetch(new URL(saved.archiveUrl,base));
  assert.equal(archive.status,200);
  const opened=await fetch(base+'/api/projects/paint-import',{method:'POST',
    headers:{Origin:base,'Content-Type':'application/zip'},body:await archive.arrayBuffer()});
  assert.equal(opened.status,201);
  const restored=await opened.json();
  assert.deepEqual(restored.paint.imageDocuments,before.paint.imageDocuments);
  assert.ok(source.equals(await png(restored,'print')));
  assert.ok(pathPNG.equals(await png(restored,'paths')));
  console.log('PASS M-01 exported and reopened 8K mirrored board matches the original PNG byte for byte');
});
