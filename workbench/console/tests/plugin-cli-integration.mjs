// Run the actual Rust CLI, local server and restricted plugin Worker in a disposable profile.
import {strict as assert} from 'node:assert';
import {execFileSync,spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import {once} from 'node:events';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createServer} from 'node:net';
import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js';
import {createTestRun} from './test-run-directory.mjs';
import {nativeDemoProjectId} from '../demo-source.mjs';
import {blenderLink} from '../plugins/blender/link.mjs';

const root=path.resolve(import.meta.dirname,'..'),exe=path.join(root,process.platform==='win32'?'arachne.exe':'arachne');
await using tmp=await createTestRun('plugin-cli-');
const data=tmp.path,env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',
  ARACHNE_SERVICE_STDIN:'1',ARACHNE_NODE:process.execPath};
const cli=(...args)=>{
  const r=execFileSync(exe,['--data-dir',data,...args],{cwd:root,env,windowsHide:true,timeout:120000,encoding:'utf8'});
  return JSON.parse(r);
};
const err=(...args)=>{
  try{cli(...args);}catch(e){
    assert.ok(e.status>0);return JSON.parse(e.stdout||e.stderr);
  }
  assert.fail('expected failure: '+args.join(' '));
};
const socket=createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address(),base='http://127.0.0.1:'+port;
await new Promise(ok=>socket.close(ok));
async function serve(){
  const child=spawn(process.execPath,['server.mjs','--port',String(port)],{
    cwd:root,env,stdio:['pipe','ignore','inherit'],windowsHide:true});
  const closed=once(child,'exit');
  for(let i=0;i<200;i++){
    if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))return {async [Symbol.asyncDispose](){child.stdin.end();await closed;}};
    if(child.exitCode!==null)throw Error('server startup failed');
    await delay(100);
  }
  child.stdin.end();throw Error('server timeout');
}
const name='demo.cli',command=name+'.export',key='sample-1',inputFile=path.join(data,'input.json');
const meta={id:name,name:'工程清单',version:'1.0.0',api:2,point:'workspace.command',permissions:['projects.list','download'],
  commands:[{id:'export',description:'current projects',inputSchema:{type:'object',additionalProperties:false,
    properties:{label:{type:'string',maxLength:32,default:'empty'}}}}]};
