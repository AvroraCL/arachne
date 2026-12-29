// node tests/workspace-appearance-integration.mjs --drawing-bitmap-mask-m01
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import {checkMaskSelection} from './drawing-mask-selection-m01.mjs';

export async function checkDrawingBitmapMask({browser,origin,api,id,evidence,until}){
  const url='/api/projects/'+id,base=await api(url),documentId='bitmap';
  const marks=base.paint.layers.find(layer=>layer.name.includes('丝印与腿号')).mask;
  // Calibrated transparent swatches underneath the original M-01 stencil.
  const rgba=Buffer.alloc(512*256*4);
  for(let p=0;p<512*256;p++)rgba.set(p%512<256?[255,0,0,255]:[0,255,0,128],p*4);
  const bytes=await sharp(rgba,{raw:{width:512,height:256,channels:4}}).png().toBuffer();
  const {document:imported,asset}=await api(url+'/paint/assets',{revision:base.revision,
    name:'双色透明标尺.png',data:bytes.toString('base64')});
  const op=(action,fields)=>({op:'image',documentId,action,...fields});
  await api(url+'/paint/commands',{revision:imported.revision,operations:[
    op('create',{patch:{width:512,height:256,name:'图片蒙版'}}),
    op('addLayer',{kind:'pixel',layerId:'ink',patch:{name:'橙色'}}),
    op('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.25,.25,.75,.75],opacity:1,color:'#ff6633',erase:false}}),
    op('addLayer',{kind:'image',layerId:'mark',patch:{
      asset:marks,name:'M-01 丝印',scale:1,x:492/4096,y:3880/4096,blend:'screen'}})
  ]});
  const page=await browser.newPage({viewport:{width:1570,height:970}}),errors=[];
  page.setDefaultTimeout(13000);page.on('pageerror',e=>errors.push(e.message));
  const layer=async()=>(await api(url)).paint.imageDocuments[documentId].layers.find(l=>l.id==='ink');
  const menu=name=>page.getByRole('menuitem',{name,exact:true});
  const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
  const mask=button(page,'选择蒙版 橙色');
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png'),animations:'disabled'});
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  async function choose(replace,cancel=false){
    const action=replace?'替换蒙版底图':'从图片添加蒙版';
    await (replace?mask:page.locator('[data-image-layer-id=ink] .document-layer-select')).click({button:'right'});
    await menu(action).click();
    const dialog=page.getByRole('dialog',{name:action,exact:true});
    if(!replace){
      await button(dialog,'工程图片').click();
      await page.getByRole('option',{name:/双色透明标尺/}).click();
    }else{
      assert.match(await dialog.innerText(),/保留原有笔触/);
      await button(dialog,'蒙版来源').click();
      await page.getByRole('option',{name:'透明度',exact:true}).click();
    }
    await dialog.getByLabel('蒙版底图预览').waitFor();
    await shot('mask-source-'+(replace?'alpha':'gray'));
    await button(dialog,cancel?'取消':replace?'替换底图':'添加蒙版').click();
    await dialog.waitFor({state:'hidden'});
  }
  async function exported(){
    await mask.click({button:'right'});
    const [file]=await Promise.all([
      page.waitForEvent('download'),
      page.waitForResponse(r=>r.url().endsWith('/paint/image-export')).then(async response=>{
        if(!response.ok())assert.fail((await response.text()).slice(0,220));
      }),
      menu('导出蒙版 PNG').click()
    ]);
    assert.equal(file.suggestedFilename(),'橙色-蒙版.png');
    const input=sharp(await fs.readFile(await file.path()));
    const meta=await input.metadata();
    assert.deepEqual([meta.width,meta.height,meta.channels],[512,256,1]);
    const data=await input.greyscale().raw().toBuffer();
    return [64,448].map(x=>data[128*512+x]);
  }
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=drawing]').click({timeout:35000});
    await editor.getByRole('tab',{name:'图片蒙版'}).click();
    await choose(false);
    await until(async()=>(await layer()).maskRaster?.channel==='gray','从工程图片添加灰度蒙版');
    const ink=await layer();
    assert.equal(ink.maskRaster.asset,asset.id);
    assert.equal(ink.maskEnabled,true);assert.equal(ink.maskBase,0);
    assert.deepEqual(await exported(),[76,75]);
    const rev=(await api(url)).revision;
    await choose(true,true);
    assert.equal((await api(url)).revision,rev);
    await mask.click({modifiers:['Shift']});
    await until(async()=>!(await layer()).maskEnabled,'停用蒙版');
    await choose(true);
    await until(async()=>(await layer()).maskRaster?.channel==='alpha','替换为透明度底图');
    assert.equal((await layer()).maskEnabled,false);
    assert.match(await mask.getAttribute('title'),/已停用/);
    assert.notEqual(await mask.evaluate(el=>getComputedStyle(el,'::before').content),'none');
    assert.deepEqual(await exported(),[255,128]);
    await editor.getByLabel('图像文档画布',{exact:true}).focus();
    await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+'+z');
    await until(async()=>(await layer()).maskRaster?.channel==='gray','撤销蒙版替换');
    assert.deepEqual(await exported(),[76,75]);
    const target=page.locator('[data-image-layer-id=mark] .document-layer-select');
    const alternative=button(page,'选择蒙版 M-01 丝印');
    const states=async()=>{
      const layers=(await api(url)).paint.imageDocuments[documentId].layers;
      assert.deepEqual(layers.map(l=>l.id),['ink','mark']);
      return layers;
    };
    const undo=async()=>{
      await editor.getByLabel('图像文档画布',{exact:true}).focus();
      await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+'+z');
    };
    await mask.click({button:'right'});await menu('复制蒙版').click();
    await target.click({button:'right'});await menu('粘贴蒙版').click();
    await alternative.waitFor();
    const pasted=await states();
    for(const l of pasted){assert.deepEqual(l.maskRaster,ink.maskRaster);assert.equal(l.maskEnabled,false);}
    await undo();
    await alternative.waitFor({state:'hidden'});
    await page.keyboard.down('Alt');
    try{await mask.dragTo(target);}finally{await page.keyboard.up('Alt');}
    await alternative.waitFor();
    assert.deepEqual(await states(),pasted);
    await mask.dragTo(target);
    const prompt=page.getByRole('dialog',{name:'替换蒙版'});
    await prompt.waitFor();
    await shot('mask-transfer');
    await button(prompt,'取消').click();
    assert.deepEqual(await states(),pasted);
    await mask.dragTo(target);await button(prompt,'替换蒙版').click();
    await mask.waitFor({state:'hidden'});
    const moved=await states();
    assert.equal(moved[0].maskRaster,undefined);assert.deepEqual(moved[1],pasted[1]);
    await undo();
    await mask.waitFor();
    assert.deepEqual(await states(),pasted);
    // Work from the actual M-01 image layer. The pasted mask is disabled
    // but must stay registered with the artwork until it is unlinked.
    const board=editor.getByLabel('图像文档画布',{exact:true});
    const mark=page.locator('[data-image-layer-id=mark]');
    const link=mark.locator('.document-layer-mask-link');
    const unchanged=(await api(url)).revision;
    await alternative.click({modifiers:['Alt']});
    await board.focus();
    await page.keyboard.press('v');
    await editor.getByText('与图层一起移动',{exact:true}).waitFor();
    assert.equal((await api(url)).revision,unchanged);
    await page.keyboard.press('Shift+ArrowRight');
    const linked=await until(async()=>{
      const [,l]=await states();return l.maskTransform&&l;
    },'选中已链接蒙版后图层和蒙版一起移动');
    assert.equal(linked.x,pasted[1].x+10/4096);
    assert.deepEqual(linked.maskTransform,[1,0,0,1,10/4096,0]);
    assert.equal(linked.maskEnabled,false);
    await undo();
    await until(async()=>!(await states())[1].maskTransform,'撤销联动');
    await link.click();
    await until(async()=>(await states())[1].maskLinked===false,'解除链接');
    await alternative.click();
    await button(editor,'移动图层').click();
    const press=k=>page.keyboard.press(k),mod=process.platform==='darwin'?'Meta':'Control';
    const single=editor.getByText('仅移动蒙版',{exact:true});
    await single.waitFor();
    const baseline=await states();
    async function delayedNudges(interrupt,modifier=''){
      const pattern='**/paint/commands';
      let release;
      const held=new Promise(resolve=>{release=resolve;});
      const block=async route=>{await held;await route.continue();};
      await page.route(pattern,block,{times:1});
      const arriving=page.waitForRequest(req=>req.url().endsWith('/paint/commands'));
      try{
        await board.press(modifier+'ArrowRight');await arriving;
        await press(modifier+'ArrowRight');await press(modifier+'Shift+ArrowDown');await interrupt();
      }finally{release();}
    }
    async function maskOffset(x,y){
      const expected=structuredClone(baseline);
      if(x||y)expected[1].maskTransform=[1,0,0,1,x/4096,y/4096];
      await until(async()=>{
        const offset=(await states())[1].maskTransform;
        return (offset?.[4]??0)===x/4096&&(offset?.[5]??0)===y/4096;
      },'蒙版位移 '+x+', '+y);
      await single.waitFor();
      assert.deepEqual(await states(),expected);
    }
    await delayedNudges(undo);
    await maskOffset(2,0);
    await press(mod+'+Shift+z');await maskOffset(2,10);await shot('mask-nudges');
    for(const x of [2,1,0]){await undo();await maskOffset(x,0);}
    await delayedNudges(()=>press('Escape'));
    await maskOffset(1,0);await undo();await maskOffset(0,0);
    console.log('PASS delayed detached mask nudges, immediate undo, redo, cancellation and intact original image');
    async function copies(count){
      const stack=await until(async()=>{
        const rows=(await api(url)).paint.imageDocuments[documentId].layers;
        return rows.length===baseline.length+count&&rows;
      },'复制图层数量 '+count);
      await page.waitForFunction(n=>document.querySelectorAll('.document-layer-row[data-image-layer-id]').length===n,stack.length);
      assert.deepEqual(stack.slice(0,2),baseline);
      return stack.slice(2);
    }
    await target.click();
    await delayedNudges(undo,'Alt+');
    const pair=await copies(2);
    assert.deepEqual(pair.map(l=>(l.x-baseline[1].x)*4096),[1,2]);
    await press(mod+'+Shift+z');
    const trio=await copies(3);
    assert.deepEqual(trio.slice(0,2),pair);
    assert.equal((trio[2].y-baseline[1].y)*4096,10);
    await shot('mask-copies');
    for(const n of [2,1,0]){await undo();await copies(n);}
    await target.click();
    await delayedNudges(()=>alternative.click(),'Alt+');
    await single.waitFor();await copies(1);
    assert.equal(await alternative.getAttribute('aria-pressed'),'true');
    await undo();await copies(0);await single.waitFor();
    console.log('PASS queued layer copies finish before undo, mask focus interrupts remaining duplicates');
    await button(editor,'变换蒙版').click();
    const box=editor.locator('.document-layout-outline');
    const frame=await board.boundingBox(),outline=await box.evaluate(node=>{
      const {width,height}=node.getBBox();
      return {width,height};
    });
    assert.ok(Math.abs(outline.width-frame.width)<1&&Math.abs(outline.height-frame.height)<1,
      JSON.stringify({outline,frame}));
    await shot('mask-transform');
    await page.keyboard.press('Escape');
    const drag=async()=>{
      const x=frame.x+frame.width*.34,y=frame.y+frame.height*.5;
      await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x+frame.width*.08,y,{steps:4});await page.mouse.up();
    };
    await drag();
    const shifted=await until(async()=>{
      const [,l]=await states();return l.maskTransform&&l;
    },'拖动独立蒙版');
    assert.ok(shifted.maskTransform[4]>0);
    assert.equal(shifted.x,pasted[1].x);
    assert.equal(shifted.maskLinked,false);
    assert.deepEqual(shifted.maskRaster,ink.maskRaster);
    await alternative.click({modifiers:['Shift']});
    await until(async()=>(await states())[1].maskEnabled,'恢复蒙版');
    await mark.locator('.document-layer-mask:not([data-disabled])').waitFor();
    assert.equal(await alternative.evaluate(el=>getComputedStyle(el,'::before').content),'none');
    await link.click();
    await until(async()=>(await states())[1].maskLinked!==false,'重新链接蒙版');
    await editor.getByText('与图层一起移动',{exact:true}).waitFor();
    assert.ok(await button(editor,'联合变换').isEnabled());
    await drag();
    const relinked=await until(async()=>{
      const [,l]=await states();return l.x!==shifted.x&&l;
    },'重新链接后一起移动');
    assert.equal(relinked.maskEnabled,true);
    assert.ok(Math.abs((relinked.x-shifted.x)-(relinked.maskTransform[4]-shifted.maskTransform[4]))<1e-10);
    await undo();
    await until(async()=>(await states())[1].x===shifted.x,'撤销联动拖动');
    assert.deepEqual((await states())[1].maskTransform,shifted.maskTransform);
    await checkMaskSelection({page,editor,url,api,until,asset:asset.id,marks,rect:ink.maskRaster.rect,shot});
    assert.deepEqual(errors,[]);
    console.log('PASS M-01 grayscale and alpha sources, PNG, disabled masks, paste, Alt-copy, move, linked nudge and drag, detached bitmap frame, cancellation and undo');
  }catch(error){
    console.error(errors,(await page.locator('body').innerText()).slice(-390));
    await shot('mask-source-failure');throw error;
  }finally{await page.close();}
}
