// Run via node tests/workspace-appearance-integration.mjs --property-rails-m01
import assert from 'node:assert/strict';
import path from 'node:path';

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
    assert.equal(await rail.locator('button[tabindex="0"][aria-pressed=true]').count(),1);
    await rail.locator('button[tabindex="0"]').press('End');
    const last=rail.locator('button:enabled').last();
    assert.equal(await last.getAttribute('aria-pressed'),'true');
    await last.press('Home');
    assert.equal(await rail.locator('button').first().getAttribute('aria-pressed'),'true');
  }
  await show('material');
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor({timeout:30000});
  await page.locator('[data-layer-id="'+fill.id+'"] .layer-select').first().click();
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
  await button(material,'material').click();
  await shot(material,'materialNarrow');
  await page.setViewportSize({width:1440,height:940});
  console.log('PASS M-01 material');
  await show('drawing');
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
