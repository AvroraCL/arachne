import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import {pluginRuntime} from '../plugins/runtime.mjs';
import {loadDistribution} from '../plugins/bundled.mjs';
import {managedBlender,extensionRedirect} from '../plugins/blender/dependency.mjs';
import {createHash} from 'node:crypto';
import {parsePackage} from '../plugins/package.mjs';
import {blenderLink,readBlenderLink} from '../plugins/blender/link.mjs';
import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js';
import {registry} from '../plugins/registry.mjs';
import {createAgent} from '../plugins/agent/index.mjs';

test('raw Blender extension archives give a specific error without installing Python',()=>{
  for(const folder of ['','versioned-package/']){
    const zip=zipSync({[folder+'blender_manifest.toml']:strToU8('type = "add-on"'),
      [folder+'__init__.py']:strToU8('raise Exception("not executed")')});
    assert.throws(()=>parsePackage(zip),{code:'blender_archive',status:400});
  }
});

test('official extension redirects are pinned to the original digest, name and host',async()=>{
  const hash='ab'.repeat(32),name='add-on-looptools-v4.7.7.zip',origin='https://extensions.blender.org';
  const url=origin+'/download/sha256:'+hash+'/'+name;
  const to='/media/files/ab/'+hash+'.zip?filename='+name;
  for(const location of [to,origin+to])assert.equal(extensionRedirect(url,location),origin+to);
  for(const location of [undefined,to+'x','https://example.org'+to,to.replace(hash,'aa'.repeat(32))])
    assert.equal(extensionRedirect(url,location),undefined);
  assert.equal(extensionRedirect(origin+to,to),undefined);
  const read=async name=>JSON.parse(await fs.readFile(new URL('../plugins/blender/'+name,import.meta.url)));
  const index=await read('extensions-win32-x64.json'),lock=await read('runtime-win32-x64.json');
  const catalog=await read('catalog-win32-x64.json'),operators=await read('operator-index.json');
  assert.equal(createHash('sha256').update(JSON.stringify(index)).digest('hex'),lock.extensions_sha256);
  for(const [id,p] of Object.entries(index)){
    assert.equal(id,'blender.'+p.module.toLowerCase());
    assert.match(p.file,/^[a-zA-Z0-9_.-]+\.zip$/);
    assert.match(p.sha256,/^[a-f0-9]{64}$/);
    const module=catalog.find(v=>v.id===id);
    assert.equal(module.hash,operators[id].hash);
    assert.equal(module.operators,operators[id].operators.length);
  }
});

test('only an opted-in desktop profile auto-loads offline and online, never a user project',async()=>{
  assert.equal(loadDistribution(false,true,{}),false);
  assert.equal(loadDistribution(true,false,{}),false);
  assert.equal(loadDistribution(true,true,{}),true);
  assert.equal(loadDistribution(true,true,{ARACHNE_PLUGIN_PROFILE:'0'}),false);
  assert.equal(loadDistribution(false,true,{ARACHNE_PLUGIN_PROFILE:'1'}),false);
});

test('the ZIP button only registers a cached Blender module by hash and never imports Python',async t=>{
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-link-'));
  const local={id:'blender.mesh_looptools',name:'LoopTools',source:'bundled',hash:'a'.repeat(64),version:'1.0.0'};
  const store=registry(data,{entries:[],unavailable:new Set()});
  const host=createAgent({store,data,blender:{discover:async()=>[local]}});
  t.after(async()=>{await host.stop();await fs.rm(data,{recursive:true,force:true,maxRetries:4});});
  const install=bytes=>host.change({action:'install',zip:Buffer.from(bytes).toString('base64')});
  const zip=blenderLink(local);
  assert.deepEqual(readBlenderLink(zip),{id:local.id,hash:local.hash});
  assert.throws(()=>blenderLink({...local,id:'blender.user.local'}));
  await assert.rejects(install(zipSync({'blender.json':strToU8(JSON.stringify(local)),'__init__.py':strToU8('print(1)')})));
  await assert.rejects(install(blenderLink({...local,hash:'b'.repeat(64)})),{code:'plugin_changed'});
  const p=await install(zip);
  assert.equal(p.enabled,false);assert.equal(p.installed_by,'user');
  const news=(await host.dispatch({action:'news'})).plugin_updates;
  assert.deepEqual(news.user_briefing.plugin_ids,[local.id]);
  assert.equal((await host.dispatch({action:'capabilities'})).plugins[0].operator_index,undefined);
});

