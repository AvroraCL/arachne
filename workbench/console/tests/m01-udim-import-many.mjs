// A UDIM sequence can have 100 tiles, independently of the 16-file
// restriction on ordinary material uploads. Deduplication must not drop names.
import assert from 'node:assert/strict';
import {request} from 'node:http';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,page,project,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const layout={Porcelain:{size:512,tiles:[]}};
  const r=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[{op:'textureLayout',layout}]})});
  assert.ok(r.ok,await r.text());
  const before=await read();
  const images=await Promise.all(['#20b937','#922243'].map(background=>
    sharp({create:{width:32,height:16,channels:3,background}}).png().toBuffer()));
  const batch=Array.from({length:101},(_,i)=>({name:'Panel.'+(1001+i)+'.png',mimeType:'image/png',buffer:images[i%2]}));
  const upload=route+'/paint/material-maps?';
  for(const n of [17,101,2]){
    const body=new FormData();
    for(const {name,buffer} of batch.slice(0,n))
      body.append('image',new Blob([n===2?'invalid':buffer],{type:'image/png'}),n===2?batch[0].name:name);
    const params=new URLSearchParams({revision:before.revision});
    if(n!==17){
      params.set('udimSlot','Porcelain');params.set('udimChannel','color');
      params.set('udimTiles',batch.slice(0,n).map((_,i)=>i+1001).join(','));
    }
    const response=await fetch(upload+params,{method:'POST',headers:{Origin:base},body});
    assert.ok(!response.ok);
    assert.match((await response.json()).error,n===17?/1–16/:n===2?/重复的瓦片编号/:/最多 100 个瓦片/);
    assert.equal((await read()).revision,before.revision);
  }
  // Let the service reject an oversized batch at the headers without
  // allocating or sending an enormous image.
  const limit=await new Promise((resolve,reject)=>{
    const params=new URLSearchParams({revision:before.revision,udimSlot:'Porcelain',udimChannel:'color',udimTiles:'1001'});
    const req=request(upload+params,{method:'POST',headers:{Origin:base,'Content-Length':2**31,
      'Content-Type':'multipart/form-data; boundary=material'}},res=>{
      res.resume();resolve(res.statusCode);req.destroy();
    });
    req.on('error',reject);req.setTimeout(5000,()=>req.destroy(Error('upload budget not enforced')));
    req.flushHeaders();
  });
  assert.equal(limit,413);
  assert.deepEqual((await read()).paint,before.paint);
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  const panel=page.locator('.texture-pages:visible').first();
  await panel.locator('[data-flow="texture.expand"]').click();
  const uploaded=page.waitForResponse(res=>res.url().startsWith(upload));
  await panel.locator('input[aria-label="导入 UDIM 通道贴图"]').setInputFiles(batch.slice(0,100));
  const response=await uploaded;
  if(!response.ok())throw Error(await response.text());
  await panel.locator('[data-add]:enabled').waitFor();
  const imported=await read();
  const tiles=imported.paint.textureLayout.Porcelain.tiles;
  assert.equal(imported.revision,before.revision+1);
  assert.equal(new Set(tiles.map(t=>t.asset)).size,2);
  assert.equal(tiles.length,100);
  for(const [i,tile] of tiles.entries())assert.deepEqual(tile,{number:i+1001,asset:tiles[i%2].asset});
  console.log('M-01 imported',tiles.length,'tiles in one revision');
  if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'udim-hundred.png')});
  await page.keyboard.press('Control+z');
  const undone=await until(async()=>{const d=await read();return d.revision>imported.revision&&d;},'撤销整组导入');
  assert.deepEqual(undone.paint.textureLayout,before.paint.textureLayout);
  assert.deepEqual(undone.paint.assets,before.paint.assets);
  await page.keyboard.press('Control+Shift+z');
  await until(async()=>(await read()).paint.textureLayout.Porcelain.tiles.length===100,'重做整组导入');
});
