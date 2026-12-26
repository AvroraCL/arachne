// node tests/workspace-appearance-integration.mjs --render-drawing-m01
import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkRenderDrawing({browser,origin,api,id,evidence,until}){
  const route='/api/projects/'+id,doc=await api(route);
  const camera={projection:'perspective',eye:[1.5,1.3,1.7],target:[0,.37,.06],up:[0,1,0],fov:38,orthoHeight:1.55};
  const submitted=await api(route+'/paint/render',{revision:doc.revision,requestId:'render-into-drawing',
    settings:{width:384,height:256,samples:2,transparent:true,camera}});
  const job=await until(async()=>{
    const current=await api(route+'/jobs/'+submitted.id);
    if(['failed','interrupted','cancelled'].includes(current.status))throw Error(current.error);
    return current.status==='completed'&&current;
  },'M-01 渲染',180000);
  console.log('PASS render',job.renderUrl);
  const page=await browser.newPage({viewport:{width:1680,height:1000}}),errors=[];
  page.setDefaultTimeout(15000);
  page.on('pageerror',error=>errors.push(error.message));
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=modeling]').click();
    await page.locator('.editor-area[data-editor=viewport]:visible').first().getByRole('button',{name:'编辑器类型',exact:true}).click();
    await page.getByRole('listbox').getByRole('option',{name:'渲染结果',exact:true}).click();
    const response=page.waitForResponse(res=>res.url().endsWith('/paint/render-to-image'));
    await page.getByRole('button',{name:'送至绘制'}).click();
    const result=await response;
    assert.ok(result.ok(),result.ok()?'':(await result.text()).slice(0,220));
    const {documentId,layerId,asset}=await result.json(),saved=await api(route);
    const image=saved.paint.imageDocuments[documentId];
    assert.deepEqual([image.width,image.height],[384,256]);
    assert.equal(image.layers.find(l=>l.kind==='image').asset,asset.id);
    assert.equal(image.layers.find(l=>l.id===layerId).kind,'pixel');
    assert.equal(saved.revision,doc.revision+1);
    assert.deepEqual(saved.paint.layers,doc.paint.layers);
    await page.locator('.document-image-stage:visible').waitFor();
    await page.getByText(image.name,{exact:true}).filter({visible:true}).first().waitFor();
    const comparison=await page.evaluate(async urls=>{
      const pixels=await Promise.all(urls.map(async url=>{
        const bitmap=await createImageBitmap(await (await fetch(url)).blob());
        const canvas=new OffscreenCanvas(bitmap.width,bitmap.height),ctx=canvas.getContext('2d');
        ctx.drawImage(bitmap,0,0);
        return ctx.getImageData(0,0,bitmap.width,bitmap.height).data;
      }));
      return {visible:pixels[0].some((v,i)=>i%4===3&&v>0),
        identical:pixels[0].every((v,i)=>v===pixels[1][i])};
    },[job.renderUrl,route+'/paint/assets/'+asset.id]);
    assert.deepEqual(comparison,{visible:true,identical:true});
    const stale=await fetch(origin+route+'/paint/render-to-image',{method:'POST',
      headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:doc.revision,jobId:job.id})});
    assert.equal(stale.status,409);
    assert.equal((await api(route)).revision,saved.revision);
    await page.screenshot({path:path.join(evidence,'render-drawing.png')});
    const undo=await api(route+'/paint/undo',{revision:saved.revision});
    assert.ok(!undo.paint.imageDocuments?.[documentId]);
    assert.deepEqual(errors,[]);
    console.log('PASS M-01 render to editable document, preserved scene and undo');
  }finally{await page.close();}
}
