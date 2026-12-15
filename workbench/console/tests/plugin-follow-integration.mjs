// Real CLI → SSE → Follow Agent, including multiple read-only jobs at one revision.
import {strict as assert} from 'node:assert';
import {execFileSync,spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import {once} from 'node:events';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer} from 'node:net';
import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';
import {nativeDemoProjectId as project} from '../demo-source.mjs';

const root=path.resolve(import.meta.dirname,'..'),exe=path.join(root,process.platform==='win32'?'arachne.exe':'arachne');
await using tmp=await createTestRun('plugin-follow-');
const data=tmp.path,env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',
  ARACHNE_SERVICE_STDIN:'1',ARACHNE_NODE:process.execPath};
const cli=(...args)=>JSON.parse(execFileSync(exe,['--data-dir',data,...args],{cwd:root,env,windowsHide:true,timeout:120000,encoding:'utf8'}));
const probe=createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const {port}=probe.address(),base='http://127.0.0.1:'+port;
await new Promise(ok=>probe.close(ok));
execFileSync(process.execPath,['scripts/seed-native-demo.mjs'],{cwd:root,env,windowsHide:true});
const worker=spawn(process.execPath,['server.mjs','--port',String(port)],{
  cwd:root,env,stdio:['pipe','ignore','inherit'],windowsHide:true});
const closed=once(worker,'exit');
let browser;
try{
  for(let n=0;n<200;n++){
    if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))break;
    assert.ok(worker.exitCode===null&&n<199);await delay(100);
  }
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,headless:true,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1440,height:880}});
  page.setDefaultTimeout(10000);
  const faults=[];
  page.on('pageerror',e=>faults.push(e.message));
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode="modeling"]').click();
  await page.locator('.editor-viewport[data-state=ready]').first().waitFor({timeout:45000});
  const button=page.locator('#agent-follow');
  await button.click();
  assert.equal(await button.getAttribute('aria-pressed'),'true');
  const plugin={id:'demo.flow',name:'任务验证',version:'1.0.0',api:2,point:'texture.export',permissions:['texture.read','download'],
    commands:[{id:'run',description:'Export base color',inputSchema:{type:'object',properties:{},additionalProperties:false}}]};
  const file=path.join(data,'test.zip');
  await fs.writeFile(file,zipSync({'plugin.json':strToU8(JSON.stringify(plugin)),
    'main.mjs':strToU8("async function run(api){return {file:{name:'color.png',blob:await api.png(1001,'color')}}}")}));
  const {hash}=cli('plugin','install',file).plugin;
  cli('plugin','enable',plugin.id,'--if-hash',hash);
  const tab=page.locator('[data-plugin-tab="demo.flow"]').first();
  await tab.waitFor({state:'attached'});
  const doc=await (await fetch(base+'/api/projects/'+project)).json();
  const input=path.join(data,'job.json');
  await fs.writeFile(input,JSON.stringify({project,if_revision:doc.revision,slot:doc.source.material}));
  const plan=cli('plugin','plan','demo.flow.run','--input',input);
  const notice=page.locator('#cli-material-notice');
  for(const key of ['one','two']){
    cli('plugin','run','--plan',plan.plan_id,'--key',key);
    await notice.filter({hasText:'任务验证'}).waitFor();
    await page.locator('[data-plugin-tab="demo.flow"][data-cli-flash]').first().waitFor();
    await notice.filter({hasText:'完成'}).waitFor({timeout:65000});
    const result=cli('job','status','--key',key);
    assert.equal(result.status,'succeeded',JSON.stringify(result));
    assert.equal(result.artifacts.length,1);
    assert.ok(!await notice.locator('[data-undo]').isVisible());
    assert.doesNotMatch(await notice.innerText(),/[·•]/u);
    assert.equal((await fs.readFile(path.join(result.output_directory,'color.png'))).subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    if(process.env.ARACHNE_KEEP_TEST_DATA==='1')await page.screenshot({path:path.join(data,'follow.png')});
    await notice.locator('[data-dismiss]').click();
    assert.equal(await button.getAttribute('data-follow'),'paused');
    if(key==='one')await button.click();
  }
  assert.equal((await (await fetch(base+'/api/projects/'+project)).json()).revision,doc.revision);
  cli('plugin','disable',plugin.id,'--if-hash',hash);
  await tab.waitFor({state:'detached'});
  assert.deepEqual(faults,[]);
  console.log('PASS same-revision plugin progress, CLI catalog refresh, two Worker PNGs, follow and manual pause');
}finally{
  await browser?.close();worker.stdin.end();await closed;
}
