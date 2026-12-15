// Real Rust CLI, background Blender, project registration, undo and the viewport operator dialog.
import {strict as assert} from 'node:assert';
import {spawn,spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';
import {createServer} from 'node:net';
import {chromium} from 'playwright-core';
import {primitiveGlb} from '../primitive-model.mjs';
import {createTestRun} from './test-run-directory.mjs';

const blender=process.env.ARACHNE_BLENDER_TEST_BIN;
if(!blender)throw Error('Set ARACHNE_BLENDER_TEST_BIN to a trusted Blender test installation.');
const root=path.resolve(import.meta.dirname,'..'),exe=path.join(root,process.platform==='win32'?'arachne.exe':'arachne');
await using tmp=await createTestRun('plugin-blender-');
const data=tmp.path,env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',
  ARACHNE_SERVICE_STDIN:'1',ARACHNE_BLENDER:blender,ARACHNE_BLENDER_ADDON_ROOTS:'',ARACHNE_NODE:process.execPath};
function command(args,input,expected){
  const r=spawnSync(exe,['--data-dir',data,...args],{env,cwd:root,encoding:'utf8',input:JSON.stringify(input),
    windowsHide:true,timeout:180000,maxBuffer:8*1024**2});
  if(r.error)throw r.error;
  const result=JSON.parse(r.stdout||r.stderr);
  if(expected){
    assert.ok(r.status>0,JSON.stringify(result));assert.equal(result.error.code,expected,JSON.stringify(result));
  }else assert.equal(r.status,0,JSON.stringify(result));
  return result;
}
const cli=(...args)=>command(args);
const portProbe=createServer().listen(0,'127.0.0.1');
await once(portProbe,'listening');
const {port}=portProbe.address(),base='http://127.0.0.1:'+port;
await new Promise(ok=>portProbe.close(ok));
const worker=spawn(process.execPath,['server.mjs','--port',String(port)],{
  cwd:root,env,windowsHide:true,stdio:['pipe','ignore','inherit']});
