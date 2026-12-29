import assert from 'node:assert/strict';
import path from 'node:path';
import {withUVBrowser} from './m01-uv-browser.mjs';
import {activePaintChannels} from '../public/paint-channels.mjs';

await withUVBrowser(async({base,page,project,until})=>{
  const route=base+'/api/projects/'+project;
  const read=async()=> (await fetch(route)).json();
  const before=await read();
  const patch={name:'Secondary height',channels:{color:false,metallic:false,roughness:false,height:true},
    values:{color:'#333333',metallic:0,roughness:.5,height:.71}};
  const layout={Graphite:{size:512,tiles:[{number:1001,maps:{ao:{color:'#404040'}}}]}};
  const response=await fetch(route+'/paint/commands',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:before.revision,operations:[
      {op:'textureSet',name:'Signal',edit:{op:'add',kind:'fill',patch}},{op:'textureLayout',layout}
    ]})});
  if(!response.ok)throw Error(await response.text());
  const current=await read();
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  const viewport=page.locator('.editor-viewport[data-state=ready][data-material-inspection]:visible').first();
  await viewport.waitFor();
  const available=()=>page.locator('select[aria-label="视口材质通道"]').first().evaluate(s=>Array.from(s.options,o=>o.value));
  const options=await available();
  console.log({primary:activePaintChannels(current.paint),signal:activePaintChannels(current.paint.textureSets.Signal),options});
  assert.ok(options.includes('height'));
  assert.ok(options.includes('ao'));
  const canvas=viewport.locator('canvas').first();
  for(const key of options.filter(Boolean)){
    await canvas.press('c');
    await viewport.and(page.locator('[data-inspected-channel="'+key+'"]')).waitFor({timeout:5000});
    if(['height','ao'].includes(key)&&process.env.ARACHNE_TEXTURE_PROOFS)
      await page.screenshot({path:path.join(process.env.ARACHNE_TEXTURE_PROOFS,'m01-extra-'+key+'.png')});
  }
  // Undo while the removed tile-only channel is still on screen.
  await canvas.press('Control+z');
  await until(async()=>!(await available()).includes('height')&&!(await available()).includes('ao'),'撤销副槽通道');
  await viewport.and(page.locator('[data-inspected-channel]')).waitFor({state:'hidden',timeout:5000});
  await canvas.press('Control+Shift+z');
  await until(async()=>(await available()).includes('height')&&(await available()).includes('ao'),'重做副槽通道');
  assert.deepEqual(await available(),options);
});