const script="async function run(api){let sandbox=false;try{await fetch('/api/health')}catch{sandbox=typeof process==='undefined'&&typeof document==='undefined'}return {file:{name:'result.json',blob:new Blob([JSON.stringify({sandbox,command:api.command,text:api.params.label,projects:api.projects})])}}}";
const file=path.join(data,'test.zip');
await fs.writeFile(file,zipSync({'plugin.json':strToU8(JSON.stringify(meta)),'main.mjs':strToU8(script)}));
const community=path.resolve(root,'../../examples/plugins/project-summary');
const build=path.join(data,'community.zip');
const built=cli('plugin','pack',community,'--output',build);
assert.equal(built.plugin.id,'example.project-summary');
assert.equal(built.kind,'zip');
assert.equal(built.plugin.commands.length,2);
const validated=cli('plugin','validate',build);
assert.equal(validated.kind,'zip');
assert.equal(validated.hash,built.hash);
assert.equal(err('plugin','pack',community,'--output',build).error.code,'already_exists');
assert.equal(cli('plugin','validate',file).plugin.api,2);
const link=path.join(data,'native-link.zip');
await fs.writeFile(link,blenderLink({id:'blender.mesh_looptools',hash:'a'.repeat(64)}));
const checked=cli('plugin','validate',link);
assert.equal(checked.kind,'blender-reference');
assert.equal(checked.plugin.id,'blender.mesh_looptools');
assert.equal(checked.plugin.hash,'a'.repeat(64));
assert.equal(checked.code_executed,false);
const first=cli('plugin','list');
for(const options of [['--preview'],['--from',inputFile],['--if-revision','2']]){
  assert.equal(err('plugin','run','--plan','b'.repeat(64),'--key',key,...options,'--json').error.code,'usage');
}
assert.equal(err('plugin','run','tint.layers','--plan','b'.repeat(64),'--key',key,'--json').error.code,'usage');
assert.equal(first.hint,'可以按需求通过网络搜索技能获取工作所需的插件。若需要下载插件，向用户提问获取批准');
assert.equal(first.online,false);
assert.equal(cli('plugin','list','--json').hint,undefined);
assert.equal(cli('plugin','schema').protocol,'arachne.plugins/2');
for(const name of ['plugin','job','aep']){
  const nativeError=err('--project',name,'studio','run','--json');
  assert.equal(nativeError.code,'usage');
  assert.equal(nativeError.protocol,undefined);
}
const installed=cli('plugin','install',file).plugin;
assert.equal(installed.enabled,false);
assert.equal(installed.installed_by,'agent');
const capabilities=cli('plugin','capabilities');
assert.equal(capabilities.capabilities_path,path.join(data,'plugin-agent-v1','capabilities.json'));
assert.equal(capabilities.plugins.find(p=>p.id===name).commands[0].input_schema.properties.params.properties.label.default,'empty');
assert.equal(capabilities.catalog_id,JSON.parse(await fs.readFile(capabilities.capabilities_path)).catalog_id);
const hash=installed.hash;
assert.equal(cli('plugin','source',name,'--if-hash',hash).source,script);
assert.equal(cli('plugin','describe',command).commands[0].id,command);
assert.equal(cli('plugin','enable',name,'--if-hash',hash).plugin.enabled,true);
execFileSync(process.execPath,['scripts/seed-native-demo.mjs'],{cwd:root,windowsHide:true,env});
let receipt;
{
  await using server=await serve();
  const list=cli('plugin','list');
  assert.ok(list.online);
  assert.equal(list.hint,undefined);
  assert.equal(list.plugin_updates.added[0].id,name);
  assert.equal(list.plugin_updates.user_briefing.required,false);
  assert.equal(cli('plugin','news','--ack',list.plugin_updates.batch_id).acknowledged,true);
  assert.ok(!cli('plugin','news').plugin_updates);
  const input={project:nativeDemoProjectId,if_revision:0,params:{label:'checked'}};
  const context=cli('plugin','context','--project',nativeDemoProjectId).context;
  assert.equal(context.project,nativeDemoProjectId);
  assert.equal(context.if_revision,0);
  assert.ok(context.slots.includes('Housing'));
  await fs.writeFile(inputFile,JSON.stringify(input));
  const badExpected=path.join(data,'bad-expected.json');
  for(const body of ['null','{}','[]']){
    await fs.writeFile(badExpected,body);
    assert.equal(err('plugin','plan',command,'--input',inputFile,'--expected',badExpected).error.code,'usage');
  }
  const plan=cli('plugin','plan',command,'--input',inputFile);
  assert.equal(plan.status,'planned');
  assert.equal(plan.name,meta.name);
  receipt=cli('plugin','run','--plan',plan.plan_id,'--key',key,'--wait');
  assert.equal(receipt.status,'succeeded',JSON.stringify(receipt));
  const shortcut=cli('plugin','run',command,'--input',inputFile,'--key',key,'--wait');
  assert.equal(shortcut.job_id,receipt.job_id);
  assert.ok(receipt.verified&&receipt.artifacts_published&&!receipt.project_changed);
  const artifact=JSON.parse(await fs.readFile(path.join(receipt.output_directory,'result.json'),'utf8'));
  assert.equal(artifact.sandbox,true);assert.equal(artifact.command,command);
  assert.equal(artifact.text,'checked');
  assert.deepEqual(Object.keys(artifact.projects[0]).sort(),['id','name','revision']);
  assert.equal(cli('plugin','run','--plan',plan.plan_id,'--key',key).job_id,receipt.job_id);
  assert.equal(cli('job','status','--key',key).job_id,receipt.job_id);
  assert.equal(cli('job','list').jobs[0].job_id,receipt.job_id);
  assert.equal(cli('job','verify',receipt.job_id).verified,true);
  await fs.writeFile(inputFile,JSON.stringify({...input,if_revision:4}));
  assert.equal(err('plugin','plan',command,'--input',inputFile).error.code,'revision_mismatch');
  await fs.writeFile(inputFile,JSON.stringify({...input,params:{bad:1}}));
  assert.equal(err('plugin','plan',command,'--input',inputFile).error.code,'invalid_input');
  assert.equal(cli('plugin','disable',name,'--if-hash',hash).plugin.enabled,false);
  assert.equal(err('plugin','plan',command,'--input',inputFile).error.code,'plugin_disabled');
  assert.equal((await fetch(base+'/api/plugins/agent',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"action":"list"}'})).status,403);
}
{
  await using restarted=await serve();
  assert.equal(cli('job','status',receipt.job_id).status,'succeeded');
  assert.equal(cli('plugin','news').plugin_updates,undefined);
  assert.equal(cli('plugin','uninstall',name,'--if-hash',hash).plugin.id,name);
  assert.ok(!cli('plugin','list').plugins.some(p=>p.id===name));
  const addon=cli('plugin','install',build).plugin;
  cli('plugin','enable',addon.id,'--if-hash',addon.hash);
  await fs.writeFile(inputFile,JSON.stringify({params:{title:'Weekly'}}));
  const task=cli('plugin','plan',addon.id+'.summary','--input',inputFile);
  const produced=cli('plugin','run','--plan',task.plan_id,'--key','community-test','--wait');
  const output=JSON.parse(await fs.readFile(path.join(produced.output_directory,'projects.json')));
  assert.equal(output.title,'Weekly');
  assert.ok(output.projects.some(p=>p.id===nativeDemoProjectId));
  assert.equal(cli('job','verify',produced.job_id).verified,true);
  cli('plugin','uninstall',addon.id,'--if-hash',addon.hash);
  const manual=cli('plugin','install',file,'--manual').plugin;
  assert.equal(manual.installed_by,'user');
  const message=cli('plugin','news').plugin_updates;
  assert.equal(message.user_briefing.max_sentences_per_plugin,3);
  assert.deepEqual(message.user_briefing.plugin_ids,[name]);
  // A pending notification must not turn a machine-readable recipe into a report.
  assert.equal(cli('plugin','list').plugin_updates.batch_id,message.batch_id);
  assert.equal(cli('project','list','--json').plugin_updates,undefined);
  const recipe=cli('studio','schema','example');
  assert.equal(recipe.plugin_updates,undefined);
  for(const flag of ['--json','--brief'])assert.deepEqual(cli('studio','schema','example',flag),recipe);
  const recipeFile=path.join(data,'recipe.json');
  const {render,...design}=recipe;
  await fs.writeFile(recipeFile,JSON.stringify(design));
  const saved=cli('studio','run','--new','Studio with pending news','--from',recipeFile,'--brief');
  assert.deepEqual(saved.slotCounts,{Shell:1,Alloy:1});
  assert.equal(saved.plugin_updates,undefined);
  assert.equal(cli('plugin','news').plugin_updates.batch_id,message.batch_id);
  cli('plugin','news','--ack',message.batch_id);
  assert.equal(cli('plugin','news').plugin_updates,undefined);
  assert.equal(cli('project','list','--json').plugin_updates,undefined);
  // Ship source templates below the development installation directory. A
  // nested manifest is never an install record, even after a registry scan.
  const examples=path.join(root,'data','plugins-v1','examples');
  await fs.cp(examples,path.join(data,'plugins-v1','examples'),{recursive:true});
  for(const [dir,action,params,filename] of [
    ['project-count','count',{params:{title:'Inventory'}},'count.json'],
    ['tile-color','export',{project:nativeDemoProjectId,if_revision:0,slot:'Housing',params:{tile:1001}},'color.1001.png']
  ]){
    const archive=path.join(data,dir+'.zip');
    const packed=cli('plugin','pack',path.join(examples,dir),'--output',archive);
    const id='example.'+dir;
    assert.equal(packed.plugin.id,id);
    assert.equal(cli('plugin','validate',archive).hash,packed.hash);
    assert.ok(!cli('plugin','list').plugins.some(p=>p.id===id));
    const example=cli('plugin','install',archive).plugin;
    assert.equal(example.enabled,false);
    cli('plugin','enable',id,'--if-hash',example.hash);
    await fs.writeFile(inputFile,JSON.stringify(params));
    const demo=cli('plugin','plan',id+'.'+action,'--input',inputFile);
    const run=cli('plugin','run','--plan',demo.plan_id,'--key',dir,'--wait');
    assert.equal(run.status,'succeeded',JSON.stringify(run));
    assert.equal(cli('job','verify',run.job_id).verified,true);
    const bytes=await fs.readFile(path.join(run.output_directory,filename));
    if(dir==='tile-color')assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    // The pending-notice test created one additional Studio project.
    else assert.deepEqual(JSON.parse(bytes),{title:'Inventory',count:output.projects.length+1});
    cli('plugin','uninstall',id,'--if-hash',example.hash);
  }
}
// Simulate a service stopping with a persisted nonterminal record, without killing a process.
const record=path.join(data,'plugin-agent-v1','jobs',receipt.job_id+'.json');
const original=await fs.readFile(record,'utf8');
try{
  await fs.writeFile(record,JSON.stringify({...JSON.parse(original),status:'running',artifacts_published:false,verified:null}));
  const waiting=cli('plugin','run','--plan',receipt.plan_id,'--key',key,'--wait','--timeout','2');
  assert.equal(waiting.recovery_required,true);
  assert.equal(waiting.wait_timed_out,undefined);
  assert.equal(waiting.online,false);
  assert.equal(waiting.terminal,false);
}finally{await fs.writeFile(record,original);}
console.log('PASS offline/online, lifecycle, notice, schema, hidden Worker, replay, SHA-256, revision checks and restart');
