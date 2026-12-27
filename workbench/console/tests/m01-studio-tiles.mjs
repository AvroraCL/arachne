// Real M-01 geometry, including a primary slot fully outside the first page.
import {withUVBrowser} from './m01-uv-browser.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

await withUVBrowser(async({base,project,page})=>{
  const far=process.argv.includes('--trace-far');
  const [du,dv]=far?[8,99]:[1,1];
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  async function run(op,data){
    const revision=(await read()).revision;
    const reply=await fetch(route+'/paint/'+op,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision,...data})});
    if(!reply.ok)throw Error((await reply.text()).slice(0,240));
    return reply.json();
  }
  const ink=Object.values((await read()).paint.assets).find(asset=>asset.name.includes('M-01'));
  const layout={
    Porcelain:{size:512,tiles:[{number:1001+du+dv*10,size:4096,color:'#ef1010',maps:{roughness:{asset:ink.id}}}]},
    Signal:{size:512,tiles:[{number:1001,color:'#10ef10'}]}
  };
  await run('commands',{operations:[{op:'textureLayout',layout}]});
  const {layout:parts}=await run('mesh-edit',{preview:true,uvMaterial:'Porcelain',uvSet:0});
  const changes=parts.map(({node,primitive,vertices})=>({node,primitive,points:vertices.map(([u,v],i)=>[i,u+du,v-dv])}));
  await run('mesh-edit',{operation:{type:'uvEdit',material:'Porcelain',udim:true,changes}});
  const before=await read();
  const answer=await fetch(base+'/api/extensions',{method:'POST',headers:{Origin:base,'Content-Type':'application/json','X-Arachne-Panel':'extensions'},
    body:JSON.stringify({action:'enable',id:'photo-studio'})});
  assert.ok(answer.ok);
  page.setDefaultTimeout(45000);
  const bad=[];
  page.on('response',async res=>{
    if(res.status()>=400&&res.url().includes('/paint/')){
      const reason=(await res.text().catch(()=>'' )).slice(0,170);
      bad.push([res.url().split('/paint/')[1],reason]);console.log(bad.at(-1));
    }
  });
  page.on('console',msg=>{if(msg.type()==='error')console.log(msg.text().slice(0,300));});
  if(far)await page.addInitScript(()=>localStorage.setItem('arachne-viewport-sampling-v1',
    JSON.stringify({maxSamples:2,denoise:false,adaptive:false})));
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=material]:enabled').first().click();
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
  await page.getByRole('button',{name:'表面工具',exact:true}).click();
  await page.getByRole('menuitem',{name:'摄影棚与海报',exact:true}).click();
  const studio=page.locator('dialog[data-addon="photo-studio"]');
  await studio.locator('fieldset:not([disabled])').waitFor({timeout:120000});
  const status=await studio.locator('pre').textContent();
  assert.match(status,/拖动预览/);
  // Force the in-between resolution and check that the real compositor, not
  // just the selector, received the new settings before exporting.
  const live=page.waitForResponse(res=>res.url().endsWith('/paint/live')&&res.status()===200&&
    res.request().postDataJSON().resolution===1024&&res.request().postDataJSON().tileBase===true);
  await studio.getByLabel('材质精度').selectOption('s1024');
  assert.equal(await (await live).finished(),null);
  await studio.locator('fieldset:not([disabled])').waitFor({timeout:120000});
  assert.match(await studio.locator('pre').textContent(),/材质 1024 px/);
  await studio.getByLabel('版式',{exact:true}).selectOption('photo');
  await studio.getByLabel('透明背景').check();
  const png=page.waitForEvent('download');
  await studio.getByText('导出 PNG').click();
  const output=await (await png).path();
  if(process.env.ARACHNE_ADDON_SHOTS){
    await fs.mkdir(process.env.ARACHNE_ADDON_SHOTS,{recursive:true});
    await fs.copyFile(output,path.join(process.env.ARACHNE_ADDON_SHOTS,'tiled-studio.png'));
  }
  const {data,info}=await sharp(output).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  let red=0,green=0,clear=0;
  for(let i=0;i<data.length;i+=4){
    const [r,g,b,a]=[data[i],data[i+1],data[i+2],data[i+3]];
    if(a===0)clear++;
    if(a>200&&r>70&&r>g*2&&r>b*2)red++;
    if(a>200&&g>70&&g>r*2&&g>b*2)green++;
  }
  console.log('Studio UDIM PNG',info.width,info.height,{red,green,clear});
  assert.ok(red>5000&&green>250&&clear>20000);
  if(far){
    await studio.getByRole('button',{name:'关闭',exact:true}).click();
    await page.setViewportSize({width:1100,height:720});
    const view=page.locator('.editor-viewport[data-state=ready]:visible').first();
    await page.locator('[data-flow="viewport.shading.path-traced"]:visible').first().click();
    await page.mouse.move(2,2);
    await view.locator('xpath=self::*[@data-render-phase="ready"]').waitFor({timeout:120000});
    const bytes=await view.locator(':scope > canvas').first().screenshot();
    if(process.env.ARACHNE_ADDON_SHOTS)await fs.writeFile(path.join(process.env.ARACHNE_ADDON_SHOTS,'trace-1999.png'),bytes);
    const samples=await sharp(bytes).removeAlpha().raw().toBuffer();
    let shell=0,trim=0;
    for(let i=0;i<samples.length;i+=3){
      const r=samples[i],g=samples[i+1],b=samples[i+2];
      if(r>60&&r>g*1.6&&r>b*1.6)shell++;
      if(g>60&&g>r*1.6&&g>b*1.6)trim++;
    }
    console.log('M-01 traced UDIM 1999 and 1001',{shell,trim});
    assert.ok(shell>900&&trim>180);
  }
  assert.equal((await read()).revision,before.revision);
  assert.deepEqual(bad,[]);
});