test('operator suggestions match the immutable module version and never grant execution',async t=>{
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-operator-index-'));
  const catalog=JSON.parse(await fs.readFile(new URL('../plugins/blender/catalog-win32-x64.json',import.meta.url)));
  const local=catalog.find(item=>item.id==='blender.mesh_looptools');
  const store=registry(data,{entries:[],unavailable:new Set()});
  const host=createAgent({store,data,blender:{discover:async()=>[local],describe:async()=>assert.fail('no import')}});
  t.after(async()=>{await host.stop();await fs.rm(data,{recursive:true,force:true,maxRetries:4});});
  await host.change({action:'install',id:local.id,hash:local.hash});
  const record=(await host.dispatch({action:'capabilities'})).plugins[0];
  assert.equal(record.executable,false);
  assert.equal(record.operator_index.length,local.operators);
  assert.ok(record.operator_index.some(o=>o.id==='mesh.looptools_circle'&&o.name));
  await assert.rejects(host.dispatch({action:'plan',command:local.id+'.run',input:{operator:record.operator_index[0].id}}),
    {code:'plugin_disabled'});
});

test('observed Blender module updates are reported without inheriting approval or installation credit',async t=>{
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-updates-'));
  const before={id:'blender.mesh_looptools',name:'LoopTools',source:'bundled',hash:'a'.repeat(64),version:'1.0.0'};
  let current=before;
  const start=()=>createAgent({data,store:registry(data,{entries:[],unavailable:new Set()}),
    blender:{discover:async()=>[current]}});
  t.after(()=>fs.rm(data,{recursive:true,force:true,maxRetries:4}));
  const host=start();
  const {id,hash}=before;
  await host.change({action:'install',id,hash});
  await host.change({action:'enable',id,hash});
  await host.stop();
  const previous=start();
  const original=(await previous.dispatch({action:'news'})).plugin_updates;
  await previous.dispatch({action:'news',ack:original.batch_id});
  await previous.stop();
  current={...before,version:'1.1.0',hash:'b'.repeat(64)};
  const changed=start();
  const info=await changed.dispatch({action:'capabilities'});
  assert.equal(info.plugins[0].enabled,false);
  assert.equal(info.plugins[0].hash,hash);
  assert.equal(info.plugins[0].observed_hash,current.hash);
  assert.equal(info.plugin_updates.updated[0].hash,current.hash);
  assert.equal(info.plugin_updates.updated[0].version,'1.1.0');
  assert.equal(info.plugin_updates.user_briefing.required,false);
  await assert.rejects(changed.dispatch({action:'enable',id,hash}),{code:'plugin_changed'});
  await changed.stop();
});

test('portable desktop AEP uses its private Python and browser, including with a hostile PATH',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-private-runtime-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5}));
  const consoleRoot=path.join(root,'resources/workspace/workbench/console');
  const env={ARACHNE_PLUGIN_PYTHON:'C:/other/python.exe',ARACHNE_BROWSER:'C:/other/chrome.exe',PATH:'C:/other'};
  const runtime=()=>pluginRuntime(consoleRoot,env,'win32');
  assert.equal(runtime().python,undefined);
  assert.equal(runtime().browser,undefined);
  for(const [key,suffix] of [['python','python/python.exe'],['browser','browser/chrome-headless-shell.exe']]){
    const exe=path.join(root,'resources/runtime',suffix);
    await fs.mkdir(path.dirname(exe),{recursive:true});
    await fs.writeFile(exe,'');
    assert.equal(runtime()[key],exe);
  }
  assert.equal(pluginRuntime(root,env,'win32').python,env.ARACHNE_PLUGIN_PYTHON);
});

test('no Blender detection or network for the default desktop, discovery, or a manual install',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-clean-machine-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5}));
  const profile=pluginRuntime(path.join(root,'resources/workspace/workbench/console'),
    {ARACHNE_BLENDER:'system.exe',ARACHNE_BROWSER:'system-chrome.exe'},'win32');
  assert.equal(profile.blender,undefined);
  assert.equal(profile.browser,undefined);
  let calls=0;
  const managed=managedBlender({root,platform:'win32-x64',receive:async()=>{calls++;throw Error('unexpected download');}});
  const store=registry(root,{entries:[],unavailable:new Set()});
  const host=createAgent({data:root,store,managed});
  await host.ready;
  assert.deepEqual((await host.dispatch({action:'list'})).plugins,[]);
  const available=await host.dispatch({action:'list',available:true,query:'LoopTools'});
  assert.equal(available.blender_runtime,'on_demand');
  assert.equal(available.dependency.version,'5.2.6');
  assert.equal(available.dependency.bytes,405737032);
  assert.equal(available.available[0].extension_download.bytes,30534);
  assert.match(available.available[0].extension_download.url,/^https:\/\/extensions\.blender\.org\/download\//);
  const {id,hash}=available.available[0];
  assert.equal(id,'blender.mesh_looptools');
  assert.equal(available.available[0].requires_download,true);
  await assert.rejects(host.dispatch({action:'install',id,hash}),{code:'download_approval_required'});
  await assert.rejects(host.dispatch({action:'install',id,hash,manual:true,approve_download:true}),{code:'invalid_input'});
  await assert.rejects(host.change({action:'install',zip:Buffer.from(blenderLink({id,hash})).toString('base64')}),
    {code:'download_approval_required'});
  await assert.rejects(host.dispatch({action:'install',id,hash:'b'.repeat(64),approve_download:true}),{code:'plugin_changed'});
  assert.equal(calls,0);
  await host.stop();
});

