import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';
import {modelTemplates} from '../public/model-templates.mjs';

await using run=await createTestRun('阿拉克涅-开始界面-');
const socket=net.createServer().listen(0,'127.0.0.1');await once(socket,'listening');
const {port}=socket.address();await new Promise(done=>socket.close(done));
const origin='http://127.0.0.1:'+port;
const child=spawn(process.execPath,['server.mjs','--port',String(port)],{
  cwd:path.resolve(import.meta.dirname,'..'),windowsHide:true,stdio:'inherit',
  env:{...process.env,ARACHNE_DATA_DIR:run.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
});
let browser;
try{
  const deadline=Date.now()+30000;
  while(!await fetch(origin+'/api/health').then(r=>r.ok,()=>false)){
    if(child.exitCode!==null||Date.now()>deadline)throw Error('工作台启动失败');
    await delay(100);
  }
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1320,height:850}}),errors=[];
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>{console.error(e.message);errors.push(e.message);});
  const card=page.locator('#welcome-card'),modal=page.locator('#welcome-dialog');
  const click=id=>page.locator('#'+id).click();
  const template=name=>card.getByRole('button',{name,exact:true}).click();
  const close=async dialog=>{
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
  };

  await page.goto(origin);
  await page.locator('#welcome-none').waitFor();
  assert.equal(await page.locator('#welcome-resume').isVisible(),false);
  assert.equal(await card.locator('button svg').count(),await card.locator('button').count());
  for(const [key,label] of Object.entries(modelTemplates)){
    await template(label);
    assert.equal(await page.locator('#new-paint-template').inputValue(),key);
    await click('new-paint-close');
  }
  await click('welcome-new');
  assert.equal(await page.locator('#new-paint-template').inputValue(),'demo');
  await click('new-paint-close');
  await template('立方体');
  const title='测试工程 · <立方体>';
  await page.fill('#new-paint-name',title);
  await click('new-paint-submit');
  await page.waitForURL(url=>url.searchParams.has('project'));
  const direct=page.url();
  await page.reload();
  await page.locator('.editor-viewport[data-state=ready]').first().waitFor();
  assert.equal(await card.isVisible(),false);
  await click('open-welcome');
  const recent=card.getByRole('button',{name:title,exact:true});
  await recent.waitFor();
  await close(modal);
  await click('open-welcome');await modal.waitFor();
  await page.mouse.click(12,120);await modal.waitFor({state:'hidden'});

  await page.goto(origin);
  await modal.waitFor();
  await template('继续上次会话');
  await card.waitFor({state:'hidden'});
  assert.equal(page.url(),direct);
  await page.goto(direct+'&welcome=1');
  await modal.waitFor();
  await recent.click();
  await card.waitFor({state:'hidden'});
  for(const [button,dialog] of [['open','open-project'],['import','paint-import'],['settings','settings']]){
    await click('open-welcome');await click('welcome-'+button);
    await close(page.locator('#'+dialog+'-dialog'));
  }
  await click('open-welcome');
  const chooser=page.waitForEvent('filechooser');
  await click('welcome-model');await (await chooser).setFiles([]);
  await click('new-paint-close');
  await click('open-welcome');await template('平面');
  assert.equal(await page.locator('#new-paint-template').inputValue(),'plane');
  await click('new-paint-submit');
  await page.waitForURL(url=>url.searchParams.has('project')&&url.href!==direct);
  await click('open-welcome');await recent.click();
  await page.waitForURL(direct);
  await modal.waitFor({state:'hidden'});
  await page.goto(origin+'/paint.html?project=missing-project');
  await recent.waitFor();
  await page.setViewportSize({width:420,height:540});
  const box=await card.boundingBox();
  assert.ok(box.x>=0&&box.x+box.width<=420,JSON.stringify(box));
  await recent.click();
  await page.waitForURL(direct);
  assert.deepEqual(errors,[]);
  console.log('开始界面通过首次启动、模板、新建、指定工程、会话恢复、文件入口、窄屏和失效链接检查');
}finally{
  await browser?.close();
  if(child.exitCode===null){const exit=once(child,'exit');child.kill();await exit;}
}
