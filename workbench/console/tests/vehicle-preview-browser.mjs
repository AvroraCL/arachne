import assert from 'node:assert/strict';
import {seamModel} from './mesh-seam-fixture.mjs';
import {unpack,writer} from '../mesh-glb.mjs';

// Exercise the preview without installing a native plugin or needing a game library.
export async function checkVehiclePreview(page){
  const textured=seamModel(),{doc,bin}=unpack(textured);
  delete doc.materials[0].pbrMetallicRoughness.baseColorTexture;
  delete doc.textures;delete doc.images;
  const geometry=writer(doc,bin).finish();
  const items=['first','second','missing'].map(name=>({name,pack:'ships/sample.grp'}));
  const pending=Promise.withResolvers(),ready=Promise.withResolvers();
  const routeName='**/api/extensions';
  async function respond(route){
    const req=route.request(),input=req.method()==='POST'?req.postDataJSON():null;
    if(input?.packageDigest!=='preview-test')return route.fallback();
    if(input.command==='wt-assets.catalog')return route.fulfill({json:{root:'sample',items,translated:true}});
    const {size,name}=input.args;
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
    await dialog.getByRole('button',{name:'线框',exact:true}).click();
    ready.resolve();
    await status.filter({hasText:/second.*预览上限/}).waitFor();
    assert.equal(await panel.locator('[role=progressbar]').getAttribute('aria-valuemax'),'1');
    assert.equal(await panel.locator('[role=progressbar]').getAttribute('aria-valuenow'),'1');
    await panel.waitFor({state:'hidden'});
    assert.equal(await dialog.getByRole('button',{name:'线框',exact:true}).getAttribute('aria-pressed'),'true');
    assert.deepEqual(await settings.boundingBox(),before);
    await dialog.locator('.vehicle-list [role=option]').nth(2).click();
    await panel.filter({hasText:'贴图加载失败'}).waitFor();
    assert.equal(await bar.isVisible(),false);
    await dialog.locator('select').nth(3).selectOption('0',{force:true});
    await panel.waitFor({state:'hidden'});
    await dialog.locator('.editor-viewport[data-state=ready]').waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    console.log('PASS texture progress, cancellation, shading, failure and geometry only');
  }finally{
    pending.resolve();ready.resolve();
    await page.unroute(routeName,respond);
  }
}
