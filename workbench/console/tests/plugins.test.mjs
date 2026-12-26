import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js';
import {createTestRun} from './test-run-directory.mjs';
import {existsSync} from 'node:fs';
import {paintToolsPath} from '../paint-tools.mjs';
import {bundledPlugins} from '../plugins/bundled.mjs';
import {registry} from '../plugins/registry.mjs';
import {createAgent} from '../plugins/agent/index.mjs';

const spec={id:'demo.ink',name:'墨色',version:'1.0.0',api:1,point:'texture.export',permissions:['texture.read','download']};
function archive(fields={},extra={},code='async function run(api){return {message:api.slot}}'){
  return zipSync({'plugin.json':strToU8(JSON.stringify({...spec,...fields})),'main.mjs':strToU8(code),...extra});
}
test('ZIP host requirements distinguish version, platform and optional features',async()=>{
  await using run=await createTestRun('plugin-compat-');
  const store=registry(run.path,bundledPlugins([]));
  for(const requires of [{minVersion:'500.0.0'},{platforms:[process.platform==='linux'?'win32':'linux']},{capabilities:['not.installed']}]){
    assert.throws(()=>store.install(archive({requires})),{code:'incompatible_plugin'});
  }
  const requires={capabilities:['zip-1'],platforms:[process.platform]};
  assert.deepEqual(store.install(archive({requires})).requires,requires);
  assert.deepEqual(registry(run.path,bundledPlugins([])).get(spec.id)?.meta.requires,requires);
});
const native=existsSync(paintToolsPath());
test('a plain workbench starts without Camo or a dedicated preference',async()=>{
  assert.equal(bundledPlugins().entries.some(p=>p.meta.id==='camo'),false);
  const {categories}=await import('../public/studio-runtime.mjs');
  assert.equal(categories.flatMap(c=>c.fields).some(f=>f.id==='camo'),false);
});
test('a plain workbench exposes no Camo service',{skip:!native},async()=>{
  await using data=await createTestRun('plain-host-');
  await using api=await serve(data.path);
  assert.equal((await api.list()).some(p=>p.id==='camo'),false);
  assert.equal((await api.request('/camo/list',{})).status,404);
});
test('a missing bundled plugin does not stop the host or free its trusted ID for a ZIP',async()=>{
  await using run=await createTestRun('missing-extension-');
  const broken={id:'demo.ink',base:new URL('./missing-package/',import.meta.url)};
  const ok={id:'camo',base:new URL('../../../examples/camo-translator/plugin/',import.meta.url)};
  const catalog=registry(run.path,bundledPlugins([broken,ok]));
  assert.equal(catalog.list().errors.length,1);
  assert.ok(catalog.get('camo')?.enabled);
  assert.equal(catalog.get('demo.ink'),undefined);
  assert.throws(()=>catalog.install(archive()),{status:409});
});
test('switching distribution profiles cannot discard an existing ZIP or shadow a trusted command',async()=>{
  await using run=await createTestRun('optional-names-');
  const ordinary=()=>registry(run.path,bundledPlugins([]));
  const trusted=()=>registry(run.path,{entries:[{meta:spec,hash:'a'.repeat(64)}],unavailable:new Set()});
  const a=ordinary();
  const before=a.install(Buffer.from(archive()));
  const other=a.install(Buffer.from(archive({id:'demo.ink.export'})));
  const b=trusted();
  assert.equal(b.get('demo.ink.export'),undefined);
  assert.equal(b.get('demo.ink').builtin,true);
  b.change('demo.ink','enable','a'.repeat(64));
  b.change('demo.ink','disable','a'.repeat(64));
  assert.equal(trusted().get('demo.ink').enabled,false);
  const c=ordinary();
  assert.equal(c.get('demo.ink').hash,before.hash);
  assert.equal(c.get('demo.ink.export').hash,other.hash);
  assert.throws(()=>c.install(archive({id:'demo.ink.another'})),{status:409});
});

