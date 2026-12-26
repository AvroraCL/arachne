import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {layerFootprint,preflightPlan} from '../public/material-preflight.mjs';

// White panel, raised cap from a different material, two 45° slopes.
export async function verifyProjectionLimits({page,api,url,paint,origin,folder,python}){
  const before=await api(url);
  const data=execFileSync(python,['-c','from PIL import Image;import sys;Image.new("RGB",(16,16),"#ff0000").save(sys.stdout.buffer,"PNG")']).toString('base64');
  const {document:upload,asset}=await api(paint+'/assets',{revision:before.revision,name:'red.png',data});
  const projector={center:[0,0,0],normal:[0,0,1],up:[0,1,0],size:2,depth:.3,rotation:0};
  const add=p=>api(paint+'/commands',{revision:upload.revision,operations:[
    {op:'add',kind:'decal',patch:{name:'限制测试',image:asset.id,projector:p}}
  ]});
  for(const invalid of [{frontDepth:-1},{maxAngle:91},{occlusion:'off'}])
    await assert.rejects(add({...projector,...invalid}),/三维投影/);
  const initial=await add(projector);
  const section=page.locator('details[data-property-section=projection]:visible').first();
  async function open(){
    await page.reload();
    await page.locator('[data-area-mode=material]').click();
    await page.getByRole('button',{name:'选择图层内容 · 限制测试',exact:true}).click();
    if(await section.getAttribute('open')===null)await section.locator('summary').click();
  }
  const number=name=>section.getByRole('spinbutton',{name,exact:true});
  async function edit(action){
    await section.locator('xpath=ancestor::form[@aria-busy="false"]').waitFor();
    const saving=page.waitForResponse(r=>r.url().endsWith('/paint/commands'));
    await action();
    const response=await saving;
    assert.ok(response.ok(),await response.text());
    return response.json();
  }
  const set=(name,value)=>edit(async()=>{await number(name).fill(String(value));await number(name).press('Tab');});
  // Green component under cap, on bare flat, and on sloping side respectively.
  async function probe(doc,expected){
    const response=await fetch(origin+paint+'/live',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision:doc.revision,resolution:256,format:'pbr8'})});
    assert.ok(response.ok);
    const frame=Buffer.from(await response.arrayBuffer());
    assert.deepEqual([61,83,114].map(x=>frame[(128*256+x)*15+1]),expected);
    const map=await layerFootprint(preflightPlan(doc,doc.paint.layers.at(-1)),256,undefined,origin);
    assert.deepEqual([61,83,114].map(x=>map[128*256+x]),expected.map(green=>Number(!green)));
  }
  await open();
  await probe(initial,[255,0,0]);
  const viewport=page.locator('.editor-viewport[data-state=ready]').first();
  await viewport.waitFor();
  await section.getByRole('button',{name:'投影预检…'}).click();
  const audit=viewport.locator('.material-preflight');
  await audit.locator('output').filter({hasText:'4K ·'}).waitFor({timeout:60000});
  assert.match(await audit.locator('output').textContent(),/[1-9]\d* 个风险面/);
  await audit.getByRole('button',{name:'只看风险'}).click();
  await page.keyboard.press('Escape');
  await audit.waitFor({state:'detached'});
  assert.equal((await api(url)).revision,initial.revision);
  await edit(()=>section.getByRole('checkbox',{name:'分开前后深度'}).check());
  await probe(await set('向外深度',.02),[255,0,0]);
  await probe(await set('最大夹角 (°)',30),[255,0,255]);
  const clipped=await edit(async()=>{
    await section.getByRole('button',{name:'遮挡范围'}).click();
    await page.getByRole('option',{name:'仅投影范围内',exact:true}).click();
  });
  await probe(clipped,[0,0,255]);
  const undone=await api(paint+'/undo',{revision:clipped.revision});
  await probe(undone,[255,0,255]);
  const redone=await api(paint+'/redo',{revision:undone.revision});
  await open();
  assert.deepEqual((await api(url)).paint.layers.at(-1).projector,{...projector,frontDepth:.02,maxAngle:30,occlusion:'volume'});
  const job=await api(paint+'/preview',{revision:redone.revision,requestId:'projection-limits'});
  let result;
  for(let n=0;n<900;n++){
    result=await api(url+'/jobs/'+job.id);
    if(result.status==='failed')throw Error(result.error);
    if(result.status==='completed')break;
    await delay(200);
  }
  assert.equal(result.status,'completed');
  assert.equal(result.paintReport.uv_unchanged,true);
  const file=path.join(folder,'projection-limits.png');
  await fs.writeFile(file,Buffer.from(await (await fetch(origin+result.colorUrl)).arrayBuffer()));
  execFileSync(python,['-c',[
    'from PIL import Image; import sys','im=Image.open(sys.argv[1]).convert("RGB")',
    'assert im.size==(4096,4096)','values=[im.getpixel((16*x+8,2048))[1] for x in (61,83,114)]',
    'assert values==[0,0,255],values'
  ].join('\n'),file]);
  let current=redone;
  for(let i=0;i<6;i++)current=await api(paint+'/undo',{revision:current.revision});
  assert.deepEqual(current.paint.layers,before.paint.layers);
  await page.reload();
  console.log('Decal depth, angle and scene/volume occlusion agree in live view and 4K bake.');
}
