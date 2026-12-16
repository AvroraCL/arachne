// Exercise the unmodified browser workbench against its native sample in a fresh profile.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {setTimeout as pause} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {zipSync,unzipSync,strToU8} from 'three/addons/libs/fflate.module.js';
import {createTestRun} from './test-run-directory.mjs';
import {nativeDemoProjectId} from '../demo-source.mjs';

const root=path.resolve(import.meta.dirname,'..');

async function checkParameters(page,{manage,install,action,close,tab,windowMenu,screenshot}){
  const sample=path.resolve(root,'../../examples/plugins/project-summary');
  const files=Object.fromEntries(await Promise.all(['plugin.json','main.mjs'].map(async f=>[f,await fs.readFile(path.join(sample,f))])));
  const id='example.project-summary';
  await manage();await install(zipSync(files));await action(id,'enable');await close();
  let executions=0;
  page.on('worker',worker=>{if(worker.url().includes('/api/plugins/'+id+'/'))executions++;});
  const dialog=page.getByRole('dialog',{name:'工程交付清单'});
  const field=name=>dialog.getByLabel(name,{exact:true});
  const run=dialog.getByRole('button',{name:'运行'});
  async function exportJson(){
    const download=page.waitForEvent('download');
    await run.click();
    const saved=await download;
    assert.equal(saved.suggestedFilename(),'projects.json');
    await dialog.waitFor({state:'detached'});
    return JSON.parse(await fs.readFile(await saved.path(),'utf8'));
  }
  await tab(id).click();
  await page.waitForFunction(id=>document.querySelector('#plugin-parameters[open]')||
    !document.querySelector('[data-plugin-tab="'+id+'"]').disabled,id);
  assert.ok(await dialog.isVisible(),'an API 2 command with required inputs should open the host form');
  assert.equal(await field('操作').inputValue(),'summary');
  assert.equal(await field('最多列出').inputValue(),'100');
  assert.equal(await field('包含修订号').isChecked(),true);
  await run.click();
  assert.ok(await field('清单标题').evaluate(el=>el.validity.valueMissing));
  await field('清单标题').fill('项目交付');
  await field('最多列出').fill('1.5');
  await run.click();
  assert.ok(await field('最多列出').evaluate(el=>el.validity.stepMismatch));
  await field('最多列出').fill('1');
  await field('包含修订号').uncheck();
  assert.equal(executions,0,'opening and validating the form must never launch a worker');
  const appearance=await dialog.evaluate(el=>{
    const style=e=>getComputedStyle(e);
    const controls=[...el.querySelectorAll('span,button,input,select')];
    return {background:style(el).backgroundColor,run:style(el.querySelector('[data-run]')).backgroundColor,
      sizes:[...new Set(controls.map(e=>style(e).fontSize))],heading:style(el.querySelector('h2')).fontSize,
      weights:[...new Set([...controls,el.querySelector('h2')].map(e=>style(e).fontWeight))]};
  });
  assert.deepEqual(appearance,{background:'rgb(40, 40, 40)',run:'rgb(53, 80, 120)',sizes:['14px'],heading:'20px',weights:['400']});
  assert.doesNotMatch(await dialog.innerText(),/[·•]|inputSchema|user_briefing|原工程未修改|SHA-256/);
  await screenshot('parameters-summary');
  const summary=await exportJson();
  assert.equal(summary.title,'项目交付');
  assert.equal(summary.projects.length,1);
  assert.equal(summary.projects[0].id,nativeDemoProjectId);
  assert.ok(!Object.hasOwn(summary.projects[0],'revision'));

  await windowMenu.click();
  await page.locator('[data-plugin-command="'+id+'"]').click();
  await field('操作').selectOption('search');
  assert.equal(await field('清单标题').count(),0);
  assert.equal(await field('文件格式').inputValue(),'TXT');
  await field('工程名称包含').fill('示例');
  await field('文件格式').selectOption('JSON');
  await screenshot('parameters-search');
  const search=await exportJson();
  assert.equal(search.title,'示例');
  assert.equal(search.projects[0].id,nativeDemoProjectId);
  assert.equal(search.projects[0].revision,0,'fields from the previous operation must not leak into the next');
  await tab(id).click();
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.equal(executions,2);
  await manage();await action(id,'disable');await close();
}