test('a changed GitHub lock or a corrupt Blender archive is refused before extraction',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-runtime-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5}));
  const lock=JSON.parse(await fs.readFile(new URL('../plugins/blender/runtime-win32-x64.json',import.meta.url)));
  const requests=[];
  let current={...lock,sha256:'a'.repeat(64)},unpacking=false;
  const instance=managedBlender({root,platform:'win32-x64',receive:async url=>{
    requests.push(url);
    return [Buffer.from(url===lock.url?'bad package':JSON.stringify(current))];
  },unpack:()=>{unpacking=true;}});
  await assert.rejects(instance.ensure(),{code:'dependency_manifest'});
  assert.equal(requests.length,1);
  current=lock;
  await assert.rejects(instance.ensure(),{code:'dependency_integrity'});
  assert.equal(requests.length,3);
  assert.equal(requests.at(-1),lock.url);
  assert.equal(unpacking,false);
  assert.equal(instance.executable(),undefined);
  assert.ok(!(await fs.readdir(root)).some(n=>n.startsWith('.install')));
});

test('shutdown aborts a pending dependency fetch, queued state changes and new requests',async t=>{
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-stopping-'));
  t.after(()=>fs.rm(data,{recursive:true,force:true,maxRetries:4}));
  const started=Promise.withResolvers(),capture=Promise.withResolvers();
  const managed=managedBlender({root:data,platform:'win32-x64',receive:async(_,signal)=>{
    started.resolve();
    signal.addEventListener('abort',()=>capture.reject(signal.reason),{once:true});
    return capture.promise;
  }});
  const host=createAgent({data,store:registry(data,{entries:[],unavailable:new Set()}),managed});
  const {id,hash}=(await host.dispatch({action:'list',available:true,query:'LoopTools'})).available[0];
  const req=host.dispatch({action:'install',id,hash,approve_download:true});
  await started.promise;
  const queued=host.change({action:'enable',id,hash});
  const closed=host.stop();
  const pending=Promise.all([assert.rejects(req),assert.rejects(queued,{code:'service_unavailable'}),
    assert.rejects(host.dispatch({action:'list'}),{code:'service_unavailable'}),closed]);
  const timeout=setTimeout(()=>capture.reject(Error('download was not aborted')),2500);
  try{await pending;}finally{clearTimeout(timeout);capture.reject(Error('closed'));}
  assert.equal(managed.executable(),undefined);
  assert.ok(!(await fs.readdir(data)).some(n=>n.startsWith('.install')));
});

test('offline discovery of a user module does not need Blender, import any code or download a dependency',async t=>{
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-community-'));
  t.after(()=>fs.rm(data,{recursive:true,force:true,maxRetries:4}));
  const addons=path.join(data,'blender-addons');
  await fs.mkdir(addons);
  await fs.writeFile(path.join(addons,'sample_model.py'),
    'bl_info = {"name":"Local Modelling","version":(1, 0, 2)}\nraise RuntimeError("registration was unexpected")');
  let calls=0;
  const managed=managedBlender({root:data,platform:'win32-x64',receive:async()=>{calls++;throw Error('unexpected');}});
  const host=createAgent({data,store:registry(data,{entries:[],unavailable:new Set()}),managed});
  const list=await host.dispatch({action:'list',available:true,query:'Local Modelling'});
  const item=list.available[0];
  assert.equal(item.id,'blender.user.sample_model');
  assert.equal(item.version,'1.0.2');
  assert.equal(item.requires_download,true);
  await assert.rejects(host.dispatch({action:'install',id:item.id,hash:item.hash}),{code:'download_approval_required'});
  assert.equal(calls,0);
  await host.stop();
});
