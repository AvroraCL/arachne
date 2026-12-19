// node tests/workspace-appearance-integration.mjs --material-copy-m01 --transform
import assert from 'node:assert/strict';
import path from 'node:path';

export async function checkMaterialCopy({browser,origin,api,id,evidence}){
  const route='/api/projects/'+id,initial=await api(route);
  const mask=initial.paint.layers.find(l=>l.name.includes('砂砾划痕'));
  const base=initial.paint.layers[0],documentId='existing',layerId='existing-layer';
  const asset=initial.paint.assets[mask.mask];
  const color=initial.paint.layers.find(l=>l.name.includes('丝印与腿号')).mask;
  const linked=initial.paint.layers[1];
  await api(route+'/paint/commands',{revision:initial.revision,operations:[
    {op:'image',action:'create',documentId,patch:{name:'原有画布'}},
    {op:'image',action:'addLayer',documentId,layerId,kind:'pixel',patch:{name:'原有笔触'}},
    {op:'image',action:'bind',documentId,materialLayerId:linked.id,channel:'color'},
    {op:'add',kind:'fill',patch:{name:'贴图与蒙版',maps:{color},mask:mask.mask}}
  ]});
  const original=await api(route);
  const page=await browser.newPage({viewport:{width:1440,height:940}});
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  page.setDefaultTimeout(12000);
  await page.goto(origin+'/paint.html?project='+id);
  const show=name=>page.locator('[data-area-mode='+name+']').click();
  const row=layer=>page.locator('#layers [data-layer-id="'+layer.id+'"]');
  const edit=page.getByRole('menuitem',{name:'在绘制工作区编辑副本',exact:true});
  const drawing=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=drawing.getByLabel('图像文档画布',{exact:true});
  const picker=drawing.locator('select[aria-label="图像文档"]');
  const noPreview=async()=>assert.equal(await page.locator('.drawing-material-source').count(),0);
  try{
    await show('material');
    await row(mask).locator('.layer-select').click();
    await show('drawing');
    await canvas.waitFor();
    await noPreview();
    assert.equal(await picker.inputValue(),documentId);
    assert.equal((await api(route)).revision,original.revision);
    console.log('PASS switch without reference or project change');
    await show('material');
    await row(base).locator('.layer-select').click({button:'right'});
    await edit.waitFor();
    assert.ok(await edit.isDisabled());
    await page.keyboard.press('Escape');
    await row(mask).locator('.layer-mask').click({button:'right'});
    await edit.waitFor();
    assert.ok(await edit.isEnabled());
    await page.getByRole('menu').filter({has:edit}).screenshot({animations:'disabled',path:path.join(evidence,'copyMenu.png')});
    await edit.click();
    await canvas.waitFor();
    await noPreview();
    const active=await picker.inputValue(),saved=await api(route);
    assert.notEqual(active,documentId);
    const copy=saved.paint.imageDocuments[active];
    assert.equal(saved.revision,original.revision+1);
    assert.equal(copy.layers[0].asset,mask.mask);
    assert.equal(copy.colorSpace,'linear');
    assert.deepEqual([copy.width,copy.height],[asset.width,asset.height]);
    assert.equal(copy.layers[1].kind,'pixel');
    assert.deepEqual(saved.paint.layers,original.paint.layers);
    assert.deepEqual(saved.paint.imageDocuments[documentId],original.paint.imageDocuments[documentId]);
    console.log('PASS mask',copy.name,copy.width,copy.height);
    await page.getByRole('button',{name:'画笔',exact:true}).first().click();
    const box=await canvas.boundingBox();
    await page.mouse.move(box.x+box.width*.45,box.y+box.height*.5);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width*.55,box.y+box.height*.6,{steps:6});
    await page.mouse.up();
    await page.waitForFunction(async ({route,revision})=>(await (await fetch(route)).json()).revision>revision,
      {route,revision:saved.revision},{polling:300});
    const painted=await api(route);
    assert.deepEqual(painted.paint.layers,original.paint.layers);
    assert.deepEqual(painted.paint.imageDocuments[documentId],original.paint.imageDocuments[documentId]);
    assert.notDeepEqual(painted.paint.imageDocuments[active].layers[1],copy.layers[1]);
    assert.deepEqual(painted.paint.assets[mask.mask],asset);
    console.log('PASS independent brush stroke');
    if(process.argv.includes('--transform'))await checkTransform({page,drawing,canvas,api,route,evidence,active,painted});
    const mapped=original.paint.layers.find(l=>l.name==='贴图与蒙版');
    for(const [item,where,expected] of [[mapped,'.layer-thumb-btn',color],[mapped,'.layer-mask',mask.mask],[linked,'.layer-select',null]]){
      await show('material');
      await row(item).locator(where).click({button:'right'});
      await edit.click();
      await canvas.waitFor();
      const current=await picker.inputValue(),updated=await api(route);
      assert.notEqual(current,documentId);
      assert.deepEqual(updated.paint.layers,original.paint.layers);
      const image=updated.paint.imageDocuments[current];
      if(expected){
        assert.equal(image.layers[0].asset,expected);
        assert.equal(image.colorSpace,expected===color?'srgb':'linear');
      }else assert.deepEqual(image.layers,original.paint.imageDocuments[documentId].layers);
      console.log('PASS copy',image.name,where);
    }
    assert.deepEqual(errors,[]);
  }catch(error){
    console.log((await page.locator('body').innerText()).slice(-460));
    await page.screenshot({path:path.join(evidence,'copyFailure.png')});
    throw error;
  }
}

