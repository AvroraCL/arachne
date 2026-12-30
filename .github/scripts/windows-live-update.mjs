// Drive the installed application, either against GitHub or an isolated candidate mirror.
import {candidateMirror} from './candidate-mirror.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const require=createRequire(new URL('../../workbench/console/package.json',import.meta.url));
const {_electron:electron}=require('playwright-core');
const {RUNNER_TEMP,ARACHNE_INSTALL:installed,EXPECTED_VERSION:route,GITHUB_STEP_SUMMARY}=process.env;
assert(process.platform==='win32' && process.env.GITHUB_ACTIONS==='true');
// A plain version uses the workflow's installed release. For a newer baseline
// specify an explicit route, e.g. 0.4.0->0.5.0. Never change the live channel.
const installers=new Map([
  ['0.3.4','c0357e6f6fdd00dfa790cd0599395f7055fb3d45dd19344f912a3800317564ef'],
  ['0.4.0','43c188341d6c048baf0cd8f26ca83841c8836456a31687098f2b4a3646ea4142']
]);
const match=/^(?:(\d+\.\d+\.\d+)->)?(\d+\.\d+\.\d+)$/.exec(route);
assert.ok(match,'Expected a target version or BASE->TARGET');
const [,release,target]=match;
if(release)assert.ok(installers.has(release),'Unrecognized installer baseline');
const base=release||process.env.BASE_VERSION||'0.2.0';
let app=installed;
if(release){
  const setup=path.join(RUNNER_TEMP,'baseline-'+release+'.exe');
  app=path.join(RUNNER_TEMP,'Arachne-'+release);
  const url='https://github.com/AvroraCL/arachne/releases/download/v'+release+'/Arachne-'+release+'-windows-x64-setup.exe';
  execFileSync('curl.exe',['--fail','--location','--retry','3','--silent','--show-error','-o',setup,url]);
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(setup))hash.update(chunk);
  assert.equal(hash.digest('hex'),installers.get(release));
  // NSIS requires the unquoted /D option at the end of the command line.
  execFileSync(setup,['/S','/D='+app],{windowsVerbatimArguments:true,timeout:180000});
  console.log('Verified and installed separate official baseline',base,app);
}
const info=JSON.parse(await fs.readFile(path.join(app,'resources','build-info.json'),'utf8'));
assert.equal(info.version,base);
const exe=path.join(app,'Arachne.exe'),cli=path.join(app,'bin','arachne.exe');
const evidence=path.join(RUNNER_TEMP,'live-update-evidence');
const profile=await fs.mkdtemp(path.join(RUNNER_TEMP,'更新验收-'));
await fs.mkdir(evidence);
const env={...process.env,ARACHNE_USER_DATA_DIR:profile};
delete env.ELECTRON_RUN_AS_NODE;

const mirror=process.env.CANDIDATE_TRANSFER
  ?await candidateMirror(await fs.mkdtemp(path.join(RUNNER_TEMP,'atlas-https-')),app,path.join(RUNNER_TEMP,'candidate.arcupdate'),target):null;