async function checkParameterTypes(page,{manage,install,action,close,tab}){
  const manifest={id:'demo.fields',name:'参数测试',version:'1.0.0',api:2,point:'texture.export',permissions:['download'],
    commands:[{id:'measure',description:'测量',inputSchema:{type:'object',additionalProperties:false,required:['amount','enabled'],
      properties:{amount:{type:'number',minimum:0,maximum:10,description:'<b>长度</b>'},
        enabled:{type:'boolean',description:'标记'},scale:{type:'integer',description:'倍率',enum:[0,1,2],minimum:1,default:1}}}}]};
  await manage();
  await install(zipSync({'plugin.json':strToU8(JSON.stringify(manifest)),
    'main.mjs':strToU8("function run(api){return {file:{name:'params.json',blob:new Blob([JSON.stringify(api.params)])}}}")}));
  await action(manifest.id,'enable');await close();
  const dialog=page.getByRole('dialog',{name:manifest.name});
  const launch=async()=>{await tab(manifest.id).click();await dialog.waitFor();};
  await launch();
  assert.equal(await dialog.locator('b').count(),0,'a field description is plain text');
  assert.equal(await dialog.getByLabel('操作').isVisible(),false);
  const amount=dialog.getByLabel('<b>长度</b>');
  await amount.fill('11');
  await dialog.getByRole('button',{name:'运行'}).click();
  assert.ok(await amount.evaluate(el=>el.validity.rangeOverflow));
  const scale=dialog.getByLabel('倍率');
  assert.ok(await scale.evaluate(el=>![...el.options].some(o=>o.value==='0'&&!o.disabled)),
    'enum choices must also satisfy declared bounds');
  await amount.fill('1.25');
  await scale.selectOption('2');
  const pending=page.waitForEvent('download');
  await dialog.getByRole('button',{name:'运行'}).click();
  assert.deepEqual(JSON.parse(await fs.readFile(await (await pending).path(),'utf8')),{amount:1.25,enabled:false,scale:2});
  await launch();
  await dialog.getByRole('button',{name:'取消'}).click();
  await dialog.waitFor({state:'detached'});
  await launch();
  await page.evaluate(async id=>{
    const {manage}=await import('/plugin-client.mjs');
    const {plugins}=await (await fetch('/api/plugins')).json();
    await manage('disable',plugins.find(p=>p.id===id));
  },manifest.id);
  await dialog.waitFor({state:'detached'});
  assert.equal(await tab(manifest.id).count(),0,'disabling a plugin must revoke the open form');
  const nested={...manifest,id:'demo.complex',commands:[{id:'batch',description:'批量处理',inputSchema:{
    type:'object',additionalProperties:false,required:['points'],properties:{points:{type:'array',items:{type:'number'}}}}},
    ...manifest.commands]};
  await manage();
  await install(zipSync({'plugin.json':strToU8(JSON.stringify(nested)),'main.mjs':strToU8('function run(){}')}));
  await action(nested.id,'enable');await close();await tab(nested.id).click();
  await dialog.waitFor();
  assert.match(await dialog.innerText(),/CLI/);
  assert.ok(await dialog.getByRole('button',{name:'运行'}).isDisabled());
  await dialog.getByLabel('操作').selectOption('measure');
  assert.doesNotMatch(await dialog.innerText(),/CLI/);
  assert.ok(await dialog.getByRole('button',{name:'运行'}).isEnabled());
  await dialog.getByRole('button',{name:'取消'}).click();
  await dialog.waitFor({state:'detached'});
}

