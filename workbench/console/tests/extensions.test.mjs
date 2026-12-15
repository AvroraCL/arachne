import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import {createTestRun} from './test-run-directory.mjs';
import {openExtensions} from '../extension-manager.mjs';
import {download,sourceUrl} from '../extension-download.mjs';
import {components,makePackage,nativePolicy,releaseExtensions,stagePackages,unpack} from '../extension-package.mjs';
const root=path.resolve(import.meta.dirname,'..');
const manifest={api:1,id:'demo',version:'1.0.0',permissions:['material.read'],name:'Demo',commands:[{id:'inspect',kind:'inspect',label:'Inspect'}]};

test('AEP rejects bad identities, reserved host methods, undeclared permissions and forged edits',async()=>{
  for(const patch of [{id:'../demo'},{api:2},{permissions:[]},{commands:[{id:'x',label:'host',kind:'host'}]},{executable:'a'}])
    await assert.rejects(nativePolicy({manifest:{...manifest,...patch}}));
  const edit={slot:'Base',id:'x',visible:false};
  await assert.rejects(nativePolicy({manifest,edits:[edit]}));
  const writable={...manifest,permissions:['material.read','material.write']};
  for(const extra of [{op:'remove'},{roughness:2},{color:'blue'}])
    await assert.rejects(nativePolicy({manifest:writable,edits:[{...edit,...extra}]}));
  await assert.rejects(nativePolicy({manifest,command:'inspect',args:{path:'/tmp'}}));
});
test('AEP limits signatures and paths before any code is loaded',async()=>{
  const {privateKey}=generateKeyPairSync('ed25519');
  const raw=await makePackage(manifest,root,[],privateKey);
  assert.equal(unpack(raw).signer.length,64);
  const pkg=JSON.parse(raw);
  assert.throws(()=>unpack(raw.replace('Demo','demo')),/摘要/);
  assert.throws(()=>unpack(JSON.stringify({...pkg,signature:'AA=='})),/签名/);
  await assert.rejects(makePackage(manifest,root,['../package.json']));
  assert.throws(()=>sourceUrl('file:///tmp/x'));
  assert.equal(sourceUrl('github:owner/repo/sample.arcplugin'),'https://github.com/owner/repo/releases/latest/download/sample.arcplugin');
});
test('AEP resumes an interrupted transfer only with the matching entity',async()=>{
  await using run=await createTestRun('extension-transfer-');
  const source='https://example.invalid/demo.arcplugin',signal=new AbortController().signal;
  const partial=async()=>({status:200,headers:new Headers({etag:'"a"'}),body:(async function*(){
    yield Buffer.from('first');throw Error('offline');
  })()});
  await assert.rejects(download(source,run.path,signal,partial),/offline/);
  const resumed=await download(source,run.path,signal,async(url,s,h)=>{
    assert.equal(h.Range,'bytes=5-');assert.equal(h['If-Range'],'"a"');
    return new Response('second',{status:206,headers:{etag:'"a"','content-range':'bytes 5-10/11'}});
  });
  assert.equal(resumed,'firstsecond');
  await assert.rejects(download(source,run.path,signal,partial),/offline/);
  const fresh=await download(source,run.path,signal,async(url,s,h)=>{
    if(h.Range)throw Object.assign(Error('invalid range'),{status:416});
    return new Response('new file');
  });
  assert.equal(fresh,'new file');
});
test('AEP staged grants survive restart, bad upgrades leave the active version untouched',async()=>{
  await using run=await createTestRun('extension-state-');
  const reopen=()=>openExtensions(root,run.path);
  let manager=await reopen();
  const raw=await makePackage(manifest,root,[]);
  await manager.manage({action:'install',package:raw});
  const pending=manager.list().plugins.find(p=>p.id==='demo').pending;
  const grant={action:'approve',id:'demo',token:pending.token};
  await assert.rejects(manager.manage(grant));
  await manager.manage(grant,true);
  manager=await reopen();assert.ok(manager.enabled('demo'));
  await assert.rejects(manager.manage({action:'install',package:raw.replace('Demo','Fail')}));
  await assert.rejects(manager.manage(grant,true));
  assert.equal(manager.get('demo').active.digest,pending.digest);
  await manager.manage({action:'remove',id:'demo'});
  assert.ok(manager.enabled('demo'));
  await manager.manage({action:'remove',id:'demo'},true);
  assert.ok(!(await reopen()).enabled('demo'));
});
test('AEP full and lean staging, independent signed component restore and legacy profiles',async()=>{
  await using run=await createTestRun('extension-stage-');
  const {privateKey}=generateKeyPairSync('ed25519');
  const full=path.join(run.path,'full'),lean=path.join(run.path,'lean');
  for(const dir of [full,lean]){
    await fs.mkdir(path.join(dir,'public'),{recursive:true});
    for(const asset of Object.values(components).flat())await fs.copyFile(path.join(root,'public',asset),path.join(dir,'public',asset));
    await stagePackages(root,dir,{lean:dir===lean,platform:'windows-x64'});
    assert.deepEqual(await fs.readdir(path.join(dir,'public')),[]);
  }
  const bytes=await fs.readFile(path.join(root,'public/composition-studio.mjs'));
  const manager=await openExtensions(full,run.path);
  assert.ok(manager.list().setup);
  assert.equal(manager.list().plugins.some(p=>p.id==='camo'),false);
  assert.equal(manager.camoAdapter,undefined);
  assert.deepEqual((await fs.readdir(path.join(full,'extensions'))).sort(),['agent.arcplugin','catalog.json','video.arcplugin']);
  assert.deepEqual(await manager.moduleFile('composition-studio.mjs'),bytes);
  // A distributor may make all editors opt-in. Preserve explicit grants across
  // restarts and never silently turn the built-in agent on.
  const catalogFile=path.join(full,'extensions/catalog.json');
  const catalog=JSON.parse(await fs.readFile(catalogFile,'utf8'));
  const editors=path.join(run.path,'community');
  await fs.mkdir(editors);
  await fs.writeFile(catalogFile,JSON.stringify({...catalog,
    video:{...catalog.video,enabledByDefault:false},agent:{...catalog.agent,enabledByDefault:true}}));
  const community=await openExtensions(full,editors);
  assert.deepEqual(community.list().plugins.filter(p=>p.enabled),[]);
  await community.manage({action:'enable',id:'video'},true);
  assert.ok((await openExtensions(full,editors)).enabled('video'));
  await fs.writeFile(catalogFile,JSON.stringify(catalog));
  const legacy=path.join(run.path,'legacy');await fs.mkdir(legacy);
  await fs.writeFile(path.join(legacy,'workbench-settings.json'),JSON.stringify({settings:{preferences:{studio:{camo:false}}}}));
  const old=await openExtensions(full,legacy);
  assert.equal(old.list().setup,false);assert.ok(old.enabled('video'));
  assert.equal(old.enabled('camo'),false);
  await manager.manage({action:'setup',ids:[]},true);
  assert.ok(!manager.enabled('video')&&!manager.enabled('camo'));
  assert.equal(old.enabled('agent'),false);
  assert.equal(manager.enabled('agent'),false);
  assert.ok(manager.get('agent').active);
  await assert.rejects(manager.moduleFile('agent-panel.mjs'));
  await assert.rejects(manager.manage({action:'enable',id:'agent'},false));
  await manager.manage({action:'enable',id:'agent'},true);
  assert.ok((await openExtensions(full,run.path)).enabled('agent'));
  assert.deepEqual(await manager.moduleFile('agent-panel.mjs'),await fs.readFile(path.join(root,'public/agent-panel.mjs')));
  await manager.manage({action:'disable',id:'agent'},true);
  await assert.rejects(manager.moduleFile('agent.css'));
  const minimal=await openExtensions(lean,path.join(run.path,'new-store'));
  assert.ok(!minimal.enabled('video'));
  assert.match(minimal.list().plugins.find(p=>p.id==='video').download,/arachne-stable-windows-x64-video\.arcplugin$/);
  const switched=await openExtensions(lean,run.path);
  assert.equal(switched.list().plugins.find(p=>p.id==='video').installed,false);
  assert.deepEqual(await fs.readdir(path.join(lean,'extensions')),['catalog.json']);
  await releaseExtensions(path.join(full,'extensions'),run.path,privateKey,'test');
  const signed=await fs.readFile(path.join(run.path,'test-video.arcplugin'),'utf8');
  await minimal.manage({action:'install',package:signed});
  const p=minimal.list().plugins.find(p=>p.id==='video').pending;
  await minimal.manage({action:'approve',id:'video',token:p.token},true);
  assert.deepEqual(await minimal.moduleFile('composition-studio.mjs'),bytes);
  await minimal.manage({action:'remove',id:'video'},true);
  await assert.rejects(minimal.moduleFile('composition-studio.mjs'));
});
test('retiring a bundled AEP host preserves the remaining registry, approval state and old records',async()=>{
  await using run=await createTestRun('aep-retired-');
  const base=path.join(run.path,'.extensions');
  await fs.mkdir(base);
  const legacy=JSON.parse(await fs.readFile(new URL('../../../examples/camo-translator/plugin/aep.json',import.meta.url)));
  legacy.version='1.0.0';
  const current=await openExtensions(root,run.path);
  const video=current.get('video').active,agent=current.get('agent').active;
  const state={configured:true,sources:[],installed:{
    video:{active:video,enabled:false},agent:{active:agent,enabled:true},
    camo:{active:{manifest:legacy,source:'bundled'},enabled:true}
  },pending:{}};
  const filename=path.join(base,'registry.json');
  await fs.writeFile(filename,JSON.stringify(state));
  const upgraded=await openExtensions(root,run.path);
  assert.equal(upgraded.list().damaged,false);
  assert.equal(upgraded.enabled('agent'),true);
  assert.equal(upgraded.enabled('video'),false);
  assert.equal(upgraded.get('camo'),undefined);
  assert.equal(await fs.readFile(filename,'utf8'),JSON.stringify(state));
  await upgraded.manage({action:'disable',id:'agent'},true);
  const saved=JSON.parse(await fs.readFile(filename));
  assert.deepEqual(saved.retired.camo.installed,state.installed.camo);
  assert.equal((await openExtensions(root,run.path)).list().damaged,false);
});