async function checkTransform({page,drawing,canvas,api,route,evidence,active,painted}){
  const stats=page.locator('.texture-stats');
  // A 4K RGBA canvas alone retains 64 MiB even with an empty disk cache.
  await page.waitForFunction(()=>{
    const label=document.querySelector('.texture-stats span')?.textContent;
    const match=label?.match(/(\d+(?:\.\d+)?) (MiB|GiB)/);
    return match&&(match[2]==='GiB'||Number(match[1])>=64);
  });
  await stats.click();
  const panel=page.getByRole('region',{name:'贴图资源明细'});
  await panel.waitFor();
  assert.match(await stats.innerText(),/贴图内存.*(?:MiB|GiB)/);
  assert.match(await stats.innerText(),/磁盘缓存.*(?:MiB|GiB)/);
  const {width,height}=page.viewportSize();
  await page.screenshot({clip:{x:width-620,y:height-330,width:620,height:330},path:path.join(evidence,'resourceStats.png')});
  await page.keyboard.press('Escape');
  await drawing.getByRole('button',{name:'移动图层',exact:true}).click();
  const start=drawing.getByRole('button',{name:'联合变换',exact:true});
  await start.click();
  const toolbar=drawing.locator('.document-layout-options');
  const link=toolbar.getByRole('button',{name:'锁定宽高比'});
  const axis=name=>toolbar.locator('input[aria-label="'+name+'度缩放"]');
  async function enter(name,n){
    const field=axis(name).locator('..');
    await field.dblclick();
    const edit=field.getByLabel('输入数值',{exact:true});
    await edit.fill(String(n));await edit.press('Enter');
  }
  async function scales(){
    return Promise.all(['宽','高'].map(async k=>Number(await axis(k).inputValue())));
  }
  await enter('宽',120);
  assert.deepEqual(await scales(),[120,120]);
  await link.click();await enter('高',80);
  assert.deepEqual(await scales(),[120,80]);
  await link.click();await enter('宽',150);
  assert.deepEqual(await scales(),[150,100]);
  await link.click();await enter('高',75);
  await toolbar.screenshot({path:path.join(evidence,'transformBar.png')});
  await toolbar.getByRole('button',{name:'应用',exact:true}).click();
  const waitRevision=revision=>page.waitForFunction(async ({route,revision})=>(await (await fetch(route)).json()).revision>revision,
    {route,revision},{polling:300});
  await waitRevision(painted.revision);
  const saved=await api(route);
  const layer=doc=>doc.paint.imageDocuments[active].layers[1];
  assert.deepEqual(layer(saved).strokes.at(-1).transformUV.scale,[1.5,.75]);
  const measure=async doc=>{
    const id=layer(doc).id;
    const {bounds}=await api(route+'/paint/image-layout-probe',{revision:doc.revision,documentId:active,layerIds:[id]});
    const [x,y,r,b]=bounds[id];
    return [r-x,b-y];
  };
  const after=await measure(saved);
  console.log('PASS linked and independent W/H, relock, commit');
  await start.click();
  const edge=drawing.locator('[data-layout-handle=e]');
  await edge.waitFor();
  const box=await edge.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();await page.mouse.move(box.x+24,box.y+box.height/2,{steps:5});await page.mouse.up();
  const [sx,sy]=await scales();
  assert.ok(sx>100);assert.equal(sy,100);
  await toolbar.getByRole('button',{name:'取消',exact:true}).click();
  await canvas.focus();
  await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+'+z');
  await waitRevision(saved.revision);
  const restored=await api(route);
  assert.deepEqual(layer(restored),layer(painted));
  const before=await measure(restored);
  const ratios=after.map((size,i)=>size/before[i]);
  console.log('Rendered stroke width and height ratios',ratios);
  assert.ok(Math.abs(ratios[0]-1.5)<.02&&Math.abs(ratios[1]-.75)<.02);
  console.log('PASS edge resize, cancel and undo',sx,sy);
}
