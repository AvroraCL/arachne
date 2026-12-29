import assert from 'node:assert/strict';
import {withUVBrowser} from './m01-uv-browser.mjs';
import {captureRenderPreset,updateDeliveryOptions} from '../public/paint-delivery-options.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const start=await read(),camera=start.paint.renderCamera??start.paint.renderBookmarks[0].camera;
  const preset=captureRenderPreset(updateDeliveryOptions({},{width:192,height:144,samples:2,maxBounces:2,framing:'saved'}));
  const setup=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:start.revision,operations:[{op:'renderCamera',camera},{op:'renderPreset',preset}]})});
  assert.ok(setup.ok,await setup.text());
  const original=await read();
  const shot=async name=>{if(process.env.ARACHNE_UV_PROOF)await page.screenshot({path:process.env.ARACHNE_UV_PROOF+'-local-'+name+'.png'});};
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=modeling]:enabled').click({timeout:45000});
  const areas=page.locator('.editor-area[data-editor=viewport]:visible');
  const first=areas.first(),stage=first.locator('.editor-viewport[data-state=ready]'),canvas=stage.locator('canvas').first();
  const key=async k=>{await canvas.hover();await canvas.press(k);};
  await canvas.waitFor({timeout:45000});
  // Observe the actual scene submitted to each WebGL canvas.
  await page.evaluate(async()=>{
    const {Mesh}=await import('three'),render=Mesh.prototype.onBeforeRender;
    const roots=new WeakMap();
    Mesh.prototype.onBeforeRender=function(renderer,scene,...args){
      const helpers=scene.getObjectByName('__arachne_scene_helpers__');
      if(helpers)roots.set(renderer.domElement,helpers);
      return render.call(this,renderer,scene,...args);
    };
    window.helperStatus=canvas=>{
      const helpers=roots.get(canvas);
      return helpers&&helpers.visible&&helpers.children.length>0;
    };
  });
  const visible=surface=>surface.evaluate(el=>window.helperStatus(el));
  await canvas.click();await until(()=>visible(canvas),'全局视图辅助线');
  await key('/');
  assert.ok(await stage.evaluate(el=>el.hasAttribute('data-local-view')));
  await shot('isolated');
  assert.equal(await visible(canvas),false);
  const dock=page.locator('.editor-area[data-editor=shader]:visible').first();
  await dock.getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('option',{name:/三维|3D/}).first().click({timeout:3500});
  const other=areas.nth(1).locator('.editor-viewport[data-state=ready] canvas').first();
  await other.waitFor({timeout:30000});
  await until(()=>visible(other),'第二视图保留辅助线');
  assert.equal(await visible(canvas),false);
  await shot('pair');
  await key('Numpad0');assert.equal(await first.locator('[data-camera-frame]').count(),1);
  await shot('camera');
  assert.equal(await visible(canvas),false);
  await page.locator('details.paint-menu').filter({has:page.locator('#open-paint-render')}).locator('summary').click();
  await page.locator('#open-paint-render').click();
  const requested=page.waitForRequest(r=>r.url().endsWith('/paint/render')&&r.method()==='POST',{timeout:10000});
  await page.locator('#start-paint-render').click();
  const payload=(await requested).postDataJSON();
  assert.deepEqual(payload.settings.camera,original.paint.renderCamera);
  const image=page.locator('#paint-render-image');
  await image.waitFor({state:'visible',timeout:180000});
  await until(()=>image.evaluate(img=>img.complete&&img.naturalWidth===192&&img.naturalHeight===144),'出图');
  await shot('result');
  await page.locator('#close-paint-render').click();
  await key('Numpad0');assert.equal(await first.locator('[data-camera-frame]').count(),0);
  assert.equal(await visible(canvas),false);
  await key('/');await until(()=>visible(canvas),'退出局部视图恢复辅助线');
  assert.equal(await visible(other),true);
  const final=await read();
  assert.equal(final.revision,original.revision);assert.deepEqual(final.paint.renderLighting,original.paint.renderLighting);
  assert.deepEqual(final.paint.renderBookmarks,original.paint.renderBookmarks);
  console.log('PASS M-01 local helpers, independent views, camera and path-traced output');
});
