// Real CLI, independent data directories, HTTP service and a real workbench window.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('project-manager-');
const cwd=path.resolve(import.meta.dirname,'..');
const bin=process.env.ARACHNE_CLI||path.join(cwd,process.platform==='win32'?'arachne.exe':'arachne');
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
const recycle=process.argv.includes('--recycle');
const row=(dir,id)=>cli('project','list','--data-dir',dir).projects.find(p=>p.id===id);
const folder=path.join(other,'projects',isolated.project);
const original=row(other,isolated.project);
assert.ok(original.sizeBytes>=fs.statSync(path.join(folder,'project.json')).size);
const offline=(cmd,...args)=>cli('project',cmd,'--project',isolated.project,'--data-dir',other,...args);
assert.throws(()=>offline('delete','--if-revision',String(original.revision+1)),e=>/conflict/.test(e.stderr));
assert.throws(()=>offline('rename','--name','  '));
assert.equal(offline('rename','--name','离线工程').revision,original.revision+1);
assert.equal(row(other,isolated.project).name,'离线工程');
if(recycle){
  const result=offline('delete','--to-recycle','--if-revision',String(original.revision+1));
  assert.equal(result.recycled,true);assert.ok(result.sizeBytes>0);
  assert.ok(!fs.existsSync(folder)&&fs.existsSync(archive));
}
console.log('PASS offline CLI sizes, rename, revision guard and optional trash');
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
  await page.locator('#agent-follow[data-stream=connected]').waitFor();
  const remove=id=>cli('project','delete','--project',id);
  assert.throws(()=>remove(a.project),e=>/正在使用/.test(e.stderr));
  const rev=row(data,b.project).revision;
  assert.equal(cli('project','rename','--project',b.project,'--name','副本甲').revision,rev+1);
  const c=cli('project','open',archive);
  const otherTab=await browser.newPage();
  await otherTab.goto(base+'/paint.html?project='+c.project);
  await otherTab.locator('#agent-follow[data-stream=connected]').waitFor();
  const dialog=page.locator('#open-project-dialog');
  const item=id=>dialog.locator('[data-value="'+id+'"]');
  const button=id=>dialog.locator('#'+id);
  const show=async()=>{
    await page.keyboard.press('Control+o');
    await item(a.project).waitFor();
  };
  await show();
  assert.equal(await item(a.project).locator('input').isDisabled(),true);
  assert.equal(await item(c.project).locator('input').isDisabled(),true);
  assert.throws(()=>remove(c.project),e=>/正在使用/.test(e.stderr));
  assert.match(await item(b.project).textContent(),/副本甲/);
  await item(b.project).getByTitle('重命名').click();
  await button('project-rename').fill('设计稿乙');
  await button('project-apply').click();
  await item(b.project).getByText('设计稿乙',{exact:true}).waitFor();
  assert.equal(row(data,b.project).name,'设计稿乙');
  // A concurrent edit between confirmation and submission must invalidate the operation.
  await item(b.project).getByTitle('重命名').click();
  await button('project-rename').fill('过期的名称');
  const changed=cli('project','rename','--project',b.project,'--name','新版本');
  assert.equal(changed.revision,rev+3);
  await button('project-apply').click();
  await item(b.project).getByText('新版本',{exact:true}).waitFor();
  assert.match(await button('open-project-error').textContent(),/工程已变化/);
  assert.equal(row(data,b.project).name,'新版本');
  await otherTab.close();
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  await show();
  await item(b.project).locator('input').check();
  await item(c.project).locator('input').check();
  await button('project-batch-delete').click();
  for(const id of [b.project,c.project])assert.ok((await button('project-targets').textContent()).includes(id));
  if(process.env.ARACHNE_WORKSPACE_SCREENSHOTS)await dialog.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS,'project-confirm.png')});
  await page.keyboard.press('Escape');
  await item(b.project).waitFor();
  assert.ok(row(data,b.project));
  if(process.env.ARACHNE_WORKSPACE_SCREENSHOTS)await dialog.screenshot({path:path.join(process.env.ARACHNE_WORKSPACE_SCREENSHOTS,'project-picker.png')});
  if(recycle){
    await button('project-batch-delete').click();await button('project-apply').click();
    await item(a.project).waitFor();
    assert.equal(await button('open-project-error').textContent(),'');
    assert.deepEqual(cli('project','list').projects.map(p=>p.id),[a.project]);
    assert.ok(fs.existsSync(archive));
  }
  await button('picker-new-project').click();
  await page.locator('#new-paint-dialog[open]').waitFor();
  assert.deepEqual(faults,[]);
  console.log('PASS two-window guard, live CLI, rename, batch confirmation, cancellation, new project and optional system trash');
}finally{
  await browser?.close();worker.stdin.end();await closed;
}
