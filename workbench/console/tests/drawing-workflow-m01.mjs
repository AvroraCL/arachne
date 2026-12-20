// node tests/workspace-appearance-integration.mjs --drawing-workflow-m01
import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkDrawingWorkflow({browser,origin,api,id,evidence}){
  const route='/api/projects/'+id,original=await api(route);
  const op=(action,args)=>({op:'image',action,documentId:'doc',...args});
  await api(route+'/paint/commands',{revision:original.revision,operations:[
    op('create',{patch:{width:4096,height:4096}}),
    ...['bottom','top'].flatMap((layerId,i)=>[
      op('addLayer',{layerId,kind:'pixel',patch:{name:i?'上层':'下层'}}),
      op('stroke',{layerId,target:'pixels',stroke:{uv:true,rect:[.25,.25,.6,.6],opacity:1,color:i?'#2277dd':'#000000',erase:false}})
    ])
  ]});
  const page=await browser.newPage({viewport:{width:1440,height:940}}),errors=[];
  page.setDefaultTimeout(8500);page.on('pageerror',e=>errors.push(e.message));
  const mod=process.platform==='darwin'?'Meta':'Control';
  const ed=page.locator('.editor-area[data-editor=image]:visible').first(),cv=ed.getByLabel('图像文档画布',{exact:true});
  const ctl=n=>ed.getByRole('button',{name:n,exact:true});
  const eye=n=>page.locator('[data-flow="image.visibility.'+n+'"]');
  const menu=n=>page.getByRole('menuitem',{name:n,exact:true});
  const layers=async()=>(await api(route)).paint.imageDocuments.doc.layers;
  async function waitFor(test){
    for(let i=0;i<60;i++){
      const items=await layers();if(test(items))return items;
      await page.waitForTimeout(120);
    }
    throw Error('Not saved: '+test+' '+await page.locator('#status').textContent());
  }
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png'),animations:'disabled'});
  try{
    await page.goto(origin+'/paint.html?project='+id);await page.locator('[data-area-mode=drawing]').click();
    await cv.waitFor();await ctl('移动图层').click();
    await cv.click({button:'right'});
    await menu('下层').waitFor();
    assert.deepEqual(await page.getByRole('menuitem').allInnerTexts(),['上层','下层']);
    await menu('下层').click();
    await page.locator('[data-flow="image.select.bottom"][aria-pressed=true]').waitFor();
    console.log('PASS stacked native hit test');
    await ctl('画笔').click();await cv.focus();await page.keyboard.press(mod+'+t');
    await ctl('参考点 左中').click();
    await cv.click({button:'right',force:true});await menu('水平翻转').click();
    const grid=ed.locator('.layout-pivot-grid');
    assert.ok(await grid.evaluate(el=>Array.from(el.children).every(b=>b.offsetHeight===8)));
    await page.waitForTimeout(500);
    await shot('drawing-transform');await ctl('应用').click();
    const flipped=await waitFor(rows=>rows[0].strokes.length===2);
    const mirror=flipped[0].strokes[1].transformUV;
    assert.deepEqual(mirror.scale,[-1,1]);assert.equal(mirror.pivot[0],.25);
    await cv.focus();await page.keyboard.press(mod+'+z');
    await waitFor(rows=>rows[0].strokes.length===1);
    console.log('PASS brush shortcut, reference, flip, undo');
    const solo=async()=>eye('bottom').click({modifiers:['Alt']});
    await solo();await waitFor(rows=>rows[0].visible&&!rows[1].visible);
    await solo();await waitFor(rows=>rows.every(l=>l.visible));
    const a=await eye('top').boundingBox(),b=await eye('bottom').boundingBox();
    await page.mouse.move(a.x+10,a.y+12);await page.mouse.down();
    await page.mouse.move(b.x+10,b.y+12,{steps:5});await page.mouse.up();
    await waitFor(rows=>rows.every(l=>!l.visible));
    await cv.focus();await page.keyboard.press(mod+'+z');
    await waitFor(rows=>rows.every(l=>l.visible));
    console.log('PASS isolate, restore, sweep and one-step undo');
    await page.locator('[data-flow="image.select.bottom"]').click({button:'right'});
    await menu('颜色标签').click();await menu('橙色').click();
    await waitFor(rows=>rows[0].colorTag==='orange');
    await page.getByRole('button',{name:'图层缩略图大小'}).click();await menu('大缩略图').click();
    await page.getByRole('button',{name:'锁定位置',exact:true}).click();
    await waitFor(rows=>rows[0].positionLocked);
    await page.reload();await page.locator('[data-area-mode=drawing]').click();
    await eye('bottom').waitFor();
    assert.equal(await page.locator('.document-layer-row .document-layer-thumb').first().evaluate(el=>el.offsetWidth),46);
    assert.ok((await layers())[0].positionLocked);
    console.log('PASS position lock, color tag, large thumbnails and reload');
    assert.deepEqual(errors,[]);
  }catch(e){await shot('drawing-failure');console.error(errors);throw e;}
}