async function serve(data,withCamo=false){
  const probe=net.createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const {port}=probe.address();
  await new Promise(resolve=>probe.close(resolve));
  const origin='http://127.0.0.1:'+port;
  const preload=withCamo?['--import',new URL('../../../examples/camo-translator/plugin/register.mjs',import.meta.url).href]:[];
  const child=spawn(process.execPath,[...preload,'server.mjs','--port',String(port)],{
    cwd:new URL('..',import.meta.url),stdio:['pipe','ignore','inherit'],windowsHide:true,
    env:{...process.env,ARACHNE_SERVICE_STDIN:'1',ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
  });
  const stopped=once(child,'exit');
  const close=async()=>{child.stdin.end();await stopped;};
  for(let i=0;i<200;i++){
    if(await fetch(origin+'/api/health').then(r=>r.ok,()=>false)){
      const request=(suffix='',body,headers={})=>fetch(origin+'/api/plugins'+suffix,body===undefined?
        {headers}:{method:'POST',headers:{Origin:origin,'Content-Type':body instanceof Uint8Array?
          'application/zip':'application/json',...headers},body:body instanceof Uint8Array?body:JSON.stringify(body)});
      const list=async()=>{
        const response=await request();
        assert.equal(response.status,200,'workbench should expose the plugin catalog');
        return (await response.json()).plugins;
      };
      return {request,list,[Symbol.asyncDispose]:close};
    }
    if(child.exitCode!==null)break;
    await pause(75);
  }
  await close();throw Error('workbench startup failed');
}

test('an imported ZIP stays inactive until enabled and can be disabled and removed after restart',{skip:!native},async()=>{
  await using data=await createTestRun('plugin-cycle-');
  let entry;
  {
    await using api=await serve(data.path);
    assert.deepEqual(await api.list(),[]);
    assert.equal((await api.request('/install',archive())).status,201);
    const plugin=(await api.list()).find(p=>p.id==='demo.ink');
    assert.equal(plugin.enabled,false);
    assert.equal(plugin.name,'墨色');
    assert.equal((await api.request('/install',archive())).status,409);
    entry='/demo.ink/entry.mjs?v='+plugin.hash;
    assert.equal((await api.request(entry,undefined,{'Sec-Fetch-Dest':'worker'})).status,404);
    assert.equal((await api.request('/demo.ink/enable',{hash:'0'.repeat(64)})).status,409);
    assert.equal((await api.request('/demo.ink/enable',{hash:plugin.hash})).status,200);
  }
  {
    await using api=await serve(data.path);
    const plugin=(await api.list()).find(p=>p.id==='demo.ink');
    assert.ok(plugin.enabled);
    assert.equal((await api.request(entry)).status,403);
    const worker=await api.request(entry,undefined,{'Sec-Fetch-Dest':'worker'});
    assert.equal(worker.status,200);
    assert.match(worker.headers.get('content-security-policy'),/connect-src 'none'/);
    assert.equal((await api.request('/demo.ink/disable',{hash:plugin.hash})).status,200);
    assert.equal((await api.request(entry,undefined,{'Sec-Fetch-Dest':'worker'})).status,404);
    assert.equal((await api.request('/demo.ink/uninstall',{hash:plugin.hash})).status,200);
    assert.equal((await api.list()).some(p=>p.id==='demo.ink'),false);
  }
});
test('invalid packages, invalid origins and user replacements of bundled services are refused',{skip:!native},async()=>{
  await using data=await createTestRun('plugin-policy-');
  await using api=await serve(data.path,true);
  const before=await api.list();
  assert.equal((await api.request('/install',archive(),{Origin:'https://example.org'})).status,403);
  for(const zip of [
    new Uint8Array([0]),archive({id:'../outside'}),archive({api:2}),archive({point:'unsupported'}),
    archive({permissions:['shell']}),archive({service:'untrusted.mjs'}),archive({id:'COM1'}),
    archive({}, {'../file':new Uint8Array(3)}),archive({}, {}, 'x'.repeat(1100000)),
    archive({version:'bad'}),archive({permissions:['texture.read','texture.read']})
  ])assert.equal((await api.request('/install',zip)).status,400);
  assert.equal((await api.request('/install',archive({id:'camo'}))).status,409);
  assert.equal((await api.request('/install',new Uint8Array(1100000))).status,413);
  assert.deepEqual(await api.list(),before);
  assert.equal(await fs.stat(path.join(data.path,'file')).catch(()=>null),null);
});
test('disabling Camo withdraws its client and local service together',{skip:!native},async()=>{
  await using data=await createTestRun('plugin-camo-');
  await using api=await serve(data.path,true);
  const {hash}= (await api.list()).find(p=>p.id==='camo');
  const entry='/camo/entry.mjs?v='+hash;
  assert.equal((await api.request(entry)).status,200);
  assert.equal((await api.request('/camo/uninstall',{hash})).status,409);
  assert.equal((await api.request('/camo/disable',{hash})).status,200);
  assert.equal((await api.request(entry)).status,404);
  assert.equal((await api.request('/camo/list',{})).status,404);
  assert.equal((await api.request('/camo/enable',{hash})).status,200);
  assert.equal((await api.request('/camo/list',{})).status,200);
});

test('workspace commands are independent of textures and cannot request texture pixels',{skip:!native},async()=>{
  await using data=await createTestRun('plugin-command-');
  await using api=await serve(data.path);
  const cmd={point:'workspace.command',permissions:['projects.list','download']};
  assert.equal((await api.request('/install',archive({point:cmd.point}))).status,400);
  assert.equal((await api.request('/install',archive({permissions:cmd.permissions}))).status,400);
  assert.equal((await api.request('/install',archive(cmd))).status,201);
  const {hash}=await (await api.request('/install',archive({id:'demo.cmd',...cmd}))).json();
  assert.equal((await api.request('/demo.cmd/enable',{hash})).status,200);
  assert.equal((await api.request('/demo.cmd/list',{})).status,404);
});

test('corrupt records fail closed and do not prevent other plugins from loading',{skip:!native},async()=>{
  await using data=await createTestRun('plugin-recovery-');
  {
    await using api=await serve(data.path);
    const {hash}=await (await api.request('/install',archive())).json();
    assert.equal((await api.request('/demo.ink/enable',{hash})).status,200);
  }
  const record=path.join(data.path,'plugins-v1','demo.ink.json');
  const original=JSON.parse(await fs.readFile(record,'utf8'));
  await fs.writeFile(record,JSON.stringify({...original,hash:'0'.repeat(64)}));
  await using api=await serve(data.path,true);
  const {plugins,errors}=await (await api.request()).json();
  assert.equal(plugins.some(p=>p.id==='demo.ink'),false);
  assert.ok(plugins.some(p=>p.id==='camo'&&p.enabled));
  assert.equal(errors.length,1);
});

test('a ZIP from a newer host remains removable without losing its saved preference',async()=>{
  await using run=await createTestRun('plugin-downgrade-');
  const bytes=Buffer.from(archive({requires:{minVersion:'500.0.0'}}));
  const {fingerprint}=await import('../plugins/package.mjs');
  const hash=fingerprint(bytes),folder=path.join(run.path,'plugins-v1');
  const record=path.join(folder,spec.id+'.json');
  const saved={hash,zip:bytes.toString('base64'),enabled:true};
  await fs.mkdir(folder);
  await fs.writeFile(record,JSON.stringify(saved));
  const store=registry(run.path,bundledPlugins([]));
  const item=store.list().plugins.find(p=>p.id===spec.id);
  assert.equal(item?.enabled,false);
  assert.match(item.incompatible.join(' '),/500\.0\.0/);
  assert.throws(()=>store.change(spec.id,'enable',hash),{code:'incompatible_plugin'});
  assert.deepEqual(JSON.parse(await fs.readFile(record,'utf8')),saved);
  store.change(spec.id,'uninstall',hash);
  assert.deepEqual(store.list(),{plugins:[],errors:[]});
  const replacement=store.install(Buffer.from(archive()));
  assert.equal(store.change(spec.id,'enable',replacement.hash).enabled,true);
});

test('distribution modules obey host requirements across profile upgrades',async()=>{
  await using run=await createTestRun('plugin-profile-version-');
  const base=pathToFileURL(run.path+path.sep);
  await fs.writeFile(new URL('main.mjs',base),'async function run(){}');
  const open=async minVersion=>{
    await fs.writeFile(new URL('plugin.json',base),JSON.stringify({...spec,requires:{minVersion}}));
    const agent=async()=>{throw Error('adapter requires a newer host');};
    return registry(run.path,bundledPlugins([{id:spec.id,base,agent}]));
  };
  const unavailable=await open('500.0.0');
  const [plugin]=unavailable.list().plugins;
  assert.equal(plugin.enabled,false);
  assert.match(plugin.incompatible.join(' '),/500\.0\.0/);
  assert.throws(()=>unavailable.change(spec.id,'enable',plugin.hash),{code:'incompatible_plugin'});
  const agent=createAgent({data:run.path,store:unavailable});
  try{
    const info=await agent.dispatch({action:'describe',id:spec.id});
    assert.equal(info.executable,false);
    assert.deepEqual(info.commands,[]);
  }finally{await agent.stop();}
  const compatible=await open('0.1.0');
  assert.equal(compatible.get(spec.id).enabled,true);
  compatible.change(spec.id,'disable',compatible.get(spec.id).hash);
  await open('500.0.0');
  assert.equal((await open('0.1.0')).get(spec.id).enabled,false);
});
