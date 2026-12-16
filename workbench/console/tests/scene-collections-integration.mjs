// Exercise the unmodified browser workbench against its native sample in a fresh profile.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import path from 'node:path';
import net from 'node:net';
import {setTimeout as pause} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';
import {nativeDemoProjectId} from '../demo-source.mjs';

const root=path.resolve(import.meta.dirname,'..');

await using folder=await createTestRun('collection-menu-');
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
  page.setDefaultTimeout(12000);
  await page.goto(origin+'/paint.html?project='+nativeDemoProjectId);
  await page.locator('#open-texture-sets').waitFor({state:'attached'});
  await page.locator('[data-area-mode="modeling"]').click();
  const areas=page.locator('.editor-area[data-editor=viewport]:visible');
  const viewport=areas.first();
  await viewport.locator('.editor-viewport[data-state=ready]').waitFor();
  const canvas=viewport.locator('.editor-viewport canvas').first();
  const rows=page.locator('[data-scene-object-id] .editor-layer-name:visible');
  const menu=page.getByRole('menu',{name:'移至集合',exact:true});
  const choice=name=>menu.getByRole('menuitem',{name,exact:true});
  const read=async()=>(await (await fetch(origin+'/api/projects/'+nativeDemoProjectId,{headers:{Origin:origin}})).json()).paint.sceneCollections;
  const members=async()=>Object.values((await read())?.members??{});
  const change=async fn=>{
    const saved=page.waitForResponse(r=>r.url().endsWith('/paint/commands')&&r.request().method()==='POST');
    await fn();
    assert.ok((await saved).ok());
    await page.locator('.scene-context-menu:popover-open').waitFor({state:'hidden'});
  };
  await rows.nth(0).click();
  await rows.nth(1).click({modifiers:['Shift']});
  await canvas.press('m');
  await menu.waitFor();
  assert.match(await menu.innerText(),/2 个物体/);
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  const before=await read();
  await canvas.press('m');
  await choice('新建集合').click();
  const name=page.getByRole('textbox',{name:'集合名称'});
  await name.fill('测试集合');
  await name.press('Escape');
  assert.deepEqual(await read(),before);
  await canvas.press('m');
  await choice('新建集合').click();
  await name.fill('测试集合');
  await change(()=>name.press('Enter'));
  const id=(await read()).collections.find(c=>c.name==='测试集合').id;
  assert.equal((await members()).filter(v=>v===id).length,2);
  const collection=page.locator('[data-scene-collection-id]').filter({hasText:'测试集合'});
  await collection.waitFor();
  await canvas.press('Control+z');
  await collection.waitFor({state:'detached'});
  assert.deepEqual(await read(),before);
  await canvas.press('Control+Shift+z');
  await collection.waitFor();
  assert.equal((await members()).filter(v=>v===id).length,2);
  await canvas.press('m');
  await change(()=>choice('场景集合（根级）').click());
  assert.ok(!(await members()).includes(id));
  await rows.nth(0).click();
  await page.keyboard.press('m');
  await change(()=>choice('测试集合').click());
  assert.equal((await members()).filter(v=>v===id).length,1);
  await page.reload();
  await viewport.locator('.editor-viewport[data-state=ready]').waitFor();
  await collection.waitFor();
  await page.locator('[data-area-mode=material]').click();
  const material=page.locator('.editor-viewport[data-state=ready]:visible').first();
  const paintCanvas=material.locator('canvas').first();
  await paintCanvas.press('c');
  const channel=material.and(page.locator('[data-inspected-channel=color]'));
  await channel.waitFor();
  await paintCanvas.press('m');
  await channel.waitFor({state:'hidden'});
  assert.equal(await menu.count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS M in viewport and outliner, multi-selection, cancel, create, undo/redo, root, existing collection, reload and material shortcut');
}finally{
  await browser?.close();
  server.stdin.end();
  await stopped;
}
