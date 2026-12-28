import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {callPathKernel,dataDirectory,checkedRootAliases,desktopUserRoot} from '../release-paths.mjs';
import {portableSource,resolveSource,workspaceRoot} from '../workspace-paths.mjs';
import {checkWorkbenchRuntime,paintKernelName,paintToolsPath} from '../paint-tools.mjs';
import {createFileFingerprint} from '../file-fingerprint.mjs';
import {APP_VERSION,PACKAGE_VERSION,RELEASE_TAG} from '../public/app-version.mjs';

test('source CLI uses the adjacent workbench store from any cwd and respects overrides',t=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'Arachne 源码-'));
  t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
  const root=fs.realpathSync(tmp),consoleDir=path.join(root,'console');
  const exe=process.platform==='win32'?'arachne.exe':'arachne';
  const bin=path.join(consoleDir,exe),profile=path.join(root,'profile');
  fs.mkdirSync(path.join(consoleDir,'native-paint','cli'),{recursive:true});
  fs.copyFileSync(path.join(path.dirname(paintToolsPath()),exe),bin);
  fs.writeFileSync(path.join(consoleDir,'server.mjs'),'');
  fs.writeFileSync(path.join(consoleDir,'native-paint','cli','Cargo.toml'),'');
  const cliData=(overrides={},args=[])=>{
    const env={...process.env};
    for(const key of ['ARACHNE_DATA_DIR','ARACHNE_USER_DATA_DIR'])delete env[key];
    const result=spawnSync(bin,['project','list','--json',...args],
      {cwd:root,encoding:'utf8',env:{...env,...overrides}});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout).dataDir;
  };
  assert.equal(cliData(),dataDirectory(consoleDir,{}));
  assert.equal(cliData({ARACHNE_USER_DATA_DIR:profile}),path.join(profile,'data'));
  const env={ARACHNE_USER_DATA_DIR:profile,ARACHNE_DATA_DIR:path.join(root,'custom')};
  assert.equal(cliData(env),env.ARACHNE_DATA_DIR);
  assert.equal(cliData(env,['--data-dir',profile]),profile);
});

test('Linux desktop and CLI agree on XDG paths and explicit profile overrides',{skip:process.platform!=='linux'},t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'Arachne 数据-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const bin=path.join(root,'arachne-cli');
  fs.copyFileSync(path.join(path.dirname(paintToolsPath()),'arachne'),bin);
  const custom=path.join(root,'profile'),fallback=path.join(os.homedir(),'.local/share/arachne');
  const cliData=(env,args=[])=>{
    const result=spawnSync(bin,['project','list','--json',...args],{encoding:'utf8',env:{...env,HOME:root}});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout).dataDir;
  };
  for(const [env,expected] of [
    [{},fallback],
    [{XDG_DATA_HOME:'relative'},fallback],
    [{XDG_DATA_HOME:root},path.join(root,'arachne')],
    [{XDG_DATA_HOME:root,ARACHNE_USER_DATA_DIR:custom},custom]
  ]){
    assert.equal(desktopUserRoot(env),expected);
    const cliRoot=expected===fallback?path.join(root,'.local/share/arachne'):expected;
    assert.equal(cliData(env),path.join(cliRoot,'data'));
  }
  const env={XDG_DATA_HOME:root,ARACHNE_USER_DATA_DIR:custom,ARACHNE_DATA_DIR:path.join(root,'old')};
  assert.equal(cliData(env),env.ARACHNE_DATA_DIR);
  const explicit=path.join(root,'specified');
  assert.equal(cliData(env,['--data-dir',explicit]),explicit);
  assert.deepEqual(fs.readdirSync(root),['arachne-cli']);
});

