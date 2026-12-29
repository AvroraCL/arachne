// One file-picker gesture must replace the entire UDIM set in one undo step.
// Cancelling or failing midway must not register unused assets.
import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,page,project,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const layout={Porcelain:{size:512,tiles:[{number:1001,color:'#a3353f'},{number:1012,color:'#7734e9',maps:{roughness:{color:'#383838'}}}]}};
  const r=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[{op:'textureLayout',layout}]})});
  assert.ok(r.ok,await r.text());
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  const panel=page.locator('.texture-pages:visible').first();
  await panel.locator('[data-flow="texture.expand"]').click();
  await panel.locator('[data-number="1012"]').click();
  await panel.locator('[data-paint]').click();
  const dialog=page.locator('dialog.udim-paint');
  await dialog.locator('canvas').click();
  await dialog.locator('[data-apply]').click();
  const tiles=doc=>doc.paint.textureLayout.Porcelain.tiles;
  const before=await until(async()=>{const d=await read();return tiles(d)[1].layers?.length&&d;},'瓦片笔触');
  const asset=async id=>Buffer.from(await (await fetch(route+'/paint/assets/'+id)).arrayBuffer());
  const original=await asset(tiles(before)[1].asset);
  const a=await sharp({create:{width:32,height:16,channels:3,background:'#223344'}}).png().toBuffer();
  const b=await sharp({create:{width:24,height:24,channels:3,background:'#aa3311'}}).png().toBuffer();
  const files=panel.locator('input[aria-label="导入 UDIM 通道贴图"]');
  const ready=()=>panel.locator('[data-add]:enabled').waitFor();
  const submit=async(accept,second)=>{
    await ready();
    const confirm=page.waitForEvent('dialog').then(async d=>{
      assert.match(d.message(),/笔触/);await (accept?d.accept():d.dismiss());
    });
    await Promise.all([confirm,files.setInputFiles([
      {name:'Color.1001.png',mimeType:'image/png',buffer:a},
      {name:'Color.1012.png',mimeType:'image/png',buffer:second}
    ])]);
    await ready();
    return read();
  };
  const cancelled=await submit(false,b);
  console.log('cancelled revision delta',cancelled.revision-before.revision,
    'assets delta',Object.keys(cancelled.paint.assets).length-Object.keys(before.paint.assets).length);
  assert.equal(cancelled.revision,before.revision);
  assert.deepEqual(cancelled.paint,before.paint);
  const failed=await submit(true,Buffer.from('invalid'));
  assert.equal(failed.revision,before.revision);
  assert.deepEqual(failed.paint,before.paint);
  assert.equal((await asset(tiles(before)[1].asset)).compare(original),0);
  async function reject(query,headers,error){
    const params=new URLSearchParams({revision:before.revision,udimSlot:'Porcelain',udimChannel:'color',...query});
    const body=new FormData();
    body.append('image',new Blob([a],{type:'image/png'}),'Color.1001.png');
    const response=await fetch(route+'/paint/material-maps?'+params,{method:'POST',headers:{Origin:base,...headers},body});
    assert.ok(!response.ok);
    assert.match((await response.json()).error,error);
    assert.deepEqual((await read()).paint,before.paint);
  }
  await reject({}, {},/尺寸不符/);
  await reject({udimTiles:'1012'}, {},/编号不匹配/);
  await reject({udimTiles:'1001'},{'X-UDIM-Edits':'[]'},/瓦片导入目标无效/);
  const saved=await submit(true,b);
  console.log('import revision delta',saved.revision-before.revision);
  assert.equal(saved.revision,before.revision+1);
  assert.equal(tiles(saved)[1].layers,undefined);
  assert.deepEqual(tiles(saved)[1].maps,tiles(before)[1].maps);
  assert.deepEqual(tiles(saved).map(t=>saved.paint.assets[t.asset].width),[32,24]);
  await panel.locator('[data-number="1001"][aria-pressed=true]').waitFor();
  if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'udim-batch.png')});
  await page.keyboard.press('Control+z');
  const restored=await until(async()=>{const d=await read();return tiles(d)[1].layers?.length&&d;},'撤销一次恢复原笔触');
  assert.deepEqual(restored.paint.textureLayout,before.paint.textureLayout);
  assert.deepEqual(restored.paint.assets,before.paint.assets);
  assert.equal((await asset(tiles(restored)[1].asset)).compare(original),0);
});
