// Minimal PMX 2.0 with a skinned quad, no external model or music needed.
import {withUVBrowser} from './m01-uv-browser.mjs';
import {pulse} from './audio-pulse.mjs';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import sharp from 'sharp';

function plane({textured=false,invalid='',split=false}={}){
  const bytes=[];
  const b=(...a)=>bytes.push(...a);
  const i=n=>{const a=Buffer.alloc(4);a.writeInt32LE(n);b(...a);};
  const f=(...xs)=>{for(const x of xs){const a=Buffer.alloc(4);a.writeFloatLE(x);b(...a);}};
  const str=s=>{const a=Buffer.from(s);i(a.length);b(...a);};
  b(...Buffer.from('PMX '));f(2);b(8,1,0,1,1,1,1,1,1);
  str('Plane');str('Plane');str('');str('');
  i(4);for(const [x,y] of [[0,0],[1,0],[1,1],[0,1]]){
    f(invalid==='position'?NaN:x,y,0,0,0,invalid==='normal'?Infinity:1,
      invalid==='uv'?-Infinity:x,y);b(0,0);f(1);
  }
  i(6);b(0,1,2,0,2,3);i(textured?1:0);if(textured)str('color.png');
  const materials=split?['Left','Right']:['White'];
  i(materials.length);
  for(const name of materials){
    str(name);str(name);f(invalid==='material'?NaN:1,1,1,1,0,0,0,1,0,0,0);b(1);
    f(0,0,0,1,1);b(textured?0:255,255,0,1,0);str('');i(6/materials.length);
  }
  i(1);str('root');str('root');f(0,0,0);b(255);i(0);b(0,0);f(0,1,0);
  i(split?1:0);
  if(split){
    str('Lift');str('Lift');b(1,1);i(1);b(0);f(0,1,0);
  }
  i(0);i(0);i(0);
  return Buffer.from(bytes);
}

await withUVBrowser(async({data,page,base,project,errors})=>{
  await promisify(execFile)(path.resolve(process.platform==='win32'?'arachne.exe':'arachne'),
    ['aep','enable','mmd','--data-dir',data,'--json']);
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('#open-settings:enabled').waitFor({timeout:45000});
  const audio=pulse(),model=plane(),dialog=page.locator('#mmd-import');
  const endpoint=base+'/api/projects/mmd';
  for(const [field,reason] of [['position','顶点坐标'],['normal','顶点法线'],['uv','UV 坐标'],['material','材质颜色']]){
    const invalid=new FormData();
    invalid.append('model',new Blob([plane({invalid:field})]),'broken.pmx');
    const response=await fetch(endpoint+'?physics=0',{method:'POST',headers:{Origin:base,'X-Arachne-MMD':'1'},body:invalid});
    const {error}=await response.json();
    assert.equal(response.status,400,error);
    assert.ok(error.includes(reason),error);
  }
  // The two triangles share vertex 0 but belong to distinct materials. The
  // shape must move both seam copies and each must keep its bone weight.
  const split=new FormData();
  split.append('model',new Blob([plane({split:true})]),'split.pmx');
  const response=await fetch(endpoint+'?physics=0',{method:'POST',headers:{Origin:base,'X-Arachne-MMD':'1'},body:split});
  const result=await response.json();
  assert.equal(response.status,201,result.error);
  const {paint:{animation:clip}}=await (await fetch(base+'/api/projects/'+result.id)).json();
  assert.deepEqual(Object.keys(clip.shapes[0].deltas),['0','3']);
  assert.deepEqual(clip.shapes[0].deltas[0],clip.shapes[0].deltas[3]);
  assert.deepEqual(Object.values(clip.bones[0].weights),Array(6).fill(1));
  let track;
  const png=await sharp({create:{width:8,height:8,channels:3,background:'#7acaff'}}).png().toBuffer();
  for(const [packed,textured] of [[true,false],[true,true],[false,true]]){
    await page.evaluate(async()=>{
      const m=await import('/mmd-dialog.mjs');
      window.mmdOpened=null;
      void m.showMmd(id=>{window.mmdOpened=id;});
    });
    await dialog.locator('[name=model]').setInputFiles({name:'quad.pmx',mimeType:'application/octet-stream',buffer:textured?plane({textured:true}):model});
    if(textured)await dialog.locator('[name=textures]').setInputFiles({name:'color.png',mimeType:'image/png',buffer:png});
    await dialog.locator('[name=music]').setInputFiles({name:'脉冲.wav',mimeType:'audio/wav',buffer:audio});
    await dialog.locator('[name=physics]').uncheck();
    assert.equal(await dialog.locator('[name=pack]').isChecked(),true);
    if(!packed)await dialog.locator('[name=pack]').uncheck();
    const pending=page.waitForResponse(r=>r.url().startsWith(endpoint));
    await dialog.locator('button.primary').click();
    const response=await pending,result=await response.json();
    assert.equal(response.status(),201,result.error);
    assert.deepEqual(result.report.missingTextures,[]);
    await page.waitForFunction(id=>window.mmdOpened===id,result.id);
    await dialog.locator('button.primary').click();
    await dialog.waitFor({state:'detached'});
    const url=base+'/api/projects/'+result.id;
    const d=await(await fetch(url)).json();
    [track]=d.paint.animation.sounds;
    assert.equal(!!track.packed,packed);
    assert.equal(track.name,'脉冲.wav');
    const media=await fetch(url+'/soundtrack/'+track.id);
    assert.equal(media.status,packed?200:404);
    if(packed)assert.ok(Buffer.from(await media.arrayBuffer()).equals(audio));
  }
  const form=new FormData();
  form.append('model',new Blob([model]),'quad.pmx');
  form.append('sound',new Blob([JSON.stringify(track)]),'sound.json');
  const broken=Buffer.from(audio);broken[100]^=1;
  form.append('audio',new Blob([broken]),'broken.bin');
  const bad=await fetch(endpoint+'?physics=0',{method:'POST',headers:{Origin:base,'X-Arachne-MMD':'1'},body:form});
  assert.equal(bad.status,400,await bad.text());
  assert.deepEqual(errors,[]);
  console.log('PASS MMD audio in PMX with and without maps, local-only opt-out and damaged soundtrack rejection');
});