test('AEP validates built-in arguments and rejects ambiguous batches before preview',async()=>{
  const tint=JSON.parse(await fs.readFile(path.resolve(root,'../../examples/plugins/tint/manifest.json')));
  const args={slot:'Base',layers:['one'],color:'#2277ee'};
  const check=patch=>nativePolicy({manifest:tint,command:'apply',args:{...args,...patch}});
  await check({});
  for(const layers of [[],[''],[1],['one','one'],Array.from({length:129},(_,i)=>String(i))])
    await assert.rejects(check({layers}),/不同图层/);
  const edit={slot:'Base',id:'one',visible:false};
  await assert.rejects(nativePolicy({manifest:tint,edits:[edit,edit]}),/不同的图层/);
  const result=await nativePolicy({manifest:tint,edits:[edit,{...edit,slot:'Other'}]});
  assert.equal(result.operations.length,2);
  delete tint.commands.find(c=>c.kind==='tint').parameters;
  await assert.rejects(nativePolicy({manifest:tint}),/调色命令/);
});

test('AEP preserves unreadable records and never activates grants during recovery',async()=>{
  await using run=await createTestRun('extension-recovery-');
  const base=path.join(run.path,'.extensions');
  const row={enabled:true,active:{manifest,digest:'f'.repeat(64),source:'local'}};
  for(const raw of ['{"installed":', 'null', '{"installed":[]}', JSON.stringify({
    installed:{wrong:row},pending:{},sources:[]
  })]){
    await fs.mkdir(base);
    await fs.writeFile(path.join(base,'registry.json'),raw);
    await fs.writeFile(path.join(base,'preserve'),'original');
    const manager=await openExtensions(root,run.path);
    assert.ok(manager.list().damaged);
    assert.ok(manager.list().plugins.every(p=>!p.enabled));
    await assert.rejects(manager.manage({action:'recover'}));
    await assert.rejects(manager.manage({action:'restore',id:'video'},true));
    assert.equal(await fs.readFile(path.join(base,'registry.json'),'utf8'),raw);
    const {backup}=await manager.manage({action:'recover'},true);
    assert.equal(await fs.readFile(path.join(run.path,backup,'registry.json'),'utf8'),raw);
    assert.equal(await fs.readFile(path.join(run.path,backup,'preserve'),'utf8'),'original');
    assert.equal(manager.list().damaged,false);
    assert.equal((await openExtensions(root,run.path)).get('demo'),undefined);
  }
});

