// Preserve authored RGB samples under transparent PNG pixels. Texture channels
// and coverage are independently editable in the UDIM viewport.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {withUVBrowser} from './m01-uv-browser.mjs';

await withUVBrowser(async({base,page,project,until})=>{
  const route=base+'/api/projects/'+project;
  async function read(){return (await fetch(route)).json();}
  async function post(url,body,type='application/json'){
    const r=await fetch(route+'/paint/'+url,{method:'POST',headers:{Origin:base,'Content-Type':type},body});
    if(!r.ok)throw Error((await r.text()).slice(0,200));
    return r.json();
  }
  const rgb=[0x7ef5,0x8123,0xff19];
  const pixels=new Uint16Array(32*24*4);
  for(let i=0;i<pixels.length;i+=4)pixels.set([...rgb,0],i);
  const png=await sharp(pixels,{raw:{width:32,height:24,channels:4}}).toColourspace('rgb16').png().toBuffer();
  const params=encodeURIComponent(JSON.stringify({revision:(await read()).revision,name:'Normal.1012.png'}));
  const {asset}=await post('assets?options='+params,png,'image/png');
  const layout={
    Porcelain:{size:512,tiles:[{number:1001,color:'#ab5603'},{number:1012,color:'#5030e0'}]},
    Signal:{size:512,tiles:[{number:1001,maps:{normal:{color:'#8080ff'},roughness:{color:'#20e134'}}},
      {number:1012,size:1024,maps:{normal:{asset:asset.id},roughness:{asset:asset.id}}}]}
  };
  await post('commands',JSON.stringify({revision:(await read()).revision,operations:[{op:'textureLayout',layout}]}));
  const snapshot=async name=>{
    if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,name+'.png')});
  };
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  const sets=page.locator('.editor-area[data-editor=textureSets]:visible').first();
  const tab=key=>sets.locator('[data-flow="texture.tab.'+key+'"]');
  const slot=key=>sets.locator('.texture-set-row[aria-label="'+key+'"]');
  const panel=sets.locator('.texture-pages');
  await slot('Signal').click();await tab('udim').click();
  const channel=async name=>{
    await panel.getByRole('button',{name:'贴图导出通道',exact:true}).click();
    await page.getByRole('option',{name,exact:true}).click();
  };
  const swatch=async number=>{
    const node=panel.locator('[data-number="'+number+'"] span');
    await node.evaluate(async el=>{
      const url=el.style.backgroundImage.match(/url\("(.+)"\)/)?.[1];
      if(url){const img=new Image();img.src=url;await img.decode();}
    });
    const {data,info}=await sharp(await node.screenshot()).removeAlpha().raw().toBuffer({resolveWithObject:true});
    const i=3*((info.height>>1)*info.width+(info.width>>1));
    return [...data.subarray(i,i+3)];
  };
  await channel('粗糙度');
  const gray=await swatch(1012),constant=await swatch(1001);
  await snapshot('udim-roughness');
  await channel('法线');
  await panel.locator('[data-number="1012"]').click();
  const normal=await swatch(1012);
  console.log({gray,constant,normal});
  await snapshot('udim-normal');
  assert.deepEqual(gray,[126,126,126]);
  assert.deepEqual(constant,[32,32,32]);
  assert.deepEqual(normal,[126,129,255]);
  await tab('output').click();
  const [file]=await Promise.all([page.waitForEvent('download'),panel.locator('[data-export]').click()]);
  const files=unzipSync(await fs.readFile(await file.path()));
  assert.equal(file.suggestedFilename(),'Signal_normal.zip');
  const name='Signal_normal.1012.png',data=Buffer.from(files[name]);
  const decoded=await sharp(data).removeAlpha().toColourspace('rgb16').raw({depth:'ushort'}).toBuffer();
  const actual=Array.from(new Uint16Array(decoded.buffer,decoded.byteOffset,3));
  console.log(name,data[24],data[25],actual);
  assert.equal(data.readUInt32BE(16),1024);
  assert.equal(data.readUInt32BE(20),1024);
  assert.equal(data[24],16);
  assert.deepEqual(actual,rgb);
});
