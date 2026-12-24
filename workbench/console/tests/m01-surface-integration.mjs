// Run after building the native and WASM kernels. Always edit an isolated copy.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {unzipSync} from 'fflate';
import sharp from 'sharp';
import {createTestRun} from './test-run-directory.mjs';

await using store=await createTestRun('surface-m01-');
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address(),base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:['pipe','inherit','inherit'],env:{...process.env,ARACHNE_SERVICE_STDIN:'1',
    ARACHNE_DATA_DIR:store.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
});
const stopped=once(server,'close');
async function until(check){
  for(let i=0;i<600;i++){
    const result=await check();if(result)return result;
    await delay(200);
  }
  throw Error('M-01 表面操作超时');
}
const cli=async(...args)=>JSON.parse((await promisify(execFile)(path.resolve(process.platform==='win32'?'arachne.exe':'arachne'),
  ['project',...args,'--data-dir',store.path,'--json'])).stdout);
let browser;
try{
  await until(()=>fetch(base+'/api/health').then(r=>r.ok,()=>false));
  const {project}=await cli('open',path.resolve('../../examples/m01/M-01.arcd'));
  const url=base+'/api/projects/'+project;
  const read=async(id=project)=>(await fetch(base+'/api/projects/'+id)).json();
  async function send(route,body){
    const response=await fetch(url+'/paint/'+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...body})});
    if(!response.ok)throw Error(await response.text());
    return response.json();
  }
  const square=width=>sharp({create:{width,height:width,channels:4,background:'#fc631b'}}).png().toBuffer();
  const {asset}=await send('assets',{name:'对位.png',data:(await square(64)).toString('base64')});
  const projector={center:[.165538,-.031104,.529831],normal:[.624695,-.624695,.468521],
    up:[-.331295,.331295,.883452],size:.105,depth:.034,rotation:0};
  await send('commands',{operations:[{op:'add',kind:'decal',patch:{name:'对位',image:asset.id,projector}}]});
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1450,height:900}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400&&r.url().includes('/paint/'))errors.push(r.status()+' '+r.url());});
  await page.goto(base+'/paint.html?project='+project,{waitUntil:'domcontentloaded'});
  await page.locator('[data-area-mode=material]:enabled').click();
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
  const row=l=>page.locator('[data-layer-id="'+l.id+'"] .layer-select:visible');
  const button=name=>page.getByRole('button',{name,exact:true});
  async function tool(name){
    await button('表面工具').click();
    await page.getByRole('menuitem',{name,exact:true}).click();
  }
  const decals=async()=>(await read()).paint.layers.filter(l=>l.projector);
  async function apply(){
    await page.locator('.surface-controls .primary').click();
    await page.locator('.surface-controls').waitFor({state:'detached'});
  }
  await row((await decals())[0]).click();
  await tool('自由变换贴花');
  await page.locator('.surface-uv [data-drag=move]').waitFor();
  const handle=page.locator('.editor-viewport [data-drag=move]');
  const box=await handle.boundingBox();
  const x=box.x+box.width/2,y=box.y+box.height/2;
  await page.mouse.move(x,y);await page.keyboard.down('Alt');await page.mouse.down();
  await page.mouse.move(x+9,y,{steps:3});await page.mouse.up();await page.keyboard.up('Alt');
  await apply();
  const layers=await decals();assert.equal(layers.length,2);
  assert.notDeepEqual(layers[0].projector.center,layers[1].projector.center);
  await row(layers[0]).click();await row(layers[1]).click({modifiers:['Shift']});
  await tool('自由变换贴花');
  await page.locator('.surface-controls').getByLabel('比例 %',{exact:true}).fill('115');
  await page.locator('.surface-controls').getByLabel('旋转 °',{exact:true}).fill('15');
  await apply();
  const moved=await decals();
  for(const [i,l] of moved.entries()){
    assert.ok(Math.abs(l.projector.size/layers[i].projector.size-1.15)<1e-6);
    assert.notDeepEqual(l.projector.up,layers[i].projector.up);
  }
  await row(moved[0]).click();
  const chooser=page.waitForEvent('filechooser');
  await tool('替换高清原稿');
  await (await chooser).setFiles({name:'高清.png',mimeType:'image/png',buffer:await square(256)});
  await until(async()=> (await decals())[0].image!==asset.id);
  const replaced=(await decals())[0];
  assert.deepEqual(replaced.projector,moved[0].projector);
  assert.equal((await read()).paint.assets[replaced.image].width,256);
  await tool('检查贴图');
  await page.locator('.surface-report strong').waitFor();
  await page.locator('.surface-report button').first().click();
  await page.locator('.surface-uv circle.pin').waitFor();
  await page.locator('.surface-controls button').last().click();
  await tool('跨缝钢笔');
  // Two neighbouring physical faces on separate islands of the M-01 Porcelain map.
  const canvas=await page.locator('.surface-uv canvas').boundingBox();
  for(const [u,v] of [[.911069,.003467],[.850073,.003467],[.993392,.159915],[.993392,.138770]])
    await page.mouse.click(canvas.x+u*canvas.width,canvas.y+v*canvas.height);
  await page.locator('.surface-controls button').filter({hasText:'闭合'}).click();
  await page.locator('.surface-controls').getByLabel('填色',{exact:true}).check();
  await apply();
  const saved=await read(),key=saved.paint.layers.at(-1).documentMaps.color;
  const image=saved.paint.imageDocuments[key];
  assert.equal(image.paths[0].geometry.anchors.length,4);
  assert.equal(image.layers.length,4);
  const file=path.join(store.path,'seam.arcd');
  await cli('save','--project',project,'--output',file);
  const reopened=await read((await cli('open',file)).project);
  assert.deepEqual(reopened.paint.imageDocuments[key],image);
  assert.deepEqual(reopened.paint.layers,saved.paint.layers);
  assert.deepEqual(errors,[]);
  console.log('PASS M-01 copied, transformed, replaced, inspected, painted across UV seams and reopened');
  if(process.argv.includes('--export')){
    async function job(type,extra={}){
      const {id}=await send(type,{...extra,requestId:crypto.randomUUID()});
      return until(async()=>{
        const item=await (await fetch(url+'/jobs/'+id)).json();
        if(['failed','interrupted','cancelled'].includes(item.status))throw Error(item.error||item.stage);
        return item.status==='completed'&&item;
      });
    }
    const preview=await job('preview');
    const result=await job('export-textures',{previewId:preview.id,confirmed:true,texturePreset:'unreal-orm'});
    const bytes=await (await fetch(new URL(result.packageUrl,base))).arrayBuffer();
    const name='presets/unreal-orm/BaseColor.png';
    const maps=unzipSync(new Uint8Array(bytes),{filter:entry=>entry.name===name});
    const {data,info}=await sharp(maps[name]).raw().toBuffer({resolveWithObject:true});
    for(const l of image.layers.filter(l=>l.shape.fill)){
      const start=(Math.round(l.y*info.height)*info.width+Math.round(l.x*info.width))*info.channels;
      assert.equal('#'+data.subarray(start,start+3).toString('hex'),l.shape.fill);
    }
    console.log('PASS verified filled pixels on both sides of the seam in the exported 4K base colour');
  }
  const atlas=await sharp({create:{width:128,height:64,channels:4,background:'#fc631b'}}).png().toBuffer();
  const before=await read();
  await send('assets',{name:'板面.png',data:atlas.toString('base64'),placement:{uvAtlas:true},textureSet:before.source.material});
  const after=await read(),plate=after.paint.layers.at(-1);
  assert.equal(after.revision,before.revision+1);
  assert.equal(plate.kind,'decal');
  assert.equal(plate.space,'uv');
  assert.deepEqual([plate.x,plate.y,plate.scale,...plate.uvScale],[.5,.5,1,1,2]);
  console.log('PASS rectangular panel artwork occupies the full original UV in one operation');
}finally{
  await browser?.close();server.stdin.end();await stopped;
}
