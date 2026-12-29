// A color export must retain the straight RGB under a transparent material.
// Compare the complete file to the native 512px live frame, including the gutter.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {withUVBrowser} from './m01-uv-browser.mjs';
import {channelSpecs} from '../public/paint-channels.mjs';
import {pbrStride} from '../public/material-frame.mjs';

await withUVBrowser(async({base,page,project})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const post=async(action,params)=>{
    const response=await fetch(route+'/paint/'+action,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...params})});
    if(!response.ok)throw Error((await response.text()).slice(0,280));
    return response;
  };
  await post('commands',{operations:[
    {op:'textureLayout',layout:{Signal:{size:512,tiles:[{number:1012,color:'#abcdef'}]}}},
    {op:'textureSet',name:'Signal',edit:{op:'add',kind:'fill',
      patch:{name:'M01 transparent',channels:{color:true,alpha:true,metallic:false,roughness:false},values:{metallic:0,roughness:.5,color:'#ce7043',alpha:0}}}}
  ]});
  const raw=Buffer.from(await (await post('live',{textureSet:'Signal',tileBase:true,resolution:512,format:'pbr8'})).arrayBuffer());
  assert.equal(raw.length,512*512*pbrStride);
  const expected=Buffer.alloc(512*512*4);
  let hidden=0;
  for(let p=0,k=0;p<raw.length;p+=pbrStride,k+=4){
    expected[k]=raw[p];expected[k+1]=raw[p+1];expected[k+2]=raw[p+2];
    expected[k+3]=raw[p+channelSpecs.alpha.offset];
    if(!expected[k+3]&&raw[p])hidden++;
  }
  console.log('M-01 transparent RGB pixels',hidden);
  assert.ok(hidden>500);
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  const sets=page.locator('.editor-area[data-editor=textureSets]:visible').first();
  await sets.locator('.texture-set-row[aria-label="Signal"]').click();
  await sets.locator('[data-flow="texture.tab.output"]').click();
  const [file]=await Promise.all([page.waitForEvent('download'),sets.locator('[data-export]').click()]);
  const files=unzipSync(await fs.readFile(await file.path()));
  const data=await sharp(Buffer.from(files['Signal_color.1001.png'])).ensureAlpha().raw().toBuffer();
  let mismatch=0;
  for(let k=0;k<expected.length;k+=4)if(expected.readUInt32LE(k)!==data.readUInt32LE(k))mismatch++;
  console.log('M-01 delivered RGB or alpha mismatches',mismatch);
  assert.equal(mismatch,0);
});
