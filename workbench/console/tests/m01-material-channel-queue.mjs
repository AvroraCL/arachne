// Compose quick inline edits against the most recently accepted layer.
import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,project,page,until})=>{
  const url=base+'/api/projects/'+project,read=async()=>await (await fetch(url)).json();
  const effect={id:crypto.randomUUID(),kind:'invert',enabled:true,opacity:.9};
  const edit={op:'add',kind:'fill',patch:{name:'独立通道',channels:{color:true,metallic:true,roughness:true},
    channelOpacity:{roughness:.8,metallic:.7},maskEnabled:true,maskBase:.7,maskEffects:[effect]}};
  const prepare=await fetch(url+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[{op:'textureSet',name:'Signal',edit}]})});
  if(!prepare.ok)throw Error(await prepare.text());
  const prepared=await read(),layer=doc=>doc.paint.textureSets.Signal.layers.at(-1);
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click({timeout:45000});
  await page.locator('.texture-set-row[aria-label="Signal"]:visible').click();
  const row=page.locator('#layers [data-layer-id="'+layer(prepared).id+'"]');
  const effectRow=page.locator('#layers [data-effect-id="'+effect.id+'"]');
  await row.waitFor();
  const channel=async name=>{
    await page.getByRole('button',{name:'图层栈通道',exact:true}).click();
    await page.getByRole('option',{name,exact:true}).click();
  };
  const blend=async name=>{
    await row.locator('.layer-inline-blend button').click();
    await page.getByRole('option',{name,exact:true}).click();
  };
  const opacity=async (target,value)=>{
    await target.locator('.layer-inline-opacity').dblclick();
    const editor=target.locator('.workspace-range-editor');
    await editor.fill(String(value));await editor.press('Enter');
  };
  const together=async(first,second)=>{
    const start=(await read()).revision;
    const pending=Promise.withResolvers();
    let received=false;
    await page.route(url+'/paint/commands',async route=>{
      received=true;
      await pending.promise;
      await route.continue();
    },{times:1});
    try{
      await first();
      await until(()=>received,'第一笔请求');
      await second();
    }finally{pending.resolve();}
    return until(async()=>{const doc=await read();return doc.revision>=start+2&&doc;},'连续两笔写入');
  };
  await channel('粗糙度');
  const afterChannels=await together(()=>opacity(row,36),async()=>{
    await channel('金属度');
    await opacity(row,52);
  });
  const afterEffect=await together(()=>opacity(effectRow,45),()=>effectRow.locator('.layer-effect-visibility').click());
  await effectRow.locator('[aria-label^="启用 "]').waitFor();
  if(process.env.ARACHNE_LAYER_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_LAYER_PROOFS,'queued-channels.png')});
  assert.deepEqual(layer(afterChannels).channelOpacity,{roughness:.36,metallic:.52});
  assert.deepEqual(layer(afterEffect).maskEffects,[{...effect,enabled:false,opacity:.45}]);
  assert.deepEqual(afterEffect.paint.layers,prepared.paint.layers);
  await page.keyboard.press('Control+z');
  await effectRow.locator('[aria-label^="停用 "]').waitFor();
  await until(async()=>layer(await read()).maskEffects[0].enabled,'撤销停用效果');
  const undone=layer(await read());
  assert.equal(undone.maskEffects[0].opacity,.45);
  assert.deepEqual(undone.channelOpacity,layer(afterChannels).channelOpacity);
  await page.keyboard.press('Control+Shift+z');
  await effectRow.locator('[aria-label^="启用 "]').waitFor();
  await until(async()=>!layer(await read()).maskEffects[0].enabled,'重做停用效果');
  assert.deepEqual(layer(await read()),layer(afterEffect));
  await page.route(url+'/paint/commands',route=>route.fulfill({status:400,json:{error:'模拟保存失败'}}),{times:1});
  await opacity(row,77);
  await until(async()=>(await page.locator('#status').textContent()).includes('模拟保存失败'),'未保存的金属度');
  assert.equal(await row.locator('input[type=range]').inputValue(),'52');
  assert.deepEqual(layer(await read()),layer(afterEffect));
  const afterBlend=await together(()=>blend('正片叠底'),async()=>{
    await channel('粗糙度');
    await blend('滤色');
  });
  assert.deepEqual(layer(afterBlend).channelBlend,{metallic:'multiply',roughness:'screen'});
  assert.deepEqual(layer(afterBlend).channelOpacity,layer(afterChannels).channelOpacity);
  assert.deepEqual(layer(afterBlend).maskEffects,layer(afterEffect).maskEffects);
  console.log('PASS M-01 rapid secondary channel and mask effect edits preserve previous writes');
});
