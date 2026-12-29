// A transparent source normal still has three data channels. Only stroke
// coverage and its mask determine where a dab changes them.
import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,page,project,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const raw=Buffer.alloc(512*512*4);
  const rgb=[185,50,235];
  for(let i=0;i<raw.length;i+=4)raw.set([...rgb,0],i);
  const body=await sharp(raw,{raw:{width:512,height:512,channels:4}}).png().toBuffer();
  const options=encodeURIComponent(JSON.stringify({revision:(await read()).revision,name:'Normal.1012.png'}));
  const uploaded=await fetch(route+'/paint/assets?options='+options,{method:'POST',headers:{Origin:base,'Content-Type':'image/png'},body});
  assert.ok(uploaded.ok);
  const {asset,document}=await uploaded.json();
  const layout={Porcelain:{size:512,tiles:[{number:1001,color:'#904520',maps:{height:{asset:asset.id}}},
    {number:1012,maps:{normal:{asset:asset.id},roughness:{color:'#808080'}}}]}};
  const result=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:document.revision,operations:[{op:'textureLayout',layout}]})});
  assert.ok(result.ok,await result.text());
  const tile=doc=>doc.paint.textureLayout.Porcelain.tiles[1];
  const pixels=async doc=>{
    const r=await fetch(route+'/paint/assets/'+tile(doc).maps.normal.asset);
    const data=await sharp(Buffer.from(await r.arrayBuffer())).removeAlpha().raw().toBuffer();
    return data;
  };
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  const panel=page.locator('.texture-pages:visible').first();
  await panel.locator('[data-flow="texture.expand"]').click();
  await panel.getByRole('button',{name:'贴图导出通道',exact:true}).click();
  await page.getByRole('option',{name:'法线',exact:true}).click();
  await panel.locator('[data-number="1012"]').click();
  await panel.locator('[data-paint]').click();
  const dialog=page.locator('dialog.udim-paint'),canvas=dialog.locator('canvas');
  await canvas.waitFor();
  const proof=await canvas.evaluate(c=>[...c.getContext('2d').getImageData(0,0,1,1).data]);
  await dialog.locator('input[type=color]').fill('#000000');
  if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'udim-stroke.png')});
  await canvas.click();
  await dialog.locator('[data-apply]').click();
  const painted=await until(async()=>{const d=await read();return tile(d).layers?.length&&d;},'瓦片笔触');
  const after=await pixels(painted);
  const mask=await sharp({create:{width:512,height:512,channels:3,background:'#000'}}).png().toBuffer();
  await panel.locator('[data-stroke-index="0"] input[type=file]:enabled').setInputFiles({name:'mask.png',mimeType:'image/png',buffer:mask});
  const hidden=await until(async()=>{const d=await read();return tile(d).layers[0].mask&&d;},'笔触蒙版');
  const restored=await pixels(hidden);
  console.log({proof,after:[...after.slice(0,3)],restored:[...restored.slice(0,3)]});
  assert.deepEqual(proof,[...rgb,255]);
  assert.deepEqual([...after.subarray(0,3)],rgb);
  assert.notEqual(after.compare(restored),0,'a black mask must remove the painted dab');
  assert.equal(restored.compare(Buffer.alloc(512*512*3,Buffer.from(rgb))),0,'masked pixels changed');
  assert.deepEqual(tile(hidden).maps.roughness,{color:'#808080'});
  await page.keyboard.press('Control+z');
  await until(async()=>!(tile(await read()).layers[0].mask),'撤销笔触蒙版');
  assert.equal((await pixels(await read())).compare(after),0);
  // Reusing an exported data channel as a mask should not apply display gamma.
  const response=await fetch(route+'/paint/texture-export',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,channel:'height',tile:1001})});
  assert.ok(response.ok);
  const buffer=Buffer.from(await response.arrayBuffer());
  assert.ok(buffer.includes(Buffer.from('gAMA')));
  await panel.locator('[data-stroke-index="0"] input[type=file]:enabled').setInputFiles({name:'height.png',mimeType:'image/png',buffer});
  const toned=await until(async()=>{const d=await read();return tile(d).layers[0].mask&&d;},'灰度蒙版');
  const persisted=Buffer.from(await (await fetch(route+'/paint/assets/'+tile(toned).layers[0].mask)).arrayBuffer());
  assert.equal(persisted.compare(buffer),0);
  const coverage=(await sharp(persisted).raw().toBuffer())[0],image=await pixels(toned);
  const at=(256*512+256)*3,center=[...image.subarray(at,at+3)],expected=rgb.map(c=>Math.round(c*(255-rgb[0])/255));
  console.log({coverage,center,expected});
  assert.equal(coverage,rgb[0]);
  assert.deepEqual(center,expected);
  // The original mask can be edited later at full precision even though the
  // flattened page remains at its authored depth.
  const high=await sharp(new Uint16Array(512*512*3).fill(0x8017),{raw:{width:512,height:512,channels:3}})
    .toColourspace('rgb16').png().toBuffer();
  await panel.locator('[data-stroke-index="0"] input[type=file]:enabled').setInputFiles({name:'precision.png',mimeType:'image/png',buffer:high});
  const updated=await until(async()=>{const d=await read();return d.revision>toned.revision&&d;},'更新笔触蒙版');
  const current=async id=>Buffer.from(await (await fetch(route+'/paint/assets/'+id)).arrayBuffer());
  assert.equal((await current(tile(updated).layers[0].mask)).compare(high),0);
  assert.equal((await current(tile(updated).maps.normal.asset))[24],8);
});
