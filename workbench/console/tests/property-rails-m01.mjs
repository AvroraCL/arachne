// Run via node tests/workspace-appearance-integration.mjs --property-rails-m01
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';

export async function checkPropertyRails({browser,origin,api,id,evidence}){
  const route='/api/projects/'+id,doc=await api(route);
  const documentId='rail-image',layerId='rail-layer',asset=Object.keys(doc.paint.assets)[0];
  const fill=doc.paint.layers.find(l=>l.kind==='fill');
  await api(route+'/paint/commands',{revision:doc.revision,operations:[
    {op:'update',id:fill.id,patch:{anchorPoint:true}},
    {op:'image',action:'create',documentId,patch:{name:'M-01 贴图'}},
    {op:'image',action:'addLayer',documentId,layerId,kind:'image',patch:{asset,name:'车身标记'}}
  ]});
  const page=await browser.newPage({viewport:{width:1440,height:940}});
  page.setDefaultTimeout(12000);
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.log(e.message);});
  await page.goto(origin+'/paint.html?project='+id);
  const show=name=>page.locator('[data-area-mode='+name+']').click();
  const area=name=>page.locator('.editor-area[data-editor='+name+']:visible');
  const button=(area,key)=>area.locator('.inspector-tabs [data-tab='+key+']');
  const shot=(area,name)=>area.screenshot({animations:'disabled',path:path.join(evidence,name+'.png')});
  async function check(editor,count){
    const rail=editor.locator('.inspector-tabs');
    await rail.waitFor();
    assert.equal(await rail.getAttribute('aria-orientation'),'vertical');
    assert.equal(await rail.locator('button[aria-label] svg').count(),count);
    assert.ok(await rail.evaluate(node=>{
      const bar=node.getBoundingClientRect(),main=node.nextElementSibling.getBoundingClientRect();
      return bar.width>0&&bar.right<=main.left+.5;
    }));
    const state=await rail.getAttribute('role')==='tablist'?'aria-selected':'aria-pressed';
    assert.equal(await rail.locator('button[tabindex="0"]['+state+'=true]').count(),1);
    await rail.locator('button[tabindex="0"]').press('End');
    const last=rail.locator('button:enabled').last();
    assert.equal(await last.getAttribute(state),'true');
    await last.press('Home');
    assert.equal(await rail.locator('button').first().getAttribute(state),'true');
  }
  await show('material');
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor({timeout:30000});
  await page.locator('[data-layer-id="'+fill.id+'"] .layer-select').first().click();
  const shelf=area('library'),textures=area('textureSets');
  const before=(await api(route)).revision;
  await shot(shelf,'shelfRail');
  await check(shelf,5);
  for(const key of ['brushes','assets','smartMaterials','smartMasks']){
    await button(shelf,key).click();
    assert.equal(await button(shelf,key).getAttribute('aria-selected'),'true');
  }
  assert.equal(await shelf.locator('select[aria-label=资源库范围]').inputValue(),'personal');
  await shelf.locator('select[aria-label=资源库范围]').selectOption('project',{force:true});
  await button(shelf,'assets').click();
  await shelf.locator('#image-library').waitFor();
  await shot(shelf,'assetRail');
  const card=shelf.locator('#assets button[data-asset-id]').first(),thumb=card.locator('img');
  const full='/paint/assets/'+await card.getAttribute('data-asset-id');
  await thumb.evaluate(img=>img.decode());
  assert.equal(await thumb.evaluate(img=>Math.max(img.naturalWidth,img.naturalHeight)<=128),true);
  assert.ok((await thumb.getAttribute('src')).endsWith(full+'/preview'));
  await card.dblclick();
  const original=page.locator('.image-viewer[open] img').first();
  await original.evaluate(img=>img.decode());
  assert.ok((await original.getAttribute('src')).endsWith(full));
  await page.keyboard.press('Escape');
  await original.waitFor({state:'hidden'});
  await textures.locator('.texture-set-row[aria-pressed=true]').waitFor();
  await shot(textures,'textureRail');
  await check(textures,5);
  await button(textures,'channels').click();
  await textures.locator('[data-channel=roughness]').click();
  await button(textures,'resolution').click();
  await textures.getByRole('button',{name:'当前瓦片分辨率'}).waitFor();
  await shot(textures,'resolutionRail');
  await button(textures,'slots').click();
  await textures.locator('[data-flow="texture.expand"]').click();
  assert.equal(await button(textures,'udim').getAttribute('aria-pressed'),'true');
  await textures.locator('[data-surface]').click();
  await page.locator('#workspace[data-texture-brush]').waitFor();
  await button(textures,'output').click();
  assert.equal(await page.locator('#workspace[data-texture-brush]').count(),0);
  await textures.locator('[data-export]').waitFor();
  assert.equal(await textures.locator('select[aria-label=贴图导出通道]').inputValue(),'roughness');
  await shot(textures,'textureOutput');
  const downloading=page.waitForEvent('download',{timeout:60000});
  await textures.locator('[data-export]').click();
  const file=await downloading;
  assert.equal(file.suggestedFilename(),doc.source.material+'_roughness.1001.png');
  const png=await readFile(await file.path());
  assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[4096,4096]);
  console.log('PASS',file.suggestedFilename(),png.length,'bytes');
  assert.equal((await api(route)).revision,before);
  await button(textures,'slots').click();
  console.log('PASS M-01 library and texture sets');
  const material=area('properties');
  await check(material,6);
  for(const key of ['projection','mask','effects','links','material']){
    const tab=button(material,key);
    assert.ok(await tab.isEnabled(),key);
    await tab.click();
    await material.locator('details[data-inspector-group='+key+'][open]:visible').first().waitFor();
    assert.equal(await material.locator('details[data-property-section=layer]:visible').count(),0);
  }
  await shot(material,'materialRail');
  await page.setViewportSize({width:900,height:630});
  await check(material,6);
  await button(textures,'udim').click();
  await shot(textures,'udimNarrow');
  await shot(shelf,'shelfNarrow');
  assert.ok(await button(shelf,'assets').evaluate(b=>{
    const rail=b.parentNode.getBoundingClientRect(),icon=b.getBoundingClientRect();
    return icon.top>=rail.top-.5&&icon.bottom<=rail.bottom+.5;
  }));
  await button(material,'material').click();
  await shot(material,'materialNarrow');
  await page.setViewportSize({width:1440,height:940});
  console.log('PASS M-01 material');
  await show('drawing');
  await shelf.getByRole('tab',{name:'图片',selected:true}).waitFor();
  await page.locator('.document-layer-select:visible').first().click();
  const image=area('imageProperties');
  await check(image,5);
  for(const key of ['transform','blend','styles','mask']){
    await button(image,key).click();
    await image.locator('[data-inspector-group='+key+']:visible').first().waitFor();
    if(key==='styles')await shot(image,'imageRail');
  }
  await image.getByText('添加图层蒙版',{exact:true}).click();
  await image.getByText('返回图层',{exact:true}).click();
  await image.locator('[data-tab=layer][aria-pressed=true]').waitFor();
  await button(image,'transform').click();
  await shot(image,'transformRail');
  const rotation=image.getByLabel('旋转',{exact:true}).first();
  await rotation.fill('12');
  await rotation.press('Enter');
  await page.waitForFunction(async route=>{
    const doc=await (await fetch(route)).json();
    return doc.paint.imageDocuments['rail-image'].layers[0].rotation===12;
  },route,{timeout:6000,polling:200});
  assert.equal(await button(image,'transform').getAttribute('aria-pressed'),'true');
  await page.setViewportSize({width:900,height:630});
  await check(image,5);
  await button(image,'styles').click();
  await shot(image,'imageNarrow');
  await page.setViewportSize({width:1440,height:940});
  console.log('PASS M-01 image');
  await page.locator('.paint-menu > summary').filter({hasText:'文件'}).first().click();
  await page.locator('#new-composition').click();
  const film=area('motion');
  await page.locator('#addScene').click();
  await film.getByText('三维场景',{exact:true}).waitFor();
  await check(film,4);
  await check(shelf,6);
  await shot(shelf,'filmShelf');
  for(const [key,text] of [['sources','替换素材'],['settings','合成名称'],['output','开始导出']]){
    await button(film,key).click();
    await film.getByText(text,{exact:true}).waitFor();
  }
  await shot(film,'filmRail');
  await page.setViewportSize({width:900,height:630});
  await check(film,4);
  await shot(film,'filmNarrow');
  assert.ok(await film.locator('.composition-area section').evaluate(el=>
    el.scrollWidth<=el.clientWidth&&[...el.querySelectorAll('.row button')].every(b=>b.scrollWidth<=b.clientWidth)));
  await page.locator('[data-editor=composite]').getByText('导出动画',{exact:true}).click();
  assert.equal(await button(film,'output').getAttribute('aria-pressed'),'true');
  await film.getByText('返回',{exact:true}).click();
  assert.equal(await button(film,'edit').getAttribute('aria-pressed'),'true');
  assert.deepEqual(errors,[]);
  console.log('PASS M-01 video');
}