test('AEP rejects stale review actions and repairs matching bytes without changing grants',async()=>{
  await using run=await createTestRun('extension-repair-');
  const manager=await openExtensions(root,run.path);
  const stage=async version=>{
    const raw=await makePackage({...manifest,version},root,[]);
    await manager.manage({action:'install',package:raw});
    const pending=manager.list().plugins.find(p=>p.id==='demo').pending;
    return {raw,...pending};
  };
  const first=await stage('1.0.0'),second=await stage('1.0.1');
  await assert.rejects(manager.manage({action:'reject',id:'demo',token:first.token},true),/已变化/);
  await assert.rejects(manager.manage({action:'approve',id:'demo',token:first.token},true));
  await manager.manage({action:'approve',id:'demo',token:second.token},true);
  await manager.manage({action:'disable',id:'demo'});
  await manager.manage({action:'lock',id:'demo'},true);
  const before=structuredClone(manager.get('demo'));
  const file=path.join(manager.base,'packages',second.digest+'.arcplugin');
  await fs.writeFile(file,second.raw.replace('Demo','Fail'));
  await assert.rejects(manager.manage({action:'enable',id:'demo'}),/摘要/);
  const repair=await manager.manage({action:'install',package:second.raw});
  assert.equal(repair.repaired,true);
  assert.deepEqual(manager.get('demo'),before);
  await manager.bytes(before.active);
  await assert.rejects(manager.manage({action:'install',package:second.raw}),/已安装/);
  await assert.rejects(manager.manage({action:'install',package:first.raw}),/锁定/);
});

test('AEP never treats a truncated range as complete and rejects unsolicited partial responses',async()=>{
  await using run=await createTestRun('extension-length-');
  const dl=fetcher=>download('https://example.invalid/plugin',run.path,new AbortController().signal,fetcher);
  const etag='"a"';
  const response=(text,range)=>new Response(text,{status:206,headers:{etag,'content-range':range}});
  await assert.rejects(dl(async()=>new Response('abc',{headers:{etag,'content-length':'10'}})),/不完整/);
  await assert.rejects(dl(async()=>response('d','bytes 3-9/10')),/不完整/);
  const complete=await dl(async(url,s,h)=>{
    assert.equal(h.Range,'bytes=4-');
    return response('efghij','bytes 4-9/10');
  });
  assert.equal(complete,'abcdefghij');
  await assert.rejects(dl(async()=>response('abc','bytes 0-2/10')),/完整响应/);
  await assert.rejects(dl(async()=>new Response('abc',{headers:{etag,'content-length':'10'}})),/不完整/);
  await assert.rejects(dl(async(url,s,h)=>response('z',h.Range?'bytes 2-2/3':'bytes 0-0/1')),/完整响应/);
  assert.equal(await dl(async()=>new Response('replacement')),'replacement');
});
