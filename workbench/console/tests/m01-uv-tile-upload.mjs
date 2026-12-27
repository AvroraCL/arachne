// Large-file integration. One noisy 8K gray16 PNG exceeds both former
// material limits. Exercise the real multipart reader and browser editor.
import assert from 'node:assert/strict';
import path from 'node:path';
import {createWriteStream,openAsBlob} from 'node:fs';
import {stat} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import sharp from 'sharp';
import {createTestRun} from './test-run-directory.mjs';
import {writeWidePng} from './wide-png-fixture.mjs';
import {withUVBrowser} from './m01-uv-browser.mjs';

await using scratch=await createTestRun('m01-udim-upload-');
const file=path.join(scratch.path,'Height.1012.png');
await writeWidePng(file,8192,8192,8192,{gray:true});
const png=await openAsBlob(file,{type:'image/png'});
console.log('M-01 8K source',{bytes:png.size});
assert.ok(png.size>128*1024**2);
await withUVBrowser(async({base,project,page})=>{
  const endpoint=base+'/api/projects/'+project;
  const current=async()=>await (await fetch(endpoint)).json();
  const doc=await current(),slot=doc.source.material;
  const headers={Origin:base};
  const operation={op:'textureLayout',layout:{[slot]:{size:1024,tiles:[{number:1012,size:8192}]}}};
  const patch=await fetch(endpoint+'/paint/commands',{method:'POST',headers:{...headers,'Content-Type':'application/json'},
    body:JSON.stringify({revision:doc.revision,operations:[operation]})});
  if(!patch.ok)throw Error((await patch.text()).slice(0,180));
  const origin=await current();
  const params=new URLSearchParams({revision:origin.revision,udimSlot:slot,udimChannel:'height'});
  const body=new FormData();
  body.append('image',png,path.basename(file));
  const upload=await fetch(endpoint+'/paint/material-maps?'+params,{method:'POST',headers,body});
  if(!upload.ok)throw Error(upload.status+' '+(await upload.text()).slice(0,180));
  const initial=await current();
  const binding=d=>d.paint.textureLayout[slot].tiles.find(t=>t.number===1012);
  const asset=binding(initial).maps.height.asset;
  assert.equal(initial.paint.assets[asset].width,8192);
  await page.goto(base+'/api/health');
  const edit=await page.evaluate(async({id,slot})=>{
    const endpoint='/api/projects/'+id;
    const {appendStroke,strokeSurfaces}=await import('/texture-layers.mjs');
    const signal=AbortSignal.timeout(120000),files=[];
    const doc=await (await fetch(endpoint)).json();
    const overlay=strokeSurfaces()(8192,5,0,1,1),ctx=overlay.surface.getContext('2d');
    ctx.fillStyle='#929292';
    ctx.fillRect(0,0,1,1);
    const stroke=await appendStroke(doc,slot,'height',1012,overlay,'paint',files,signal);
    if(stroke.origin?.[0]!==5||files[stroke.overlay].size>=1024)throw Error('expected a cropped dab');
    const params=new URLSearchParams({revision:doc.revision,udimSlot:slot,udimChannel:'height'});
    const body=new FormData();
    for(const file of files)body.append('image',file);
    const response=await fetch(endpoint+'/paint/material-maps?'+params,{method:'POST',signal,body,
      headers:{'X-UDIM-Edits':JSON.stringify([stroke])}});
    if(!response.ok)throw Error((await response.text()).slice(0,180));
    return files[stroke.output].size;
  },{id:project,slot});
  const painted=await current();
  assert.equal(painted.revision,initial.revision+1);
  assert.equal(binding(painted).layers[0].source,asset);
  const output=binding(painted).maps.height.asset;
  const download=await fetch(endpoint+'/paint/assets/'+output);
  assert.equal(download.status,200);
  const out=path.join(scratch.path,'Edited.1012.png');
  await pipeline(download.body,createWriteStream(out,{flags:'wx'}));
  assert.equal((await stat(out)).size,edit);
  const {depth,width,height}=await sharp(out).metadata();
  assert.deepEqual([depth,width,height],['ushort',8192,8192]);
  const pixels=input=>sharp(input).toColourspace('grey16').raw({depth:'ushort'}).toBuffer();
  const expected=await pixels(file);
  expected.writeUInt16LE(0x9292,10);
  assert.equal((await pixels(out)).compare(expected),0);
  console.log('PASS M-01 8K gray16 file transfer and 1-pixel stroke',{before:png.size,after:edit});
});