test('native runtime preflight loads the drawing library and diagnoses missing or damaged components',{
  skip:!fs.existsSync(paintToolsPath())&&'build the Rust workbench tools'
},t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'阿拉克涅 运行时-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const tool=paintToolsPath(),kernel=path.join(path.dirname(tool),paintKernelName());
  const check=(library,...required)=>spawnSync(tool,['check-runtime',library,...required],{encoding:'utf8',windowsHide:true});
  const valid=check(kernel);
  assert.equal(valid.status,0,valid.stderr);
  assert.deepEqual(checkWorkbenchRuntime(),{api:2,version:APP_VERSION});
  assert.equal(spawnSync(tool,['--version'],{encoding:'utf8'}).stdout.trim(),'arachne-paint-tools '+APP_VERSION);
  const missingRuntime=check(kernel,path.join(dir,'缺少的 组件'));
  assert.equal(missingRuntime.status,1);
  assert.match(missingRuntime.stderr,/内置运行时不完整.*缺少的 组件/);
  const absent=check(path.join(dir,paintKernelName()));
  assert.equal(absent.status,1);
  assert.match(absent.stderr,/找不到内置绘制库/);
  const damaged=path.join(dir,paintKernelName());
  fs.writeFileSync(damaged,'incomplete native component');
  const invalid=check(damaged);
  assert.equal(invalid.status,1);
  assert.match(invalid.stderr,/内置绘制库无法加载/);
});

test('worker fingerprints follow replacement even when size and mtime are unchanged',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-fingerprint-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'tool'),next=path.join(dir,'tool.next');
  let reads=0;
  const fingerprint=createFileFingerprint(path=>{reads++;return fs.readFileSync(path,'utf8');});
  assert.equal(fingerprint(file),null);
  fs.writeFileSync(file,'v1');fs.utimesSync(file,100,100);
  assert.equal(fingerprint(file),'v1');
  assert.equal(fingerprint(file),'v1');
  assert.equal(reads,1);
  fs.writeFileSync(next,'v2');fs.utimesSync(next,100,100);
  fs.renameSync(next,file);
  assert.equal(fingerprint(file),'v2');
  assert.equal(reads,2);
  const racing=createFileFingerprint(path=>{fs.writeFileSync(path,'updated');return 'v2';});
  assert.throws(()=>racing(file),/文件已变化/);
  fs.unlinkSync(file);
  assert.equal(fingerprint(file),null);
});

test('release version agrees across display, package and lockfile',()=>{
  const pkg=JSON.parse(fs.readFileSync(new URL('../package.json',import.meta.url))),lock=JSON.parse(fs.readFileSync(new URL('../package-lock.json',import.meta.url)));
  assert.equal(pkg.version,PACKAGE_VERSION);assert.equal(lock.version,PACKAGE_VERSION);assert.equal(lock.packages[''].version,PACKAGE_VERSION);assert.equal(RELEASE_TAG,'v'+APP_VERSION);
  for(const file of ['../../../package.json','../release-support/windows/app.json']){
    assert.equal(JSON.parse(fs.readFileSync(new URL(file,import.meta.url))).version,PACKAGE_VERSION,file);
  }
  for(const file of ['../native-paint/cli/Cargo.toml','../native-paint/Cargo.lock']){
    const source=fs.readFileSync(new URL(file,import.meta.url),'utf8');
    const cli=/^name = "arachne-cli"\r?\nversion = "([^"]+)"/m.exec(source);
    assert.equal(cli?.[1],PACKAGE_VERSION,file);
  }
});
test('external release data requires explicit absolute opt-in without weakening development guard',()=>{
  const root=path.parse(process.cwd()).root,program=path.join(root,'app','console'),projects=path.join(root,'users','项目 资料');
  assert.equal(dataDirectory(program,{}),path.join(program,'data'));
  assert.throws(()=>dataDirectory(program,{ARACHNE_DATA_DIR:projects}));
  assert.throws(()=>dataDirectory(program,{ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_DATA_DIR:'relative'}));
  for(const dir of [root,path.dirname(program),program])assert.throws(()=>dataDirectory(program,{ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_DATA_DIR:dir}));
  assert.equal(dataDirectory(program,{ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_DATA_DIR:projects}),projects);
});
test('saved install aliases are bounded absolute non-root paths',()=>{
  const root=path.parse(process.cwd()).root,alias=path.join(root,'Applications','阿拉克涅.app');
  assert.deepEqual(checkedRootAliases([alias,root,null,12,'relative']),[alias]);
  assert.throws(()=>checkedRootAliases({}));assert.throws(()=>checkedRootAliases(Array(33).fill('/app')));
  const current=path.join(alias,'current');
  const previous=Array.from({length:32},(_,i)=>path.join(alias,String(i)));
  assert.deepEqual(checkedRootAliases(previous,current),[...previous.slice(1),current]);
});

