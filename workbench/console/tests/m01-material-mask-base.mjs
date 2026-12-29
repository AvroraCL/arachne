// Fractional masks are valid in the project and shader. Check the visible control
// and the persisted values across surface changes, inversion and history travel.
import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const url=base+'/api/projects/'+project,read=async()=>await (await fetch(url)).json();
  const add=maskBase=>({op:'add',kind:'fill',patch:{name:'陶瓷涂层',maskBase}});
  const init=await read(),primary=init.source.material;
  const prepare=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:init.revision,operations:[add(.4),{op:'textureSet',name:'Signal',edit:add(.75)}]})});
  if(!prepare.ok)throw Error(await prepare.text());
  const doc=await read();
  const target=d=>d.paint.textureSets.Signal.layers.at(-1);
  const row=l=>page.locator('#layers [data-layer-id="'+l.id+'"]');
  const slot=name=>page.locator('.texture-set-row[aria-label="'+name+'"]:visible');
  const snapshot=async name=>{
    const thumb=page.locator('#layers .layer-mask[aria-pressed=true] canvas');
    await until(async()=>thumb.evaluate(el=>el.parentElement.dataset.thumbnailState==='ready'&&el.dataset.drawnThumbnail),'蒙版预览');
    await baseSelect.evaluate(el=>el.closest('label').scrollIntoView({block:'center',behavior:'instant'}));
    if(process.env.ARACHNE_LAYER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_LAYER_PROOFS,'mask-'+name+'.png')});
  };
  await page.setViewportSize({width:1570,height:1240});
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click({timeout:45000});
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
  const baseSelect=page.locator('form[data-material-properties] [data-property-section="mask-edit"] select[aria-label="蒙版底色"]').first();
  const shown=()=>baseSelect.evaluate(el=>el.value);
  const a=doc.paint.layers.at(-1),b=target(doc);
  assert.equal(b.maskEnabled,undefined,'this fixture exercises the implicit gray mask');
  await row(a).locator('.layer-mask').click();
  await baseSelect.waitFor({state:'attached'});
  const before=await shown();
  await snapshot('base-primary');
  await slot('Signal').click();
  await row(b).locator('.layer-mask').click();
  await baseSelect.waitFor({state:'attached'});
  const secondary=await shown();
  await snapshot('base-secondary');
  await row(b).locator('.layer-mask').click({button:'right'});
  await page.getByRole('menuitem',{name:'反相蒙版',exact:true}).click();
  const inverted=await until(async()=>{const next=await read();return next.revision>doc.revision&&next;},'反相蒙版');
  assert.equal(target(inverted).maskBase,.25);
  assert.deepEqual(inverted.paint.layers,doc.paint.layers);
  assert.deepEqual([before,secondary],['0.4','0.75']);
  await until(async()=>await shown()==='0.25','反相后显示 25%');
  const thumb=row(b).locator('.layer-mask canvas');
  await until(async()=>thumb.evaluate(el=>el.getContext('2d').getImageData(64,64,1,1).data[0]===64),'反相后的灰度缩略图');
  await snapshot('base-inverted');
  await page.keyboard.press('Control+z');
  await until(async()=>await shown()==='0.75','撤销反相');
  assert.deepEqual((await read()).paint.textureSets.Signal,doc.paint.textureSets.Signal);
  await page.keyboard.press('Control+Shift+z');
  await until(async()=>await shown()==='0.25','重做反相');
  assert.deepEqual((await read()).paint.textureSets.Signal,inverted.paint.textureSets.Signal);
  await slot(primary).click();
  await row(a).locator('.layer-mask').click();
  assert.equal(await shown(),'0.4');
  console.log('PASS M-01 fractional mask display, secondary slot inversion, independent primary and undo/redo');
});
