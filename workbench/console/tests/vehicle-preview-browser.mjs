import assert from 'node:assert/strict';
import {seamModel} from './mesh-seam-fixture.mjs';
import {unpack,writer} from '../mesh-glb.mjs';

// Exercise the preview without installing a native plugin or needing a game library.
export async function checkVehiclePreview(page){
  const {doc,bin}=unpack(seamModel());
  doc.scenes[0].extras={arachnePartLayout:'preview-fixture'};
  doc.scenes[0].nodes=[0,1];
  doc.nodes=[1,4].map(id=>({mesh:0,name:'Part_'+id,extras:{arachnePart:id},translation:[id-2,0,0]}));
  doc.nodes[0].extras.arachneAppearance={original:'Red_Stripe',surface:'Stripe',slot:1,cell:'B2'};
  doc.nodes[1].extras.arachneAppearance={surface:'Texture',slot:3,cell:'C5',swatch:'#555555'};
  const textured=writer(doc,bin).finish();
  delete doc.materials[0].pbrMetallicRoughness.baseColorTexture;
  delete doc.textures;delete doc.images;
  const geometry=writer(doc,bin).finish();
  doc.scenes[0].nodes=[0];
  const reduced=writer(doc,bin).finish();
  const items=['first','second','missing'].map(name=>({name,pack:'ships/sample.grp'}));
  const pending=Promise.withResolvers(),ready=Promise.withResolvers(),selection=Promise.withResolvers();
  const routeName='**/api/extensions';
  async function respond(route){
    const req=route.request(),input=req.method()==='POST'?req.postDataJSON():null;
    if(input?.packageDigest!=='preview-test')return route.fallback();
    if(input.command==='wt-assets.catalog')return route.fulfill({json:{root:'sample',items,translated:true}});
    const {size,name,lod}=input.args;
    if(input.command==='wt-assets.selection'){
      selection.resolve(input.args);
      return route.fulfill({status:400,json:{error:'selection received'}});
    }
    if(lod)return route.fulfill({contentType:'model/gltf-binary',body:reduced});
    if(size&&name==='first')await pending.promise;
    if(size&&name==='second')await ready.promise;
    if(size&&name==='missing')return route.fulfill({status:400,json:{error:'missing texture'}});
    return route.fulfill({contentType:'model/gltf-binary',body:size?textured:geometry});
  }
  await page.route(routeName,respond);
  const dialog=page.locator('.vehicle-browser'),panel=dialog.locator('.vehicle-texture-feedback');
  const bar=panel.getByRole('progressbar'),status=dialog.locator('footer [role=status]');
  try{
    await page.evaluate(async()=>{(await import('/vehicle-browser.mjs')).openVehicles('preview-test');});
    await bar.waitFor();
    assert.equal(await bar.getAttribute('aria-valuenow'),null);
    await panel.filter({hasText:/\d+ 秒/}).waitFor();
    const settings=dialog.locator('.vehicle-settings'),before=await settings.boundingBox();
    await dialog.locator('.vehicle-list [role=option]').nth(1).click();
    await status.filter({hasText:/second.*正在加载贴图/}).waitFor();
    pending.resolve();
    const parts=dialog.locator('.vehicle-parts'),boxes=parts.getByRole('checkbox');
    await parts.locator('.vehicle-part-toggle').click();
    const query=parts.getByRole('searchbox');
    await query.fill('red stripe');
    assert.equal(await boxes.count(),1);
    await query.fill('UV C5');
    assert.equal(await boxes.count(),1);
    await query.fill('005');
    assert.equal(await boxes.count(),1);
    await query.fill('');
    await boxes.first().uncheck();
    await dialog.getByRole('button',{name:'线框',exact:true}).click();
    ready.resolve();
    await status.filter({hasText:/second.*预览上限/}).waitFor();
    assert.equal(await panel.locator('[role=progressbar]').getAttribute('aria-valuemax'),'1');
    assert.equal(await panel.locator('[role=progressbar]').getAttribute('aria-valuenow'),'1');
    await panel.waitFor({state:'hidden'});
    assert.equal(await dialog.getByRole('button',{name:'线框',exact:true}).getAttribute('aria-pressed'),'true');
    assert.deepEqual(await settings.boundingBox(),before);
    assert.equal(await boxes.first().isChecked(),false);
    await parts.getByText('全不选',{exact:true}).click();
    assert.equal(await dialog.locator('footer .primary').isDisabled(),true);
    await boxes.last().press('F2');
    const editor=parts.getByRole('textbox',{name:'外观名称'});
    await editor.fill('试用');
    await editor.press('Escape');
    await parts.getByText('深灰 · UV C5').waitFor();
    await parts.getByRole('button',{name:/重命名.*005/}).click();
    await editor.fill('花纹 02');
    await editor.press('Enter');
    await parts.getByRole('button',{name:'仅选花纹 02 #005'}).click();
    await dialog.locator('select').nth(3).selectOption('0',{force:true});
    await status.filter({hasNotText:/预览上限/}).waitFor();
    const lod=dialog.locator('select').nth(2);
    await lod.selectOption('1',{force:true});
    await parts.getByText('当前精度缺少 1 个部件').waitFor();
    assert.equal(await dialog.locator('footer .primary').isDisabled(),true);
    await lod.selectOption('0',{force:true});
    await parts.getByText('花纹 02').waitFor();
    assert.equal(await boxes.last().isChecked(),true);
    await dialog.locator('footer .primary').click();
    await status.filter({hasText:'selection received'}).waitFor();
    assert.deepEqual((await selection.promise).groups,[{id:4,alias:'花纹 02'}]);
    assert.equal((await selection.promise).layout,'preview-fixture');
    await dialog.locator('select').nth(3).selectOption('2048',{force:true});
    await dialog.locator('.vehicle-list [role=option]').nth(2).click();
    await panel.filter({hasText:'贴图加载失败'}).waitFor();
    assert.equal(await bar.isVisible(),false);
    await dialog.locator('select').nth(3).selectOption('0',{force:true});
    await panel.waitFor({state:'hidden'});
    await dialog.locator('.editor-viewport[data-state=ready]').waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    console.log('PASS texture progress, cancellation, shading, part selection, LOD, failure and geometry only');
  }finally{
    pending.resolve();ready.resolve();
    await page.unroute(routeName,respond);
  }
}
