// node tests/workspace-appearance-integration.mjs --drawing-boards-m01
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {unzipSync} from 'three/addons/libs/fflate.module.js';

export async function checkDrawingBoards({browser,origin,api,id,evidence,until}){
  const route='/api/projects/'+id,initial=await api(route);
  const op=(action,args)=>({op:'image',action,documentId:'design',...args});
  const paint=async()=> (await api(route)).paint.imageDocuments;
  const comp={name:'亮色',visibility:true,position:false,appearance:false};
  const before=await api(route+'/paint/commands',{revision:initial.revision,operations:[
    op('create',{patch:{name:'标题',width:512,height:256}}),
    op('addLayer',{kind:'pixel',layerId:'ink',patch:{name:'橙底'}}),
    op('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.4,.4,.6,.6],opacity:1,color:'#ff6633',erase:false}}),
    op('createMask',{layerId:'ink',reveal:true}),
    op('groupLayers',{layerId:'badge',layerIds:['ink'],patch:{name:'标志组'}}),
    op('saveComp',{patch:comp}),
    op('create',{documentId:'poster',patch:{name:'海报',width:512,height:512}}),
    op('addLayer',{documentId:'poster',layerId:'base',kind:'pixel'})
  ]});
  const page=await browser.newPage({viewport:{width:1570,height:970}}),errors=[];
  page.setDefaultTimeout(16000);page.on('pageerror',e=>errors.push(e.message));
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const button=name=>page.getByRole('button',{name,exact:true});
  const menu=name=>page.getByRole('menuitem',{name,exact:true});
  const tab=name=>editor.getByRole('tab',{name,exact:true});
  const undo=async()=>{
    await editor.getByLabel('图像文档画布',{exact:true}).focus();
    await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+'+z');
  };
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png')});
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=drawing]').click({timeout:35000});
    await tab('标题').click();
    const group=page.locator('[data-image-layer-id=badge] .document-layer-name:visible');
    await group.click({button:'right'});
    await menu('复制到画板').click();await menu('海报').click();
    await editor.getByRole('tab',{name:'海报',selected:true}).waitFor();
    const copied=await api(route),[,root,child]=copied.paint.imageDocuments.poster.layers;
    assert.equal(copied.revision,before.revision+1);
    assert.equal(root.kind,'group');assert.equal(child.parentId,root.id);
    assert.equal(child.maskEnabled,true);assert.equal(child.strokes.length,1);
    await undo();
    await until(async()=>(await paint()).poster.layers.length===1,'撤销跨板复制');
    await tab('海报').click();
    await button('画板总览').click();await button('关联至当前画板 标题').click();
    await until(async()=>(await paint()).poster.layers[1]?.embedded?.documentId==='design','置入关联画板');
    console.log('PASS M-01 copy editable group, undo, linked instance');
    await tab('标题').click();
    const ctl=name=>editor.getByRole('button',{name,exact:true});
    await ctl('图层复合').click();
    await editor.getByLabel('复合名称').fill(comp.name);
    await button('隐藏 标志组').click();
    await editor.locator('[data-comp-status="已修改"]').waitFor();
    await shot('board-dirty');
    const snapshot=await api(route);
    await button('画板总览').click();await button('批量导出…').click();
    const dialog=page.getByRole('dialog',{name:'批量导出画板'});
    await button('选全部复合').click();await shot('board-export');
    const pending=page.waitForEvent('download');
    await button('导出 ZIP').click();
    const downloaded=await pending;
    assert.ok(downloaded.url().includes(route+'/paint/board-archive/'));
    const zip=unzipSync(await fs.readFile(await downloaded.path()));
    assert.equal((await fetch(downloaded.url())).status,404,'download capability is consumed once');
    assert.deepEqual(Object.keys(zip).sort(),['标题.png','标题 - 亮色.png','海报.png'].sort());
    for(const [name,data] of Object.entries(zip)){
      const single=await fetch(origin+route+'/paint/image-export',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({revision:snapshot.revision,documentId:name==='海报.png'?'poster':'design',comp:name==='标题 - 亮色.png'?comp.name:undefined})});
      assert.equal(single.status,200);
      assert.ok(Buffer.from(data).equals(Buffer.from(await single.arrayBuffer())),name+' matches the standalone PNG');
      const {data:pixels,info}=await sharp(data).ensureAlpha().raw().toBuffer({resolveWithObject:true});
      assert.equal(info.width,512);assert.equal(info.height,name==='海报.png'?512:256);
      assert.equal(pixels[(info.height/2*info.width+256)*4+3],name==='标题 - 亮色.png'?255:0);
    }
    const response=await fetch(origin+route+'/paint/board-archive',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:snapshot.revision,pngDepth:16,items:[{documentId:'design',comp:comp.name}]})});
    assert.equal(response.status,200);
    const [progress,ready]=(await response.text()).trim().split('\n').map(line=>JSON.parse(line));
    assert.equal(progress.index,0);
    assert.ok(ready.download);
    const suffix='/paint/board-archive/'+ready.download;
    assert.equal((await fetch(origin+'/api/extension-output/'+ready.download)).status,404);
    assert.equal((await fetch(origin+'/api/projects/other'+suffix)).status,404);
    const success=await fetch(origin+route+suffix);
    assert.equal(success.status,200);
    const archive=unzipSync(new Uint8Array(await success.arrayBuffer()));
    assert.equal(archive['标题 - 亮色.png'][24],16,'PNG bit depth');
    assert.equal((await api(route)).revision,snapshot.revision);
    await button('画板总览').click();await button('批量导出…').click();
    // Small PNGs can complete before the second click. Hold one real request
    // until Cancel has aborted it, then verify no next export or ZIP follows.
    const release=Promise.withResolvers(),done=Promise.withResolvers();
    let requests=0,downloads=0;
    page.on('download',()=>downloads++);
    await page.route('**/paint/board-archive',async route=>{
      requests++;
      await release.promise;
      try{await route.continue();}finally{done.resolve();}
    });
    const request=page.waitForRequest(req=>req.url().endsWith('/paint/board-archive'));
    await button('导出 ZIP').click();await request;
    try{await dialog.getByRole('button',{name:'取消'}).click();}
    finally{release.resolve();}
    await done.promise;await dialog.waitFor({state:'hidden'});
    assert.equal(requests,1);assert.equal(downloads,0);
    assert.deepEqual(errors,[]);
    console.log('PASS M-01 dirty comp, multi-board ZIP with saved comp, cancellation and unchanged revision');
  }catch(error){
    console.error(errors,(await page.locator('body').innerText()).slice(-450));
    await shot('board-failure');throw error;
  }finally{await page.close();}
}