test('saving package references twice preserves model and file digests, including older doubled references',()=>{
  const suffix='workbench/console/中文 工程/model.glb';
  const packagePath='arachne-package:/'+suffix;
  const absolute=path.join(workspaceRoot,suffix);
  const doubled='arachne-package:/workbench/console/'+packagePath;
  const original={format:'glb',reviewSource:absolute,files:{[absolute]:'content hash'},material:'镁灰外壳'};
  const stored=portableSource(original);
  assert.deepEqual(stored,{...original,reviewSource:packagePath,files:{[packagePath]:'content hash'}});
  assert.deepEqual(portableSource(stored),stored);
  assert.deepEqual(resolveSource(stored),original);
  const prior={...stored,reviewSource:doubled,files:{[doubled]:'content hash'}};
  assert.deepEqual(resolveSource(prior),original);
  assert.deepEqual(portableSource(prior),stored);
  assert.throws(()=>resolveSource({reviewSource:'arachne-package:/../outside.glb'}),/越出工作区/);
});

test('Windows path mapping restores mixed-case aliases and rejects workspace ancestors',()=>{
  const layout={
    windows:true,workspace:'D:/新 版本/Workspace',cwd:'D:/新 版本/Workspace/Console',
    roots:['C:/旧版本/Workspace','D:/新 版本/Workspace'],files:{'C:/Old/File.bin':'Assets/缓存.bin'}
  };
  const map=(operation,value)=>callPathKernel(operation,[layout,value],'invalid source path');
  const model='C:/旧版本/WorkSpace/Assets/模型.glb',file='C:/Old/File.bin';
  const resolved=map(0,{reviewSource:model,files:{[model]:'a',[file]:'b'}});
  const current=path.win32.join(layout.workspace,'Assets/模型.glb');
  const cache=path.win32.join(layout.workspace,'Assets/缓存.bin');
  assert.deepEqual(resolved,{reviewSource:current,files:{[current]:'a',[cache]:'b'}});
  const canonical='arachne-package:/Assets/模型.glb';
  assert.deepEqual(map(1,resolved),{reviewSource:canonical,files:{[canonical]:'a','arachne-package:/Assets/缓存.bin':'b'}});
  assert.deepEqual(map(0,{reviewSource:'C:/旧版本/Workspace-Other/模型.glb'}),{reviewSource:'C:/旧版本/Workspace-Other/模型.glb'});
  assert.throws(()=>map(0,{reviewSource:'arachne-package:/D:/outside.glb'}),/invalid source path/);
  assert.match(callPathKernel(2,[true,'D:/App/Console','d:/app',true,true],'invalid path'),/覆盖程序/);
  assert.equal(callPathKernel(2,[true,'D:/App/Console','D:/App/Console/data',false,false],'invalid path'),null);
  assert.deepEqual(callPathKernel(3,[true,['D:/','//server/share/','D:/App','//server/share/Arachne'],null],'invalid aliases'),
    ['D:/App','//server/share/Arachne']);
});

test('historical projection plans preserve Windows registration paths and share the retained source',()=>{
  const reviewSource='D:/工作区/模型 源稿/model.glb';
  const old='a'.repeat(64),current='b'.repeat(64),edited='c'.repeat(64);
  const history=path.win32.join(path.win32.dirname(reviewSource),'history',old);
  const file=name=>path.win32.join(history,name);
  const files=Object.fromEntries(['model.glb','base.png','metadata.json','registration.json'].map(name=>[file(name),old]));
  const source={format:'glb',reviewSource,files:{[reviewSource]:current,...files},material:'外壳',history:[old]};
  const plan=(source,bindings)=>callPathKernel(4,[true,source,bindings],'invalid source path');
  assert.deepEqual(plan(source,[['original',null],[current,null],[old,null],[edited,old]]),[
    [[current,null],[old,old],[edited,old]],
    {[old]:{format:'glb',reviewSource:file('model.glb'),files,material:'外壳',
      baseImage:file('base.png'),cacheRun:file('surface/cache'),bundle:file('surface/guides')}}
  ]);
  delete source.files[file('registration.json')];
  assert.match(plan(source,[[old,null]]).error,/历史 GLB/);
});