await using folder=await createTestRun('plugin-ui-');
const env={...process.env,ARACHNE_DATA_DIR:folder.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_SERVICE_STDIN:'1'};
const probe=net.createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const {port}=probe.address();
await new Promise(ok=>probe.close(ok));
const origin='http://127.0.0.1:'+port;
const seed=spawn(process.execPath,['scripts/seed-native-demo.mjs'],{cwd:root,env,windowsHide:true,stdio:'inherit'});
assert.equal((await once(seed,'exit'))[0],0);
const registration=new URL('../../../examples/camo-translator/plugin/register.mjs',import.meta.url);
const server=spawn(process.execPath,['--import',registration.href,'server.mjs','--port',String(port)],{cwd:root,env,windowsHide:true,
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
  await page.locator('[data-area-mode="modeling"]').click();
  const areas=page.locator('.editor-area[data-editor=viewport]:visible');
  const viewport=areas.first();
  await viewport.locator('.editor-viewport[data-state=ready]').waitFor();
  const tabs=viewport.locator('.model-sidebar-tabs');
  const tab=id=>tabs.locator('[data-plugin-tab="'+id+'"]');
  if(!await tabs.isVisible())await viewport.locator('.model-sidebar-handle').click();
  await tabs.waitFor();
  // A project shortcut tab never launches the native importer or its command dialog.
  const catalog=origin+'/api/plugins';
  const withVehicle=async route=>{
    const response=await route.fetch(),json=await response.json();
    json.plugins.push({id:'aep.wt-assets',name:'战雷载具资源库',kind:'aep',native_id:'wt-assets',
      point:'aep.command',enabled:true,hash:'sidebar-test'});
    await route.fulfill({response,json});
  };
  const refreshCatalog=()=>page.evaluate(async()=>{await (await import('/plugin-client.mjs')).refresh();});
  await page.route(catalog,withVehicle);
  await refreshCatalog();
  const vehicle=tab('aep.wt-assets'),tools=viewport.locator('.vehicle-tools').first();
  const slotRequest=page.waitForResponse(r=>r.url().endsWith('/paint/render-objects'));
  await vehicle.click();
  await tools.waitFor();
  assert.equal(await vehicle.getAttribute('aria-selected'),'true');
  assert.equal(await viewport.locator('[role=tabpanel]:visible').count(),1);
  assert.equal(await page.locator('dialog[open],.vehicle-browser').count(),0);
  assert.equal(await viewport.locator('[data-skin]').isDisabled(),true);
  const slots=Object.keys((await (await slotRequest).json()).textureSlots);
  assert.ok(slots.includes('Housing'));
  assert.deepEqual(await tools.locator('select option').allTextContents(),slots);
  assert.equal(await tools.locator('select').inputValue(),'Housing');
  assert.equal(await tools.locator('select').isDisabled(),slots.length===1);
  assert.deepEqual(await tools.locator('.vehicle-source span').allTextContents(),['未关联','未关联']);
  await tools.locator('[data-pick]').click();
  assert.match(await viewport.locator('.vehicle-tools output').innerText(),/请先在视口中选择物体/);
  await vehicle.click();
  await tools.waitFor({state:'detached'});
  await vehicle.click();
  await tools.waitFor();
  await tabs.locator('[data-tab=view]').click();
  await tools.waitFor({state:'detached'});
  await vehicle.click();
  await tools.waitFor();
  await page.unroute(catalog,withVehicle);
  await refreshCatalog();
  await tools.waitFor({state:'detached'});
  assert.equal(await tabs.locator('[data-tab=view]').getAttribute('aria-selected'),'true');
  await tabs.locator('[data-tab=item]').click();
  const windowMenu=page.locator('#window-menu>summary');
  const panel=page.locator('.texture-pages:visible').first();
  const screenshot=async name=>{
    if(process.env.ARACHNE_KEEP_TEST_DATA!=='1')return;
    await page.mouse.move(0,0);
    await page.screenshot({path:path.join(folder.path,name+'.png'),animations:'disabled'});
    if(['manager-activation','parameters-summary','camo-options'].includes(name))
      await page.getByRole('dialog').last().screenshot({path:path.join(folder.path,name+'-dialog.png'),animations:'disabled'});
  };
  const manage=async()=>{
    if(!await page.locator('#open-plugins').isVisible())await windowMenu.click();
    await page.locator('#open-plugins').click();
    await dialog.waitFor();
  };
  const dialog=page.getByRole('dialog',{name:'插件管理'});
  const row=id=>dialog.locator('[data-plugin-id="'+id+'"]');
  const button=name=>panel.getByRole('button',{name,exact:true});
  const action=async(id,name)=>{
    const response=page.waitForResponse(r=>r.url()===origin+'/api/plugins/'+id+'/'+name);
    await row(id).locator('[data-action="'+name+'"]').click();
    assert.equal((await response).status(),200);
    await page.locator('#plugin-manager[aria-busy]').waitFor({state:'detached'});
  };
  const install=async(bytes,expected=201)=>{
    const response=page.waitForResponse(r=>r.url()===origin+'/api/plugins/install');
    await dialog.locator('input[type=file]').setInputFiles({name:'test.zip',mimeType:'application/zip',buffer:Buffer.from(bytes)});
    assert.equal((await response).status(),expected);
    await page.locator('#plugin-manager[aria-busy]').waitFor({state:'detached'});
  };
  const close=()=>dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await manage();
  await row('camo').waitFor();
  const colors=await dialog.evaluate(d=>[d,d.querySelector('[data-install]'),d.querySelector('[data-action=disable]')]
    .map(el=>getComputedStyle(el).backgroundColor));
  assert.deepEqual(colors,['rgb(40, 40, 40)','rgb(53, 80, 120)','rgb(53, 122, 67)'],
    'use the outliner background, active object and PBR node colors');
  const checkManager=async()=>{
    const {texts,sizes,weights}=await dialog.evaluate(d=>{
      const labels=[...d.querySelectorAll('*')].filter(e=>e.checkVisibility()&&e.childElementCount===0&&e.innerText.trim());
      return {texts:labels.map(el=>el.innerText.trim()),sizes:labels.map(el=>parseFloat(getComputedStyle(el).fontSize)),
        weights:labels.map(el=>getComputedStyle(el).fontWeight)};
    });
    assert.equal(new Set(weights).size,1);
    assert.equal(new Set(sizes.slice(1)).size,1);
    assert.ok(sizes[0]>sizes[1]&&sizes[1]>=14);
    assert.doesNotMatch(texts.join(''),/[·•]/);
    assert.equal(await dialog.locator('details,[data-action=uninstall]').count(),0);
    return texts;
  };
  assert.deepEqual(await checkManager(),['插件管理','安装 ZIP','Camo Translator','已启用','关闭']);
  await screenshot('manager-single');
  // Blender extensions are not community ZIPs. Show the failure in the modal,
  // not on the inert workbench behind it. Never import the archive's Python.
  const blenderZip=zipSync({'demo/blender_manifest.toml':strToU8('type = "add-on"'),
    'demo/__init__.py':strToU8('raise RuntimeError("must not be loaded")')});
  await install(blenderZip,400);
  assert.match(await dialog.getByRole('alert').innerText(),/Blender/);
  assert.equal(await dialog.locator('article').count(),1);
  await checkManager();
  await close();
  await manage();
  assert.equal(await dialog.getByRole('alert').count(),0);
  await close();
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(),['项目','工具','视图','Camo Translator']);
  const style=el=>el.evaluate(e=>{
    const {writingMode,textOrientation,fontSize,fontWeight,borderRadius,backgroundColor}=getComputedStyle(e);
    return {writingMode,textOrientation,fontSize,fontWeight,borderRadius,backgroundColor};
  });
  const viewTab=tabs.getByRole('tab',{name:'视图'});
  assert.deepEqual(await style(tab('camo')),await style(viewTab));
  assert.equal(await tab('camo').getAttribute('data-flow'),'viewport.plugin.camo');
  const camo=page.getByRole('dialog',{name:'Camo Translator'});
  await viewTab.press('ArrowDown');
  assert.ok(await tab('camo').evaluate(button=>button.matches(':focus')),'arrows must reach plugins without running them');
  assert.equal(await camo.count(),0);
  await tab('camo').press('ArrowUp');
  assert.ok(await viewTab.evaluate(button=>button.matches(':focus')));
  await screenshot('sidebar-single');
  await tab('camo').click();
  await camo.waitFor();
  assert.equal(await camo.count(),1);
  await screenshot('sidebar-camo');
  const report={vehicle:'示例模型',scale:100,slots:[{name:'Housing',game_texture:'housing',tiles:[1001]}]};
  await camo.locator('input[type=file]').setInputFiles({name:'prepare-report.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify(report))});
  await camo.locator('[data-build]:enabled').waitFor();
  assert.equal(await camo.locator('[data-rows] select').inputValue(),'Housing');
  assert.doesNotMatch(await camo.innerText(),/[·•]/);
  await screenshot('camo-options');
  const camoDownload=page.waitForEvent('download',{timeout:60000});
  await camo.locator('[data-build]').click();
  const pack=unzipSync(await fs.readFile(await (await camoDownload).path()));
  assert.equal(JSON.parse(new TextDecoder().decode(pack['manifest.json'])).project,nativeDemoProjectId);
  assert.equal(Buffer.from(pack['s0/color.1001.png']).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  await page.keyboard.press('Escape');
  await camo.waitFor({state:'hidden'});
  if(!await panel.count()){
    await windowMenu.click();await page.locator('#open-texture-sets').click();
  }
  await panel.locator('[data-flow="texture.expand"]').click();
  await button('Camo Translator').waitFor();
  assert.equal(await button('Camo Translator').count(),1);
  await button('Camo Translator').click();
  await camo.waitFor();
  await page.keyboard.press('Escape');
  await camo.waitFor({state:'hidden'});
  await manage();
  const example=path.resolve(root,'../../examples/plugins/basecolor');
  const files=Object.fromEntries(await Promise.all(['plugin.json','main.mjs'].map(async f=>[f,await fs.readFile(path.join(example,f))])));
  await page.route(origin+'/api/plugins',route=>route.fulfill({status:503,json:{error:'目录暂不可用'}}),{times:1});
  await install(zipSync(files));
  assert.deepEqual(await checkManager(),['插件管理','安装 ZIP','Camo Translator','已启用','导出首瓦片底色','启用','关闭'],
    'a committed install must remain visible even when the following refresh fails');
  await close();await manage();
  await row('example.basecolor').waitFor();
  assert.equal(await button('导出首瓦片底色').count(),0);
  assert.equal(await tab('example.basecolor').count(),0);
  await action('example.basecolor','enable');
  const sample=path.resolve(root,'../../examples/plugins/project-list');
  const cmdFiles=Object.fromEntries(await Promise.all(['plugin.json','main.mjs'].map(async f=>[f,await fs.readFile(path.join(sample,f))])));
  await install(zipSync(cmdFiles));
  assert.equal(await tab('example.project-list').count(),0);
  assert.equal(await page.locator('[data-plugin-command="example.project-list"]').count(),0);
  await screenshot('manager-activation');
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
  await checkManager();
  await screenshot('installed');
  await close();
  await screenshot('sidebar-plugins');
  await checkParameters(page,{manage,install,action,close,tab,windowMenu,screenshot});
  await manage();
  await action('camo','disable');
  await close();
  assert.equal(await tab('camo').count(),0);
  await tab('example.basecolor').waitFor();
  await tab('example.project-list').waitFor();
  await screenshot('sidebar');
  const downloads=[];
  page.on('download',file=>downloads.push(file.suggestedFilename()));
  const tabDownload=page.waitForEvent('download');
  await tab('example.project-list').click();
  assert.equal((await tabDownload).suggestedFilename(),'projects.json');
  const tabPng=page.waitForEvent('download',{timeout:60000});
  await tab('example.basecolor').click();
  assert.equal((await tabPng).suggestedFilename(),'BaseColor.1001.png');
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
  assert.match(await panel.locator('output').innerText(),/^Housing\s+1001 底色已导出$/);
  assert.deepEqual(downloads,['projects.json','BaseColor.1001.png','projects.json','BaseColor.1001.png'],
    'each native entry and viewport shortcut must execute exactly once');
  await viewport.locator('.area-menu>summary').click();
  await viewport.getByRole('button',{name:'左右分割'}).click();
  await areas.nth(1).locator('.editor-viewport[data-state=ready]').waitFor();
  const copies=areas.locator('.model-sidebar-tabs [data-plugin-tab="example.project-list"]');
  await copies.nth(1).waitFor();
  assert.equal(await copies.count(),2);
  assert.equal(new Set(await copies.evaluateAll(rows=>rows.map(x=>x.id))).size,2);
  await screenshot('sidebar-two');
  const second=areas.nth(1);
  const mode=second.locator('.custom-select:has([data-flow="viewport.mode"]) > button');
  await mode.click();
  await page.locator('.viewport-mode-menu [role=option]').filter({hasText:'查看'}).click();
  const scene=second.locator('.vp-npanel .model-sidebar-tabs');
  const sceneCommand=scene.locator('[data-plugin-tab="example.project-list"]');
  await sceneCommand.waitFor();
  assert.deepEqual(await style(sceneCommand),await style(tab('example.project-list')));
  assert.deepEqual(await style(sceneCommand),await style(scene.locator('[data-tab=view]')));
  const tool=scene.locator('[data-tab=tool]'),view=scene.locator('[data-tab=view]');
  await tool.press('ArrowDown');
  assert.equal(await view.getAttribute('aria-selected'),'true');
  const visiblePages=second.getByRole('tabpanel');
  await view.click();
  assert.equal(await visiblePages.count(),0);
  await view.click();
  assert.equal(await visiblePages.count(),1);
  await view.press('ArrowUp');
  assert.equal(await tool.getAttribute('aria-selected'),'true');
  const splitDownload=page.waitForEvent('download');
  await sceneCommand.click();
  assert.equal((await splitDownload).suggestedFilename(),'projects.json');
  await screenshot('sidebar-scene');
  await second.locator('.editor-viewport canvas').first().press('n');
  const sceneHandle=second.locator('.model-sidebar-handle');
  await sceneHandle.waitFor();
  assert.equal(await sceneHandle.textContent(),'‹');
  assert.deepEqual(await sceneHandle.evaluate(b=>[b.offsetWidth,b.offsetHeight]),[12,22]);
  const grip=await sceneHandle.boundingBox();
  await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);
  await page.mouse.down();
  await page.mouse.move(grip.x-220,grip.y+grip.height/2,{steps:8});
  await page.mouse.up();
  await scene.waitFor();
  assert.equal(await scene.evaluate(el=>el.parentElement.offsetWidth),262,'the sidebar follows the full drag, not just the opening threshold');
  await second.locator('.editor-viewport canvas').first().press('n');
  await sceneHandle.waitFor();
  await sceneHandle.evaluate(button=>button.click());
  assert.ok(await scene.isVisible(),'a follow event can expand the scene sidebar through the native handle');
  assert.equal(await sceneHandle.getAttribute('aria-expanded'),'true');
  await manage();
  await action('camo','enable');
  for(const bar of [tabs,scene]){
    assert.deepEqual(await bar.locator('[data-plugin-tab]').allTextContents(),
      ['Camo Translator','导出首瓦片底色','导出工作台工程清单'],'reactivating a plugin must restore catalog order');
  }
  await action('example.basecolor','disable');
  await action('example.project-list','disable');
  assert.equal(await copies.count(),0);
  assert.equal(await sceneCommand.count(),0);
  assert.equal(await page.locator('[data-plugin-command="example.project-list"]').count(),0);
  assert.equal(await areas.locator('[data-plugin-tab=camo]').count(),2);
  const limited={id:'demo.denied',api:1,point:'texture.export',name:'权限检查',version:'1.0.0',permissions:[]};
  await install(zipSync({'plugin.json':strToU8(JSON.stringify(limited)),
    'main.mjs':strToU8("async function run(api){await api.png(1001);return {message:'Unexpected success'}}")}));
  await action('demo.denied','enable');
  const probeManifest={...limited,id:'demo.isolation',name:'隔离检查'};
  await install(zipSync({'plugin.json':strToU8(JSON.stringify(probeManifest)),
    'main.mjs':strToU8("async function run(){let blocked=false;try{await fetch('/api/health')}catch{blocked=true}return {message:blocked&&typeof document==='undefined'&&typeof process==='undefined'?'隔离通过 · 已完成':'隔离失败'}}")}));
  await action('demo.isolation','enable');
  await checkManager();
  await screenshot('manager');
  await close();
  await button('Camo Translator').waitFor();
  assert.equal(await button('导出首瓦片底色').count(),0);
  await tab('demo.denied').click();
  await panel.locator('output').filter({hasText:'权限'}).waitFor();
  assert.match(await page.locator('#status').innerText(),/权限/,'the viewport must report a failed export even if the texture panel is offscreen');
  await tab('demo.isolation').click();
  await panel.locator('output').filter({hasText:'隔离通过'}).waitFor();
  assert.equal(await page.locator('#status').innerText(),'隔离通过 已完成');
  await button('权限检查').click();
  await panel.locator('output').filter({hasText:'权限'}).waitFor();
  await button('隔离检查').click();
  await panel.locator('output').filter({hasText:'隔离通过'}).waitFor();
  assert.equal(await panel.locator('output').innerText(),'隔离通过 已完成');
  await manage();
  const v2={...limited,id:'demo.notes',point:'workspace.command',api:2,name:'工程笔记',permissions:['download'],
    commands:[{id:'save',description:'Save',inputSchema:{type:'object',additionalProperties:false,
      properties:{format:{type:'string',default:'text'}}}}]};
  await install(zipSync({'plugin.json':strToU8(JSON.stringify(v2)),
    'main.mjs':strToU8("function run(api){return {message:'笔记 • 已导出，原工程未修改',file:{name:'notes.txt',blob:new Blob([api.command+' '+api.params?.format])}}}")}));
  await action(v2.id,'enable');
  await close();
  const notes=areas.locator('[data-plugin-tab="demo.notes"]');
  assert.equal(await notes.count(),2);
  const note=page.waitForEvent('download');
  await notes.evaluateAll(buttons=>buttons.forEach(button=>button.click()));
  const savedNote=await note;
  assert.equal(await fs.readFile(await savedNote.path(),'utf8'),'demo.notes.save text');
  assert.equal(await page.locator('#status').innerText(),'笔记 已导出');
  await page.locator('[data-plugin-tab="demo.notes"]:disabled').waitFor({state:'detached'});
  assert.equal(downloads.filter(file=>file==='notes.txt').length,1,'simultaneous activations in two viewports run only once');
  await checkParameterTypes(page,{manage,install,action,close,tab});
  assert.doesNotMatch(await page.locator('[data-plugin-tab],[data-plugin-command],.model-sidebar-handle,.model-sidebar-resize').evaluateAll(elements=>
    elements.map(el=>el.title+el.textContent).join('')),/[·•]/);
  await manage();
  const pending={...limited,id:'demo.pending',point:'workspace.command',name:'等待任务'};
  await install(zipSync({'plugin.json':strToU8(JSON.stringify(pending)),
    'main.mjs':strToU8('function run(){return new Promise(()=>{})}')}));
  await action(pending.id,'enable');
  await close();
  const started=page.waitForEvent('worker',{predicate:w=>w.url().includes('/api/plugins/demo.pending/')});
  await tab(pending.id).click();
  const cancelled=once(await started,'close',{signal:AbortSignal.timeout(10000)});
  await manage();
  await action(pending.id,'disable');
  await cancelled;
  assert.equal(await areas.locator('[data-plugin-tab="demo.pending"]').count(),0);
  await close();
  assert.deepEqual(errors,[]);
  console.log('PASS minimal manager, native tabs, split views, install, activation, API 1 and 2, multi-command forms, typed parameters, cancellation, downloads, Camo and isolated Worker');
}catch(error){
  if(page)console.error((await page.locator('body').innerText()).slice(-720));
  throw error;
}finally{
  await browser?.close();
  server.stdin.end();
  await stopped;
}
