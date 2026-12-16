// Real CLI, independent data directories, HTTP service and a real workbench window.
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('cli-follow-');
const cwd=path.resolve(import.meta.dirname,'..');
const bin=path.join(cwd,process.platform==='win32'?'arachne.exe':'arachne');
const data=path.join(tmp.path,'live'),other=path.join(tmp.path,'offline');
const env={...process.env,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_NODE:process.execPath,
  ARACHNE_SERVICE_STDIN:'1',ARACHNE_DATA_DIR:data};
function cli(...args){
  return JSON.parse(execFileSync(bin,[...args,'--json'],{cwd,env,windowsHide:true,stdio:'pipe',encoding:'utf8',timeout:90000}));
}
const file=path.join(tmp.path,'家具.json'),archive=path.join(tmp.path,'书房.arcd');
assert.equal(cli('project','create','--file',file,'--name','书房').follow.mode,'file');
cli('part','add','--file',file,'--name','Desk','--shape','cube');
assert.equal(cli('project','save','--file',file,'--output',archive).follow.mode,'archive');
const isolated=cli('project','open',archive,'--data-dir',other);
const move=id=>['part','transform','--project',id,'--name','Desk','--translate','0.01,0,0'];
assert.equal(cli(...move(isolated.project),'--data-dir',other).follow.mode,'offline');
assert.throws(()=>cli('studio','inspect','--project',isolated.project,'--data-dir',other),
  e=>/project list/.test(e.stderr)&&/--data-dir/.test(e.stderr));
const probe=createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const {port}=probe.address(),base='http://127.0.0.1:'+port;
await new Promise(resolve=>probe.close(resolve));
const worker=spawn(process.execPath,['server.mjs','--port',String(port)],{
  cwd,env,stdio:['pipe','ignore','inherit'],windowsHide:true});
const closed=once(worker,'exit');
let browser;
try{
  for(let i=0;i<200;i++){
    if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))break;
    assert.ok(worker.exitCode===null&&i<199);await delay(100);
  }
  const a=cli('project','open',archive),b=cli('project','open',archive);
  assert.equal(a.follow.published,false);
  assert.notEqual(a.project,b.project);
  const inspect=id=>cli('studio','inspect','--project',id,'--brief');
  assert.equal(inspect(a.project).follow.subscribers,0);
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1440,height:880}});
  const faults=[];
  page.on('pageerror',e=>{faults.push(e.message);console.error(e.message);});
  page.setDefaultTimeout(20000);
  await page.goto(base+'/paint.html?project='+a.project);
  const button=page.locator('#agent-follow'),menu=page.locator('#follow-menu');
  await page.locator('#agent-follow[data-stream=connected]').waitFor();
  await button.click();
  await button.filter({hasText:'等待提交'}).waitFor();
  await menu.locator('summary').click();
  assert.equal(await menu.locator('[data-id]').textContent(),a.project);
  const status=inspect(a.project).follow;
  const catalog=cli('project','list');
  assert.equal(catalog.workbench.service,base);
  assert.equal(catalog.projects.find(row=>row.id===a.project).subscribers,1);
  assert.equal(catalog.projects.find(row=>row.id===b.project).subscribers,0);
  assert.equal(cli('project','list','--data-dir',other).workbench,null);
  assert.equal(status.service,base);
  assert.equal(status.subscribers,1);
  assert.equal(status.cliVersion,status.serviceVersion);
  assert.ok(status.dataDir);
  assert.equal(cli('part','add','--file',file,'--name','Shelf','--shape','cube').follow.published,false);
  assert.equal(cli(...move(b.project)).follow.subscribers,0);
  assert.match(await menu.locator('[data-last]').textContent(),/尚未收到/);
  const edit=cli(...move(a.project));
  assert.equal(edit.follow.published,true);
  assert.equal(edit.follow.subscribers,1);
  const revision='r'+edit.revision;
  await menu.locator('[data-last]').filter({hasText:revision}).waitFor();
  await menu.locator('[data-project]').filter({hasText:revision}).waitFor();
  assert.equal(await button.getAttribute('aria-pressed'),'true');
  if(process.env.ARACHNE_KEEP_TEST_DATA==='1')await page.screenshot({path:path.join(tmp.path,'follow.png')});
  await page.setViewportSize({width:780,height:760});
  const bounds=await menu.locator('.follow-panel').boundingBox();
  assert.ok(bounds.x>=0&&bounds.x+bounds.width<=780);
  // Interrupt just the first stream for B. The browser then reconnects to the real server.
  await page.route('**/projects/'+b.project+'/paint/material-events?*',route=>
    route.fulfill({contentType:'text/event-stream',body:'retry: 1500\n\n'}),{times:1});
  await menu.locator('[data-open="open-projects"]').click();
  await page.fill('#project-search',b.project);
  await page.locator('#project-results .picker-row-detail').filter({hasText:b.project.slice(0,8)}).waitFor();
  await page.locator('#project-results .picker-row-name').first().click();
  await page.locator('#follow-menu [data-id]').filter({hasText:b.project}).waitFor({state:'attached'});
  assert.equal(await button.getAttribute('aria-pressed'),'false');
  assert.match(await menu.locator('[data-last]').textContent(),/尚未收到/);
  await page.locator('#agent-follow[data-stream=retry]').waitFor();
  await page.locator('#agent-follow[data-stream=connected]').waitFor();
  await button.click();
  await page.keyboard.press('Escape');
  assert.equal(await button.getAttribute('data-follow'),'paused');
  const changed=cli(...move(b.project));
  assert.equal(changed.follow.subscribers,1);
  await menu.locator('[data-last]').filter({hasText:'r'+changed.revision}).waitFor({state:'attached'});
  assert.equal(await button.getAttribute('data-follow'),'paused');
  assert.equal(inspect(a.project).revision,edit.revision);
  // HTTP 204 stops automatic EventSource retries. Manual recovery must create a new subscription.
  await page.route('**/paint/material-events?*',route=>route.fulfill({status:204}),{times:1});
  await page.reload();
  await page.locator('#agent-follow[data-stream=closed]').waitFor();
  await menu.locator('summary').click();
  await menu.locator('[data-reconnect]').click();
  await page.locator('#agent-follow[data-stream=connected]').waitFor();
  assert.ok(await menu.locator('[data-reconnect]').isHidden());
  assert.deepEqual(faults,[]);
  console.log('PASS offline file, isolated store, live commit, project switch, reconnect and manual pause');
}finally{
  await browser?.close();worker.stdin.end();await closed;
}
