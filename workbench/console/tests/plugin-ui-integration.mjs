// Exercise the unmodified browser workbench against its native sample in a fresh profile.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {setTimeout as pause} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js';
import {createTestRun} from './test-run-directory.mjs';
import {nativeDemoProjectId} from '../demo-source.mjs';

const root=path.resolve(import.meta.dirname,'..');
await using folder=await createTestRun('plugin-ui-');
const env={...process.env,ARACHNE_DATA_DIR:folder.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_SERVICE_STDIN:'1'};
const probe=net.createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const {port}=probe.address();
await new Promise(ok=>probe.close(ok));
const origin='http://127.0.0.1:'+port;
const seed=spawn(process.execPath,['scripts/seed-native-demo.mjs'],{cwd:root,env,windowsHide:true,stdio:'inherit'});
assert.equal((await once(seed,'exit'))[0],0);
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:root,env,windowsHide:true,
  stdio:['pipe','inherit','inherit']});
const stopped=once(server,'exit');
let browser,page;
try{
  for(let i=0;i<150;i++){
    if(await fetch(origin+'/api/health').then(r=>r.ok,()=>false))break;
    assert.ok(i<149&&server.exitCode===null);
    await pause(100);
  }
  browser=await chromium.launch({executablePath:env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  page=await browser.newPage({viewport:{width:1480,height:970}});
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(45000);
  await page.goto(origin+'/paint.html?project='+nativeDemoProjectId);
  await page.locator('#open-texture-sets').waitFor({state:'attached'});
  assert.equal(await page.locator('#open-plugins').count(),1,'Window menu should expose plugin management');
  const windowMenu=page.locator('#window-menu>summary');
  const panel=page.locator('.texture-pages:visible').first();
  if(!await panel.count()){
    await windowMenu.click();await page.locator('#open-texture-sets').click();
  }
  await panel.locator('[data-flow="texture.expand"]').click();
  const manage=async()=>{
    if(!await page.locator('#open-plugins').isVisible())await windowMenu.click();
    await page.locator('#open-plugins').click();
    await dialog.waitFor();
  };
  const dialog=page.getByRole('dialog',{name:'插件管理'});
  const row=id=>dialog.locator('[data-plugin-id="'+id+'"]');
  const button=name=>panel.getByRole('button',{name,exact:true});
  const action=async(id,name)=>{
    if(name==='uninstall')page.once('dialog',alert=>alert.accept());
    const response=page.waitForResponse(r=>r.url()===origin+'/api/plugins/'+id+'/'+name);
    await row(id).locator('[data-action="'+name+'"]').click();
    assert.equal((await response).status(),200);
    await page.locator('#plugin-manager[aria-busy]').waitFor({state:'detached'});
  };
  const install=async bytes=>{
    const response=page.waitForResponse(r=>r.url()===origin+'/api/plugins/install');
    await dialog.locator('input[type=file]').setInputFiles({name:'test.zip',mimeType:'application/zip',buffer:Buffer.from(bytes)});
    assert.equal((await response).status(),201);
  };
  const close=()=>dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await button('Camo Translator').waitFor();
  await page.evaluate(()=>document.documentElement.dataset.camo='false');
  assert.equal(await button('Camo Translator').isVisible(),false,'the existing workbench preference still hides the bundled action');
  await page.evaluate(()=>document.documentElement.dataset.camo='true');
  await button('Camo Translator').waitFor();
  await manage();
  const example=path.resolve(root,'../../examples/plugins/basecolor');
  const files=Object.fromEntries(await Promise.all(['plugin.json','main.mjs'].map(async f=>[f,await fs.readFile(path.join(example,f))])));
  await page.route(origin+'/api/plugins',route=>route.fulfill({status:503,json:{error:'目录暂不可用'}}),{times:1});
  await install(zipSync(files));
  await page.locator('#plugin-manager[aria-busy]').waitFor({state:'detached'});
  assert.match(await dialog.locator('output').innerText(),/已安装.*刷新/);
  await close();await manage();
  await row('example.basecolor').waitFor();
  assert.equal(await button('导出首瓦片底色').count(),0);
  await action('example.basecolor','enable');
  const sample=path.resolve(root,'../../examples/plugins/project-list');
  const cmdFiles=Object.fromEntries(await Promise.all(['plugin.json','main.mjs'].map(async f=>[f,await fs.readFile(path.join(sample,f))])));
  await install(zipSync(cmdFiles));
  await action('example.project-list','enable');
  const abortVerification=await page.evaluate(async()=>{
    const {executeWorker}=await import('/plugin-worker.mjs');
    const {plugins}=await (await fetch('/api/plugins')).json();
    const plugin=plugins.find(p=>p.id==='example.project-list');
    const abort=new AbortController();
    let delivered=false;
    try{
      await executeWorker(plugin,{signal:abort.signal,context:{projects:[]},
        verify:signal=>new Promise(resolve=>{
          signal?.addEventListener('abort',()=>{delivered=true;resolve();},{once:true});
          abort.abort();setTimeout(resolve,50);
        }),download:()=>{throw Error('unexpected download');},notice:()=>{}});
    }catch(e){return e.name==='AbortError'&&delivered;}
    return false;
  });
  assert.ok(abortVerification,'cancellation must reach final revision verification');
  if(process.env.ARACHNE_KEEP_TEST_DATA==='1')await page.screenshot({path:path.join(folder.path,'installed.png')});
  await action('camo','disable');
  await close();
  await windowMenu.click();
  const commandDownload=page.waitForEvent('download');
  await page.getByRole('button',{name:'导出工作台工程清单',exact:true}).click();
  const projects=JSON.parse(await fs.readFile(await (await commandDownload).path(),'utf8'));
  const native=projects.find(p=>p.id===nativeDemoProjectId);
  assert.ok(native?.name);
  assert.deepEqual(Object.keys(native).sort(),['id','name','revision']);
  assert.equal(await panel.getByText('导出工作台工程清单').count(),0);
  await button('导出首瓦片底色').waitFor();
  assert.equal(await button('Camo Translator').count(),0);
  const download=page.waitForEvent('download',{timeout:60000});
  await button('导出首瓦片底色').click();
  const saved=await download;
  assert.equal(saved.suggestedFilename(),'BaseColor.1001.png');
  const bytes=await fs.readFile(await saved.path());
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.ok(bytes.readUInt32BE(16)>=512);
  await manage();
  await action('example.basecolor','uninstall');
  await action('example.project-list','uninstall');
  await action('camo','enable');
  const limited={id:'demo.denied',api:1,point:'texture.export',name:'权限检查',version:'1.0.0',permissions:[]};
  await install(zipSync({'plugin.json':strToU8(JSON.stringify(limited)),
    'main.mjs':strToU8("async function run(api){await api.png(1001);return {message:'Unexpected success'}}")}));
  await action('demo.denied','enable');
  const probeManifest={...limited,id:'demo.isolation',name:'隔离检查'};
  await install(zipSync({'plugin.json':strToU8(JSON.stringify(probeManifest)),
    'main.mjs':strToU8("async function run(){let blocked=false;try{await fetch('/api/health')}catch{blocked=true}return {message:blocked&&typeof document==='undefined'&&typeof process==='undefined'?'隔离通过':'隔离失败'}}")}));
  await action('demo.isolation','enable');
  if(process.env.ARACHNE_KEEP_TEST_DATA==='1')await page.screenshot({path:path.join(folder.path,'manager.png')});
  await close();
  await button('Camo Translator').waitFor();
  assert.equal(await button('导出首瓦片底色').count(),0);
  await button('权限检查').click();
  await panel.locator('output').filter({hasText:'权限'}).waitFor();
  await button('隔离检查').click();
  await panel.locator('output').filter({hasText:'隔离通过'}).waitFor();
  assert.deepEqual(errors,[]);
  console.log('PASS real install, activation, PNG download, uninstall, Camo toggle, denied access and isolated Worker');
}catch(error){
  if(page)console.error((await page.locator('body').innerText()).slice(-720));
  throw error;
}finally{
  await browser?.close();
  server.stdin.end();
  await stopped;
}
