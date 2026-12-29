// A 16-bit normal with independent hidden RGB. Compare real strokes, their
// masks and the downloaded tile against the immutable base, sample by sample.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,page,project,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const side=512,raw=new Uint16Array(side*side*4);
  for(let i=0;i<raw.length;i+=4)raw.set([0x7e00+((i>>2)%256),0x8123,0xff19,0],i);
  const body=await sharp(raw,{raw:{width:side,height:side,channels:4}}).toColourspace('rgb16').png().toBuffer();
  const options=encodeURIComponent(JSON.stringify({revision:(await read()).revision,name:'Normal.1012.png'}));
  const uploaded=await fetch(route+'/paint/assets?options='+options,{method:'POST',headers:{Origin:base,'Content-Type':'image/png'},body});
  assert.ok(uploaded.ok);
  const {asset,document}=await uploaded.json();
  const layout={Porcelain:{size:side,tiles:[{number:1001,color:'#904520'},
    {number:1012,maps:{normal:{asset:asset.id}}}]}};
  const result=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:document.revision,operations:[{op:'textureLayout',layout}]})});
  assert.ok(result.ok,await result.text());
  const tile=doc=>doc.paint.textureLayout.Porcelain.tiles[1];
  const file=async id=>Buffer.from(await (await fetch(route+'/paint/assets/'+id)).arrayBuffer());
  const data=doc=>file(tile(doc).maps.normal.asset);
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  const panel=page.locator('.texture-pages:visible').first();
  await panel.locator('[data-flow="texture.expand"]').click();
  await panel.getByRole('button',{name:'贴图导出通道',exact:true}).click();
  await page.getByRole('option',{name:'法线',exact:true}).click();
  await panel.locator('[data-number="1012"]').click();
  await panel.locator('[data-paint]').click();
  const dialog=page.locator('dialog.udim-paint'),canvas=dialog.locator('canvas');
  await dialog.locator('input[type=color]').fill('#fd0223');
  await canvas.click();
  await dialog.locator('[data-apply]').click();
  const painted=await until(async()=>{const d=await read();return tile(d).layers?.length&&d;},'瓦片笔触');
  const after=await data(painted);
  const ink=await sharp(await file(tile(painted).layers[0].asset)).ensureAlpha().raw().toBuffer();
  const row=panel.locator('[data-stroke-index="0"]'),field=row.locator('input[type=number]:enabled');
  await field.fill('47');await field.press('Tab');
  const faded=await until(async()=>{const d=await read();return tile(d).layers[0].opacity===47&&d;},'笔触不透明度');
  const partial=await data(faded);
  await page.locator('#undo:enabled').waitFor({state:'attached'});
  await page.keyboard.press('Control+z');
  const restored=await until(async()=>{const d=await read();return tile(d).layers[0].opacity===100&&d;},'撤销笔触不透明度');
  assert.equal(after.compare(await data(restored)),0);
  const mask=await sharp({create:{width:side,height:side,channels:3,background:'#808080'}}).png().toBuffer();
  await row.locator('input[type=file]:enabled').setInputFiles({name:'mask.png',mimeType:'image/png',buffer:mask});
  const masked=await until(async()=>{const d=await read();return tile(d).layers[0].mask&&d;},'笔触蒙版');
  const final=await data(masked);
  if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'udim-rgb-depth.png')});
  await page.locator('[data-flow="texture.tab.output"]:visible').first().click();
  const [download]=await Promise.all([page.waitForEvent('download'),panel.locator('[data-export]').click()]);
  const files=unzipSync(await fs.readFile(await download.path()));
  assert.equal(final.compare(files['Porcelain_normal.1012.png']),0);
  const failures=[];
  for(const [name,png,opacity] of [['dab',after,1],['faded',partial,.47],['download',final,128/255]]){
    const decoded=await sharp(png).removeAlpha().toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
    const actual=new Uint16Array(decoded.buffer,decoded.byteOffset,decoded.length/2);
    let changed=0,wrong=0,edge=0;
    for(let i=0,j=0;i<raw.length;i+=4,j+=3){
      const a=ink[i+3]*opacity/255;
      if(a>0&&a<1)edge++;
      for(let c=0;c<3;c++){
        const expected=Math.round(raw[i+c]*(1-a)+ink[i+c]*257*a);
        if(expected!==actual[j+c]){
          if(a===0)changed++;else wrong++;
          break;
        }
      }
    }
    assert.ok(edge>0);
    console.log({name,depth:png[24],changed,wrong,edge});
    if(changed||wrong||png[24]!==16)failures.push(name);
  }
  assert.deepEqual(failures,[]);
});