if(mirror)env.NODE_EXTRA_CA_CERTS=mirror.cert;
let project;
async function checkProject(page,label){
  const origin=new URL(page.url()).origin;
  if(!project){
    const source=new URL('../../examples/m01/M-01.arcd',import.meta.url);
    const response=await page.request.post(origin+'/api/projects/paint-import',{
      headers:{Origin:origin,'Content-Type':'application/zip'},data:await fs.readFile(source),timeout:120000});
    assert.equal(response.status(),201);
    project=await response.json();
    assert.equal(project.paint.layers.length,22);
    assert.equal(project.paint.renderBookmarks.length,6);
    assert.ok(project.source.uvSha256);
    return;
  }
  const response=await page.request.get(origin+'/api/projects/'+project.id);
  assert.equal(response.status(),200);
  const opened=await response.json();
  assert.equal(opened.source.uvSha256,project.source.uvSha256);
  for(const key of ['layers','textureSets','materials','renderBookmarks'])
    assert.deepEqual(opened.paint[key],project.paint[key],key);
  await page.goto(origin+'/paint.html?project='+project.id);
  await page.locator('.editor-viewport[data-state=ready]').first().waitFor({timeout:120000});
  await page.locator('#welcome-dialog[open]').waitFor({state:'hidden'});
  await page.screenshot({path:path.join(evidence,label+'-M01.png')});
  console.log('PASS M-01 viewport, UV, layers, materials and cameras');
}
const report=[];
async function status(page){
  return page.evaluate(async()=>{
    const response=await fetch('/api/updates',{cache:'no-store'});
    if(!response.ok)throw Error('Update API HTTP '+response.status);
    return response.json();
  });
}
async function action(page,name){
  const response=page.waitForResponse(r=>r.url().endsWith('/api/updates') && r.request().method()==='POST');
  await page.locator('[data-update="'+name+'"]').click();
  const ack=await response;
  assert.equal(ack.status(),200,await ack.text());
  const deadline=Date.now()+6*60*1000;
  while(Date.now()<deadline){
    const s=await status(page);
    if(!s.busy){
      console.log(name,s.phase,s.message||'',s.offer||s.pending);
      assert.ok(!s.message && !s.problem,s.message||s.problem);
      return s;
    }
    await delay(500);
  }
  throw Error(name+' timed out');
}
async function launch(label,version,verify,{rolledBack=false}={}){
  const desktop=await electron.launch({executablePath:exe,env,timeout:60000,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  let page;
  try{
    if(mirror)console.log('Desktop received CA path',await desktop.evaluate(()=>!!process.env.NODE_EXTRA_CA_CERTS));
    page=await desktop.firstWindow({timeout:60000});
    page.setDefaultTimeout(45000);
    await page.waitForURL(/127\.0\.0\.1:\d+\/paint\.html/);
    await page.locator('.editor-viewport[data-state=ready]').first().waitFor();
    await page.locator('#welcome-dialog[open]').waitFor();
    assert.equal((await page.locator('#welcome-version').innerText()).trim(),version);
    const health=await page.evaluate(async()=> (await fetch('/api/health')).json());
    assert.equal(health.version,version);
    assert.equal(health.nativeRuntime.version,version);
    const output=execFileSync(cli,['--version'],{env,encoding:'utf8',timeout:30000}).trim();
    assert.ok(output.split(/\s+/).includes(version),output);
    console.log(label,'PID',desktop.process().pid,'viewport ready, health',health.version,'CLI',output);
    await page.screenshot({path:path.join(evidence,label+'-desktop.png')});
    await page.locator('#welcome-settings').click();
    await page.locator('#settings-tab-updates').click();
    await page.locator('#update-version:not(:empty)').waitFor();
    assert.equal(await page.locator('#update-version').innerText(),'Arachne '+version+(rolledBack?' · 已锁定':''));
    assert.equal(await page.locator('#update-locked').isChecked(),rolledBack);
    const s=await status(page);
    assert.equal(s.version,version);
    assert.ok(s.enabled && !s.busy && !s.pending && !s.problem,JSON.stringify(s));
    assert.equal(s.settings.channel,'stable');
    assert.ok(!s.settings.backup);
    assert.equal(s.settings.locked,rolledBack);
    assert.equal(s.settings.mirror,mirror && (version!==base||rolledBack)?mirror.url:'');
    await verify(page,s);
    await page.screenshot({path:path.join(evidence,label+'-updates.png')});
    await page.locator('#close-settings').click();
    if(mirror)await checkProject(page,label);
    report.push(label+' — '+version+' (desktop, viewport, service, CLI, Update Center)');
  }catch(error){
    await page?.screenshot({path:path.join(evidence,label+'-error.png'),timeout:5000}).catch(()=>{});
    console.error('Desktop acceptance failed:',error.message);
    await page?.locator('#close-settings').click({timeout:2000}).catch(()=>{});
    throw error;
  }finally{
    if(desktop.process().exitCode===null){
      const exited=desktop.waitForEvent('close',{timeout:30000});
      await desktop.evaluate(({app})=>{setTimeout(()=>app.quit(),0);});
      await exited;
    }
  }
}
let build,bytes,total;
await launch('01-installed',base,async(page,s)=>{
  assert.ok(!s.current);
  if(mirror){
    await page.locator('#settings-updates details:has(#update-mirror) summary').click();
    await page.locator('#update-mirror').fill(mirror.url);
    const configured=await action(page,'configure');
    console.log('Mirror configured',configured.settings.mirror);
    assert.equal(configured.settings.mirror,mirror.url);
    console.log('Candidate CA',mirror.cert);
  }
  const {offer}=await action(page,'check');
  assert.equal(offer?.version,target);
  assert.ok(offer.newer && offer.bytes>0 && offer.bytes<offer.total);
  ({bytes,total}=offer);
  const {pending}=await action(page,'download');
  assert.equal(pending?.version,target);
  assert.equal(pending.channel,'stable');
  build=pending.id;
  assert.ok(build && build!=='base');
  await page.locator('[data-update="cancel"]').waitFor();
  if(mirror){
    assert.equal(build,mirror.build);
    assert.equal(mirror.stats.bytes,bytes);
    assert.ok(mirror.stats.ranges>0);
    console.log('Verified HTTPS ranges',mirror.stats);
    mirror.close();
  }
  console.log('Staged',build,bytes,'of',total,'bytes');
});
for(const label of ['02-restarted','03-reopened']){
  await launch(label,target,async(page,s)=>{
    assert.equal(s.current?.buildId,build);
    assert.equal(s.current.version,target);
    assert.equal(s.previous?.version,base);
    assert.equal(s.previous.id,'base');
    await page.locator('[data-update="rollback"]').waitFor();
    console.log('Confirmed active build',build,'previous',s.previous.version);
    if(mirror && label==='03-reopened'){
      const staged=await action(page,'rollback');
      assert.equal(staged.pending?.id,'base');
      assert.equal(staged.pending.version,base);
    }
  });
}
if(mirror){
  await launch('04-rolled-back',base,async(page,s)=>{
    assert.ok(!s.current);
    assert.equal(s.previous?.id,build);
    assert.equal(s.previous.version,target);
    console.log('PASS rolled back and locked',base,'previous',target);
  },{rolledBack:true});
  report.push('Isolated HTTPS mirror, '+mirror.stats.ranges+' range requests. M-01 reopened after upgrade and rollback.');
}
report.push('Stable channel: '+bytes+' of '+total+' bytes. Active build: '+build);
await fs.appendFile(GITHUB_STEP_SUMMARY,'## Windows online upgrade passed\n\n- '+report.join('\n- ')+'\n');
console.log('PASS Windows Update Center',base,'->',target,mirror?'-> '+base:'');
