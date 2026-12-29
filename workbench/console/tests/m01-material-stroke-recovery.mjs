// A failed secondary texture-set stroke must keep its destination through a reload.
import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const url=base+'/api/projects/'+project,read=async()=>await (await fetch(url)).json();
  const edit={op:'add',kind:'paint',patch:{name:'描线试样',maskEnabled:true,maskBase:.7}};
  const prepare=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[edit,{op:'textureSet',name:'Signal',edit}]})});
  if(!prepare.ok)throw Error(await prepare.text());
  const prepared=await read(),layer=doc=>doc.paint.textureSets.Signal.layers.at(-1);
  const slot=name=>page.locator('.texture-set-row[aria-label="'+name+'"]:visible');
  const row=page.locator('#layers [data-layer-id="'+layer(prepared).id+'"]');
  const snapshot=async name=>{
    if(process.env.ARACHNE_LAYER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_LAYER_PROOFS,name+'.png')});
  };
  page.on('dialog',dialog=>dialog.accept());
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click({timeout:45000});
  await slot('Signal').click();
  await row.locator('.layer-mask').click();
  await page.getByRole('button',{name:'二维材质绘制',exact:true}).first().click();
  const flat=page.locator('[data-editor=texturePaint]');
  const canvas=flat.locator('canvas[aria-label=材质贴图画布]');
  await canvas.waitFor();
  await until(async()=>+(await canvas.getAttribute('width'))>=512,'贴图预览');
  const writes=[];
  page.on('request',req=>{if(req.url()===url+'/paint/commands')writes.push(req.postDataJSON());});
  await page.route(url+'/paint/commands',route=>route.fulfill({status:400,json:{error:'模拟保存失败'}}),{times:1});
  const retry=page.getByRole('button',{name:'重试保存笔触',exact:true});
  await snapshot('material-mask-canvas');
  await canvas.click();
  await retry.waitFor();
  assert.equal((await read()).revision,prepared.revision);
  await page.reload({waitUntil:'domcontentloaded'});
  await retry.waitFor();
  assert.match(await page.locator('.material-stroke-recovery output').innerText(),/Signal .*描线试样/);
  await snapshot('material-mask-recovery');
  await retry.click();
  await until(()=>writes.length>=2,'第二笔写入');
  assert.equal(writes[0].operations[0].name,'Signal');
  assert.deepEqual(writes[1],writes[0]);
  await retry.waitFor({state:'hidden'});
  const restored=await read();
  assert.deepEqual(restored.paint.layers,prepared.paint.layers);
  assert.equal(layer(restored).maskStrokes.length,1);
  await slot('Signal').click();
  await row.waitFor();
  await page.keyboard.press('Control+z');
  await until(async()=>(await read()).revision>restored.revision,'撤销恢复的蒙版笔触');
  assert.deepEqual(layer(await read()),layer(prepared));
  console.log('PASS M-01 secondary material mask recovery after reloading the primary stack');
});