const closed=once(worker,'exit');
let browser;
try{
  for(let i=0;i<200;i++){
    if(await fetch(base+'/api/health',{headers:{Connection:'close'}}).then(r=>r.ok,()=>false))break;
    assert.ok(i<199&&worker.exitCode===null);await wait(100);
  }
  const post=async(url,body,mime='application/json')=>{
    const response=await fetch(base+url,{method:'POST',headers:{Origin:base,'Content-Type':mime,Connection:'close'},
      body:Buffer.isBuffer(body)?body:JSON.stringify(body)});
    const value=await response.json();
    assert.ok(response.ok,JSON.stringify(value));return value;
  };
  const doc=await post('/api/projects/model-import?name=Sample.glb&projectTemplate=texture',await primitiveGlb('plane'),'model/gltf-binary');
  const project=doc.id,revision=doc.revision;
  assert.ok(project&&Number.isSafeInteger(revision));
  // Synchronous CLI calls can block the event loop past the server's keepalive
  // deadline. Do not reuse a connection across a background Blender invocation.
  const read=async()=>await (await fetch(base+'/api/projects/'+project,{headers:{Connection:'close'}})).json();
  const {context}=cli('plugin','context','--project',project);
  assert.equal(context.if_revision,revision);
  assert.equal(context.geometry.read_back,true);
  assert.ok(context.geometry.triangles>0&&context.geometry.positions>=3);
  assert.equal((await read()).revision,revision);
  const {available}=cli('plugin','list','--available');
  console.log('Discovered',available.length,'local modules');
  const results=[];
  for(const [module,operator,params] of [
    ['magic_uv','uv.muv_uvw_best_planer_map',{size:3,offset:[0.5,0.5],assign_uvmap:true}],
    ['mesh_looptools','mesh.looptools_circle',{custom_radius:true,radius:2}],
    ['add_mesh_extra_objects','mesh.primitive_star_add',{points:7}],
    ['object_boolean_tools','object.booltool_auto_difference',{}],
    ['node_wrangler','node.nw_align_nodes',{margin:90}],
    ['rigify','object.armature_human_metarig_add',{}]
  ]){
    const id='blender.'+module,{hash}=available.find(p=>p.id===id);
    const {plugin}=cli('plugin','install','--blender',id,'--if-hash',hash);
    assert.ok(!plugin.enabled&&plugin.installed_by==='agent');
    cli('plugin','enable',id,'--if-hash',hash);
    const info=cli('plugin','describe',id);
    assert.ok(info.blender.operators.some(op=>op.id===operator&&op.supported));
    const one=cli('plugin','describe',id,'--operator',operator);
    assert.deepEqual(one.blender.operators.map(op=>op.id),[operator]);
    const compact=cli('plugin','describe',id,'--operators');
    assert.ok(compact.blender.operators.every(op=>!op.params));
    const indexed=cli('plugin','capabilities').plugins.find(p=>p.id===id);
    assert.equal(indexed.introspection.operators.length,info.blender.operators.length);
    const args=['plugin','plan',id+'.run','--input','-'];
    const input={operator,params,...(results.length?{}:{project,if_revision:revision})};
    if(!results.length){
      command(args,{...input,params:{size:'1'}},'invalid_input');
      command(args,{...input,context:{scene:'pair'}},'invalid_input');
    }
    const plan=command(args,input);
    const receipt=cli('plugin','run','--plan',plan.plan_id,'--key','run-'+module,'--wait');
    const verified=cli('job','verify',receipt.job_id);
    assert.ok(verified.verified&&!verified.project_changed&&verified.artifacts_published);
    assert.ok(verified.artifacts.some(a=>a.path==='result.blend'));
    assert.ok(verified.result.changed,operator);
    const {result,artifacts,job_id}=verified;
    results.push({id,operator,hash,job_id,version:info.blender.blenderVersion,result,artifacts});
    console.log('Verified',operator,artifacts.map(a=>a.path).join(' '));
    if(results.length===1){
      const glb=artifacts.find(a=>a.path==='result.glb'),confirm=glb.sha256;
      assert.equal((await read()).revision,revision);
      const download=await fetch(base+'/api/plugins/jobs/'+job_id+'/result.glb',{headers:{Connection:'close'}});
      assert.equal(download.status,200);
      assert.deepEqual(Buffer.from(await download.arrayBuffer()),await fs.readFile(path.join(receipt.output_directory,'result.glb')));
      const apply=(key,rev=revision,digest=confirm)=>['job','apply',job_id,'--project',project,
        '--if-revision',String(rev),'--confirm',digest,'--key',key];
      command(apply('bad-hash',revision,'f'.repeat(64)),undefined,'confirmation_required');
      command(apply('bad-rev',revision+1),undefined,'revision_mismatch');
      assert.equal((await read()).revision,revision);
      const done=cli(...apply('commit-1'));
      assert.ok(done.project_changed&&done.verified&&done.terminal);
      assert.equal(done.revision,revision+1);
      assert.equal(cli(...apply('commit-1')).replayed,true);
      assert.equal(cli('job','status','--key','commit-1').source_job_id,job_id);
      command(apply('commit-2'),undefined,'revision_mismatch');
      assert.equal((await read()).revision,revision+1);
      await post('/api/projects/'+project+'/paint/undo',{revision:revision+1,steps:1});
      const after=await read();
      assert.equal(after.revision,revision+2);
      assert.deepEqual(after.source.files,doc.source.files);
      console.log('Verified confirmed apply, replay, stale revision rejection and one-step undo');
    }
  }
  await fs.writeFile(path.join(data,'real-cli.json'),JSON.stringify(results,null,2));
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,headless:true,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1440,height:900}}),faults=[];
  page.on('pageerror',e=>faults.push(e.message));
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode="modeling"]').click();
  await page.locator('.editor-viewport[data-state=ready]').first().waitFor({timeout:45000});
  if(!await page.locator('.model-sidebar-tabs').first().isVisible())
    await page.locator('.model-sidebar-handle').first().click();
  await page.locator('[data-plugin-tab="blender.magic_uv"]').first().click();
  const dialog=page.locator('#plugin-blender');
  await dialog.locator('[data-operator]').selectOption('uv.muv_uvw_best_planer_map');
  await dialog.locator('[name="size"]').fill('3');
  await dialog.locator('[name="offset"]').fill('0.5, 0.5');
  await dialog.locator('[data-run]').click();
  await dialog.locator('a[download="result.glb"]').waitFor({timeout:60000});
  assert.doesNotMatch(await dialog.innerText(),/[·•]|原工程|未修改|已校验|未写回|安全/u);
  assert.equal(await dialog.locator('canvas').count(),1);
  assert.equal((await read()).revision,revision+2);
  if(process.env.ARACHNE_KEEP_TEST_DATA==='1')await page.screenshot({path:path.join(data,'blender-dialog.png')});
  await dialog.locator('[data-apply]').click();
  await dialog.locator('[data-confirm]').click();
  await dialog.locator('[role=status]').filter({hasText:'已应用'}).waitFor({timeout:30000});
  assert.equal((await read()).revision,revision+3);
  await dialog.locator('[data-close]').click();
  assert.deepEqual(faults,[]);
  console.log('PASS real CLI, six Blender plugins, model write-back and native viewport actions');
}finally{
  await browser?.close();worker.stdin.end();await closed;
}
