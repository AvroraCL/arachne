// Channel inspection should use the same painted maps as the PBR viewport,
// including materials other than the active texture set.
import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';
import {withUVBrowser} from './m01-uv-browser.mjs';
import {paintChannels} from '../public/paint-channels.mjs';

await withUVBrowser(async({base,page,project,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const before=await read();
  const channels=Object.fromEntries(paintChannels.map(name=>[name,true]));
  const values={color:'#811060',metallic:.62,roughness:.25,normal:'#c080ee',height:.68,emission:'#21dc30',alpha:.42,ao:.26};
  const edit={op:'add',kind:'fill',patch:{name:'Channel sample',values,channels}};
  const signal={...edit,patch:{...edit.patch,values:{...values,emission:'#dc3028',alpha:.32}}};
  const response=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:before.revision,operations:[edit,{op:'textureSet',name:'Signal',edit:signal}]})});
  if(!response.ok)throw Error(await response.text());
  const current=await read();
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.evaluate(async()=>{
    const T=await import('three'),original=T.Material.prototype.onBeforeRender;
    window.inspected={};
    T.Material.prototype.onBeforeRender=function(...args){
      if(this.userData?.sourceMaterial==='Signal'){
        const bytes=map=>map?.isDataTexture?[...map.image.data.slice(0,4)]:null;
        if(this.isMeshStandardMaterial&&this.emissiveMap?.isDataTexture){
          window.surface={color:bytes(this.map),metallic:bytes(this.metalnessMap),roughness:bytes(this.roughnessMap),
            normal:bytes(this.normalMap),height:bytes(this.bumpMap),emission:bytes(this.emissiveMap),
            alpha:bytes(this.alphaMap),ao:bytes(this.aoMap)};
        }
        const key=this.defines?.ARACHNE_SOURCE_CHANNEL;
        if(this.isMeshBasicMaterial&&key)window.inspected[key]=bytes(this.map);
        if(this.isMeshBasicMaterial&&!key&&this.defines?.PAINT_INSPECT_COMPONENT==='rrr')window.primaryAO=true;
      }
      return original.apply(this,args);
    };
  });
  await page.locator('[data-area-mode=material]:enabled').click();
  const viewport=page.locator('.editor-viewport[data-state=ready]:visible').first();
  await viewport.hover();
  const surface=await until(()=>page.evaluate(()=>window.surface),'Signal 实时材质');
  console.log({surface});
  const canvas=viewport.locator('canvas').first();
  const checkPixels=async(channel,rgb)=>{
    const screenshot=await viewport.screenshot();
    if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'m01-channel-'+channel+'.png')});
    const pixels=await sharp(screenshot).removeAlpha().raw().toBuffer();
    let n=0;
    for(let k=0;k<pixels.length;k+=3)if(pixels[k]===rgb[0]&&pixels[k+1]===rgb[1]&&pixels[k+2]===rgb[2])n++;
    console.log(channel,rgb,n);
    assert.ok(n>200,channel+' display pixels missing');
  };
  await viewport.and(page.locator('[data-material-inspection]')).waitFor();
  for(const channel of paintChannels){
    await canvas.press('c');
    await viewport.and(page.locator('[data-inspected-channel="'+channel+'"]')).waitFor({timeout:5000});
    await until(()=>page.evaluate(key=>key in window.inspected,channel),'读取 '+channel);
    if(channel==='emission')await checkPixels(channel,surface.emission.slice(0,3));
    if(channel==='alpha')await checkPixels(channel,Array(3).fill(surface.alpha[1]));
  }
  const inspected=await page.evaluate(()=>window.inspected);
  console.log({inspected});
  assert.deepEqual(inspected,surface);
  await page.locator('.texture-set-row[aria-label="Signal"]:visible').first().click();
  await until(()=>page.evaluate(()=>window.primaryAO),'切换到已检查的材质');
  await canvas.press('m');
  await viewport.and(page.locator('[data-inspected-channel]')).waitFor({state:'hidden'});
  await page.locator('[data-area-mode=modeling]:enabled').click();
  await viewport.waitFor();
  const area=page.locator('.editor-area[data-editor=viewport]:visible').first();
  await area.locator('.model-tool-rail [data-value=select]').click({button:'right'});
  const circle=page.getByRole('menuitem',{name:/圆形刷选/});
  assert.match(await circle.innerText(),/C/);
  await page.keyboard.press('Escape');
  await canvas.hover();await canvas.press('c');
  await viewport.locator('.editor-model-marquee').waitFor({timeout:5000});
  assert.equal(await viewport.getAttribute('data-inspected-channel'),null);
  assert.equal(await area.getAttribute('data-status-action'),'circleSelect');
  if(process.env.ARACHNE_TEXTURE_PROOFS)await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'m01-channel-model.png')});
  await canvas.press('Escape');
  assert.equal((await read()).revision,current.revision);
});
