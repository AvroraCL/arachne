import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,page,project})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const raw=Buffer.alloc(512*512*4);
  for(let i=0;i<raw.length;i+=4){
    raw[i]=i>>2;raw[i+1]=i>>11;raw[i+2]=235;
  }
  const body=await sharp(raw,{raw:{width:512,height:512,channels:4}}).png({progressive:true}).toBuffer();
  const options=encodeURIComponent(JSON.stringify({revision:(await read()).revision,name:'Normal.1012.png'}));
  const uploaded=await fetch(route+'/paint/assets?options='+options,{method:'POST',headers:{Origin:base,'Content-Type':'image/png'},body});
  assert.ok(uploaded.ok);
  const {asset,document}=await uploaded.json();
  const layout={Porcelain:{size:512,tiles:[{number:1001,maps:{normal:{color:'#8080ff'}}},
    {number:1012,maps:{normal:{asset:asset.id},roughness:{color:'#808080'}}}]}};
  const result=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:document.revision,operations:[{op:'textureLayout',layout}]})});
  assert.ok(result.ok,await result.text());
  const source=Buffer.from(await (await fetch(route+'/paint/assets/'+asset.id)).arrayBuffer());
  console.log('Stored PNG interlace flag',source[28]);
  assert.equal(source[28],1);
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  const sets=page.locator('.editor-area[data-editor=textureSets]:visible').first();
  await sets.locator('.texture-set-row[aria-label="Porcelain"]').click();
  await sets.locator('[data-flow="texture.tab.output"]').click();
  await sets.locator('[data-template]').click();
  const dialog=page.getByRole('dialog',{name:'自定义导出模板'});
  await dialog.locator('[data-name]').fill('Normal');
  for(const c of 'RGB')await dialog.locator('select[aria-label="'+c+' 通道"]').selectOption('normal.'+c,{force:true});
  const [file]=await Promise.all([page.waitForEvent('download'),dialog.locator('[type=submit]').click()]);
  if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'udim-interlaced.png')});
  const files=unzipSync(await fs.readFile(await file.path()));
  const data=await sharp(Buffer.from(files['Porcelain_Normal.1012.png'])).raw().toBuffer();
  console.log('Normal.1012',data.slice(0,4));
  for(let i=3;i<raw.length;i+=4)raw[i]=255;
  assert.equal(data.compare(raw),0);
  const original=Buffer.from(await (await fetch(route+'/paint/assets/'+asset.id)).arrayBuffer());
  assert.equal(original.compare(source),0);
});
