// Run with node tests/studio-preferences-integration.mjs. Work exclusively on a fresh store.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {arachneCliPath} from '../paint-tools.mjs';
import {primitiveGlb} from '../primitive-model.mjs';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';

await using run=await createTestRun('preferences-');
const data=run.path,fixture=process.env.ARACHNE_SETTINGS_FIXTURE,shots=process.env.ARACHNE_SETTINGS_SHOTS;
if(fixture)for(const dir of ['model-sources','projects'])await fs.cp(path.join(fixture,dir),path.join(data,dir),{recursive:true});
const probe=net.createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const {port}=probe.address(),base='http://127.0.0.1:'+port;
await new Promise(resolve=>probe.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:'inherit',cwd:path.resolve(import.meta.dirname,'..'),
  env:{...process.env,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_DATA_DIR:data}
});
const done=once(server,'exit');
let browser,page;
const errors=[];
async function request(url,body){
  const res=await fetch(base+url,body?{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const obj=await res.json();
  assert.ok(res.ok,JSON.stringify(obj).slice(0,220));return obj;
}
try{
  for(let i=0;i<120;i++){
    if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))break;
    assert.ok(i<119&&server.exitCode===null);await wait(100);
  }
  const model=fixture?await request('/api/projects/'+(await fs.readdir(path.join(data,'projects'))).find(x=>/^[a-f0-9-]{36}$/.test(x))):
    await request('/api/projects',{workflowType:'pbr_paint',modelTemplate:'cube',name:'Preferences test'});
  console.log('Fixture',model.name);
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(15000);
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  await page.goto(base+'/paint.html?project='+model.id);
  const dialog=page.locator('#settings-dialog'),open=()=>page.locator('#open-settings').click();
  const tab=id=>page.locator('#settings-tab-'+id).click();
  const field=id=>dialog.locator('[data-setting="'+id+'"]');
  const snap=async name=>{if(shots)await dialog.screenshot({path:path.join(shots,name+'.png')});};
  const save=async()=>{
    await page.locator('#save-settings').click();await dialog.waitFor({state:'hidden'});
  };
  await open();await dialog.waitFor();
  assert.equal(await dialog.getByRole('tab').count(),14);
  const limits=(...args)=>JSON.parse(execFileSync(arachneCliPath(),
    ['limits','--json','--data-dir',data,...args],{encoding:'utf8',stdio:'pipe'}));
  await tab('preview');
  const storage=dialog.locator('.storage-panel');
  await storage.locator('summary').click();
  await storage.getByText('工程素材',{exact:true}).waitFor();
  assert.equal(await storage.locator('dd').count(),8);
  assert.equal((await request('/api/storage')).blocked,false);
  assert.equal((await fetch(base+'/api/storage',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:'{"action":"schedule"}'})).status,403);
  await snap('storage');
  await storage.locator('summary').click();
  await dialog.locator('.capacity-panel summary').click();
  await field('limitTriangles').fill('19000000');
  await field('limitMaterialLayers').fill('1800');
  await page.locator('#save-settings').click();
  await page.locator('#capacity-accept').waitFor();
  assert.equal(limits().triangles.automatic,true);
  await page.locator('#capacity-accept').check();
  await field('limitModelMiB').fill('1536');
  assert.equal(await page.locator('#capacity-accept').isChecked(),false);
  await dialog.locator('.capacity-panel summary').evaluate(el=>el.scrollIntoView());
  await snap('capacity');
  await page.locator('#capacity-accept').check();
  await save();
  assert.equal(limits().triangles.effective,19000000);
  assert.equal(limits().materialLayers.effective,1800);
  assert.equal(await page.evaluate(async()=>(await import('/uv-selection-geometry.mjs')).modelUploadLimit()),1536*1024**2);
  assert.throws(()=>limits('--set','triangles=20000000'),/accept-risk/);
  assert.equal(limits('--set','triangles=10').triangles.effective,10);
  const cube=await primitiveGlb('cube');
  const load=()=>fetch(base+'/api/projects/model-import',{method:'POST',headers:{Origin:base,'Content-Type':'model/gltf-binary'},body:cube});
  const rejected=await load();
  assert.equal(rejected.ok,false);
  assert.match(await rejected.text(),/三角面/);
  assert.equal(limits('--set','triangles=20000000','--accept-risk').triangles.effective,20000000);
  const allowed=await load();
  assert.ok(allowed.ok,await allowed.text());
  await page.reload();await open();await tab('preview');
  assert.equal(await field('limitTriangles').inputValue(),'20000000');
  await dialog.locator('.capacity-panel summary').click();
  await dialog.locator('.capacity-head button').click();
  await save();
  assert.equal(limits().triangles.automatic,true);
  console.log('PASS shared capacity, risk confirmation, CLI overrides, native import and reset');
  await open();
  for(const t of await dialog.getByRole('tab').all())await t.click();
  const q=page.locator('#settings-search');
  for(const term of ['压感','镜像','缓存','更新方式','渲染设备','改名']){
    await q.fill(term);assert.ok((await page.locator('#settings-results').textContent()).length,term);
  }
  await q.fill('镜像');await q.press('Enter');assert.ok(await page.locator('#update-mirror').isVisible());
  await tab('shortcuts');await snap('keys');
  const shortcut=dialog.locator('[data-binding="global.settings"]');
  await shortcut.click();await page.keyboard.press('F3');
  assert.match(await page.locator('#settings-error').textContent(),/重复/);
  await shortcut.click();await page.keyboard.press('Shift+F8');
  await tab('saving');await field('copies').fill('2');
  await tab('preview');
  assert.ok(await field('gpuPercent').isVisible());
  assert.ok(await field('gpuMiB').isHidden());
  assert.equal(await field('gpuBackend').inputValue(),'auto');
  await field('gpuBackend').evaluate(el=>{el.value='cpu';el.dispatchEvent(new Event('change'));});
  await field('gpuPercent').fill('27');
  await save();
  const policy=(await request('/api/desktop-settings')).settings.preferences.studio;
  assert.equal(policy.budgetMode,'percent');
  assert.equal(policy.gpuPercent,27);
  assert.equal(policy.gpuBackend,'cpu');
  await open();await tab('preview');
  assert.equal(await field('gpuPercent').inputValue(),'27');
  assert.equal(await field('gpuBackend').inputValue(),'cpu');
  await field('budgetMode').evaluate(el=>{el.value='fixed';el.dispatchEvent(new Event('change'));});
  await field('gpuMiB').fill('512');await field('ramMiB').fill('72');
  await snap('performance');
  await tab('input');await field('cursorZoom').check();
  await tab('theme');await field('accent').fill('#24668f');
  await tab('interface');await field('scale').fill('110');await snap('interface');
  await tab('automation');
  for(const [id,value] of [['agentAccess','read'],['cliOutput','brief']])
    await field(id).evaluate((el,v)=>{el.value=v;el.dispatchEvent(new Event('change'));},value);
  await tab('language');
  await field('locale').evaluate(el=>{el.value='en';el.dispatchEvent(new Event('change'));});
  await save();
  await page.keyboard.press('Shift+F8');await dialog.waitFor();
  assert.equal(await page.locator('#settings-title').textContent(),'Preferences');
  await tab('input');await snap('navigation-en');
  const trigger=field('trackpad').locator('..').locator('button').first();
  await trigger.click();
  const bounds=await trigger.boundingBox(),popup=await page.locator('.custom-select-menu:visible').boundingBox();
  assert.ok(Math.abs(bounds.x-popup.x)<3&&Math.abs(bounds.width-popup.width)<3,JSON.stringify({bounds,popup}));
  await page.keyboard.press('Escape');
  await page.locator('#cancel-settings').click();
  await page.reload();await open();await dialog.waitFor();
  assert.equal(await field('gpuMiB').inputValue(),'512');
  assert.equal(await field('cursorZoom').isChecked(),true);
  const profile=await request('/api/desktop-settings');
  assert.equal(profile.settings.preferences.studio.budgetMode,'fixed');
  assert.equal(profile.settings.preferences.studio.gpuPercent,27);
  assert.equal(profile.settings.preferences.studio.gpuBackend,'cpu');
  assert.equal(profile.settings.preferences.studio.ramMiB,72);
  assert.equal(profile.settings.preferences.studio.copies,2);
  assert.equal(profile.settings.preferences.studio.cliOutput,'brief');
  assert.equal(await field('agentAccess').inputValue(),'read');
  const route='/api/projects/'+model.id+'/paint/';
  // An unchanged checkpoint no longer rotates recovery copies. Publish a real
  // draft in the disposable fixture and recover the previous saved project.
  await request(route+'commands',{revision:model.revision,operations:[{op:'add',kind:'fill',patch:{name:'Backup test'}}]});
  const changed=await request('/api/projects/'+model.id);
  assert.ok(changed.revision>model.revision);
  await request(route+'save-checkpoint',{revision:changed.revision});
  const versions=await request(route+'recovery');
  assert.equal(versions.versions.length,1);
  const restored=await request(route+'recovery',{version:versions.versions[0]});
  assert.notEqual(restored.id,model.id);
  const copy=await request('/api/projects/'+restored.id);
  assert.deepEqual(copy.paint.layers,model.paint.layers);
  assert.equal((await request('/api/projects/'+model.id)).revision,changed.revision);
  await tab('saving');await snap('recovery');
  await tab('interface');
  await field('welcome').uncheck();await field('resume').uncheck();
  await field('template').evaluate(el=>{el.value='modeling';el.dispatchEvent(new Event('change'));});
  await save();
  await page.goto(base+'/paint.html');
  await page.waitForURL(/project=/);
  const created=new URL(page.url()).searchParams.get('project');
  assert.ok(created&&created!==model.id&&created!==restored.id);
  await open();await dialog.waitFor();
  await page.locator('#reset-settings').click();await save();
  assert.equal(await page.locator('#settings-title').textContent(),'设置');
  assert.deepEqual(errors,[]);
  console.log('PASS search, conflict handling, key capture, language, persistence, recovery copy and reset');
}catch(error){
  if(page)console.error((await page.locator('#settings-dialog').innerText({timeout:1000}).catch(()=>'' )).slice(-500));
  throw error;
}finally{
  await browser?.close();
  if(server.exitCode===null)server.kill();
  await done;
}
