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
  const result=await post(url+'/paint/commands',{revision:(await read()).revision,operations:[
    ...['源稿','海报','送印'].map((name,i)=>edit(['source','poster','delivery'][i],'create',{
      patch:{name,width:8192,height:512,bitDepth:16}})),
    edit('source','addLayer',{kind:'gradient',layerId:'ramp',patch:{gradient:{
      kind:'linear',start:[0,0],end:[1,0],colors:['#ff7722','#2277ee'],alpha:[0,1]}}}),
    edit('source','addLayer',{kind:'pixel',layerId:'ink'}),
    edit('source','stroke',{target:'pixels',layerId:'ink',stroke:{uv:true,opacity:1,color:'#ef2244',
      erase:false,rect:[.5,.48,.5+3/8192,.52]}}),
    edit('source','updateLayer',{layerId:'ink',patch:{locked:true}}),
    edit('source','placeDocument',{target:'poster',newLayerId:'link'}),
    edit('poster','placeDocument',{target:'delivery',newLayerId:'nested'}),
    edit('delivery','updateLayer',{layerId:'nested',patch:{locked:true}})
  ]});
  assert.equal(result.status,200,result.ok?undefined:await result.text());
  const before=await read();
  const png=async(doc,documentId)=>{
    const res=await post(base+'/api/projects/'+doc.id+'/paint/image-export',{documentId,revision:doc.revision});
    assert.equal(res.status,200);
    return Buffer.from(await res.arrayBuffer());
  };
  const source=await png(before,'source');
  const meta=await sharp(source).metadata();
  assert.deepEqual([meta.width,meta.height,meta.depth],[8192,512,'ushort']);
  assert.ok(source.equals(await png(before,'poster')));
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=drawing]').click({timeout:45000});
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=editor.getByLabel('图像文档画布',{exact:true});
  await editor.getByRole('tab',{name:'送印',exact:true}).click();
  await editor.locator('.document-image-stage[data-preview-size="4096"] canvas[width="4096"]').first().waitFor();
  const box=await canvas.boundingBox();
  await editor.getByRole('button',{name:'矩形选区',exact:true}).click();
  await page.mouse.move(box.x+.2*box.width,box.y+.1*box.height);await page.mouse.down();
  await page.mouse.move(box.x+.6*box.width,box.y+.9*box.height,{steps:6});await page.mouse.up();
  await editor.locator('.document-selection-actions').waitFor();
  await page.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data,'drawing-linked-export.png')});
  const download=page.waitForEvent('download');
  await editor.getByRole('button',{name:'导出当前图像 PNG',exact:true}).click();
  const file=await download;
  assert.equal(file.suggestedFilename(),'送印.png');
  assert.ok(source.equals(await readFile(await file.path())),'selection must not crop or quantize the linked PNG');
  assert.equal((await read()).revision,before.revision);
  console.log('PASS M-01 linked 8K gradient and three-pixel mark through two locked boards with a selection');

  const job=await (await post(url+'/paint/backup',{requestId:'linked-output',revision:before.revision})).json();
  const saved=await until(async()=>{
    const state=await (await fetch(url+'/jobs/'+job.id)).json();
    if(state.status==='failed')throw Error(state.error);
    return state.status==='completed'&&state;
  },'备份关联画板');
  const archive=await fetch(new URL(saved.archiveUrl,base));
  assert.equal(archive.status,200);
  const opened=await fetch(base+'/api/projects/paint-import',{method:'POST',
    headers:{Origin:base,'Content-Type':'application/zip'},body:await archive.arrayBuffer()});
  assert.equal(opened.status,201);
  const restored=await opened.json();
  assert.deepEqual(restored.paint.imageDocuments,before.paint.imageDocuments);
  assert.ok(source.equals(await png(restored,'delivery')));
  console.log('PASS M-01 backup and reopen preserve 16-bit linked PNG byte for byte');
});
