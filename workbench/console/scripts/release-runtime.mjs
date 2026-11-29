import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {spawn,execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {demoProjectId,nativeDemoProjectId} from '../demo-source.mjs';
import {APP_VERSION} from '../public/app-version.mjs';
import {ownerIsRunning,readServiceOwner} from '../service-owner.mjs';
import {checkedRootAliases,desktopUserRoot} from '../release-paths.mjs';
import {paintToolsName} from '../paint-tools.mjs';

const consoleRoot=path.resolve(import.meta.dirname,'..'),workspace=path.resolve(consoleRoot,'../..');
const resources=path.resolve(workspace,'..');
const windows=process.platform==='win32';
const execute=promisify(execFile);
export const userRoot=desktopUserRoot();
const data=path.join(userRoot,'data'),record=path.join(userRoot,'current-server.json');
async function json(file){return JSON.parse(await fs.readFile(file,'utf8'));}
async function write(file,value){await fs.mkdir(path.dirname(file),{recursive:true});const tmp=file+'.'+process.pid+'.tmp';await fs.writeFile(tmp,JSON.stringify(value,null,2)+'\n');await fs.rename(tmp,file);}
async function exists(file){return fs.access(file).then(()=>true,()=>false);}
async function health(url){try{const r=await fetch(url+'/api/health',{signal:AbortSignal.timeout(1000)});return r.ok&&await r.json();}catch{return null;}}
async function portAvailable(port){const socket=net.createServer();try{socket.listen(port,'127.0.0.1');await once(socket,'listening');return true;}catch{return false;}finally{socket.close();}}

async function installNativeDemo(template,target){
  const document=await json(path.join(template,'project.json')),source=document.source;
  const prefix='arachne-package:/workbench/console/.demo-native/';
  const names=['model.glb','base.png','metadata.json','registration.json'];
  const expected=names.map(name=>source?.files?.[prefix+name]);
  if(document.id!==nativeDemoProjectId||source?.format!=='glb'||!expected.every(value=>/^[a-f0-9]{64}$/.test(value)))
    throw Error('内置 GLB 示例登记无效');
  const key=createHash('sha256').update(expected.join('')).digest('hex').slice(0,24);
  const folder=path.join(data,'model-sources','demo-'+key);
  if(!await exists(folder)){
    await fs.mkdir(path.dirname(folder),{recursive:true});
    const staging=await fs.mkdtemp(path.join(path.dirname(folder),'.demo-'));
    try{
      for(const [index,name] of names.entries()){
        const bytes=await fs.readFile(path.join(consoleRoot,'.demo-native',name));
        if(createHash('sha256').update(bytes).digest('hex')!==expected[index])throw Error('内置 GLB 示例校验失败');
        await fs.writeFile(path.join(staging,name),bytes);
      }
      const topology=await fs.readFile(path.join(consoleRoot,'.demo-native/topology.json'));
      if(JSON.parse(topology).modelSha256!==expected[0])throw Error('内置 GLB 示例拓扑校验失败');
      await fs.writeFile(path.join(staging,'topology.json'),topology);
      try{await fs.rename(staging,folder);}
      catch(error){if(!['EEXIST','ENOTEMPTY','EPERM'].includes(error.code)||!await exists(folder))throw error;}
    }finally{await fs.rm(staging,{recursive:true,force:true});}
  }
  document.source={...source,reviewSource:path.join(folder,'model.glb'),baseImage:path.join(folder,'base.png'),
    bundle:path.join(folder,'surface/guides'),cacheRun:path.join(folder,'surface/cache'),
    files:Object.fromEntries(names.map((name,index)=>[path.join(folder,name),expected[index]]))};
  const history=path.join(target,'history.json');
  if(!await exists(history))await write(history,{undo:[],redo:[]});
  await write(path.join(target,'project.json'),document);
}

export async function startRelease({signal}={}){
  signal?.throwIfAborted();
  const build=await json(path.join(resources,'build-info.json'));
  if(build.version!==APP_VERSION||typeof build.buildId!=='string'||!/^[a-f0-9-]{36}$/i.test(build.buildId))throw Error('应用构建标识无效，请重新解压完整发布包');
  await fs.mkdir(data,{recursive:true});
  const owner=readServiceOwner(path.join(data,'server-lock.json'));
  if(ownerIsRunning(owner)){
    const current=await health(owner.url);
    if(!current||current.version!==APP_VERSION||current.buildId!==build.buildId)throw Error('另一个构建正在使用工程目录，请先退出该版本');
    const result={url:owner.url+'/paint.html',version:APP_VERSION,data,owned:false};await write(record,result);return result;
  }
  const python=path.join(resources,windows?'runtime/python/python.exe':'runtime/python/bin/python3.12');
  const site=path.join(resources,windows?'runtime/python/Lib/site-packages':'runtime/python/lib/python3.12/site-packages');
  const browser=path.join(resources,'runtime/browser',windows?'chrome-headless-shell.exe':'chrome-headless-shell');
  const bundledBlender=path.join(resources,'runtime/blender/blender.exe');
  const tool=path.join(consoleRoot,paintToolsName());
  if(!await exists(tool))
    throw Error('内置运行时不完整，请重新解压完整发布包');
  const kernel=path.join(consoleRoot,windows?'arachne_paint.dll':'libarachne_paint.dylib');
  await execute(tool,['check-runtime',kernel,python,path.join(site,'numpy/__init__.py'),path.join(site,'PIL/__init__.py'),
    ...(!windows?[browser]:[])],{cwd:consoleRoot,windowsHide:true,timeout:15000,signal}).catch(error=>{
    signal?.throwIfAborted();
    throw Error(error.stderr?.trim()||'无法核验内置运行时，请重新解压完整发布包',{cause:error});
  });
  const aliasesFile=path.join(userRoot,'install-roots.json');
  const previous=await exists(aliasesFile)?(await json(aliasesFile)).roots:[];
  const roots=checkedRootAliases(previous,workspace);
  await write(aliasesFile,{roots});
  const env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_PATH_ALIASES:aliasesFile,
    ARACHNE_PYTHON:python,ARACHNE_PAINT_KERNEL:kernel,ARACHNE_BUILD_ID:build.buildId,PYTHONNOUSERSITE:'1',PYTHONDONTWRITEBYTECODE:'1'};
  if(windows&&!env.ARACHNE_BLENDER&&await exists(bundledBlender))env.ARACHNE_BLENDER=bundledBlender;
  for(const name of ['PYTHONPATH','PYTHONHOME','VIRTUAL_ENV','ELECTRON_RUN_AS_NODE'])delete env[name];
  if(await exists(browser))env.ARACHNE_BROWSER=browser;
  if(!windows)env.PYTHONHOME=path.dirname(path.dirname(python));
  const seed=path.join(consoleRoot,'seed');
  let seedId;
  for(const id of [nativeDemoProjectId,demoProjectId]){
    const template=path.join(seed,'projects',id);
    if(!await exists(path.join(template,'project.json')))continue;
    seedId??=id;
    const target=path.join(data,'projects',id);
    if(!await exists(path.join(target,'project.json'))){
      if(id===nativeDemoProjectId)await installNativeDemo(template,target);
      else{
        await fs.mkdir(path.dirname(target),{recursive:true});
        await fs.cp(template,target,{recursive:true,errorOnExist:true,force:false});
      }
    }
  }
  if(!seedId)throw Error('示例工程未随应用打包，请重新解压完整发布包');
  if(await exists(path.join(seed,'viewport')))for(const folder of await fs.readdir(path.join(seed,'viewport'))){
    const target=path.join(data,'viewport',folder);if(!await exists(target))await fs.cp(path.join(seed,'viewport',folder),target,{recursive:true});
  }
  signal?.throwIfAborted();
  let port=Number(process.env.ARACHNE_PORT||(windows?18766:8766));
  if(!Number.isInteger(port)||port<1024||port>65505)throw Error('启动端口无效');
  let available=false;
  for(let n=0;n<30;n++,port++)if(await portAvailable(port)){available=true;break;}
  if(!available)throw Error('本机启动端口均被占用，请退出不使用的工作台后重试');
  const url='http://127.0.0.1:'+port;
  await fs.mkdir(path.join(userRoot,'logs'),{recursive:true});const log=await fs.open(path.join(userRoot,'logs',APP_VERSION+'.log'),'a');
  const nodeEnv=process.versions.electron?{...env,ELECTRON_RUN_AS_NODE:'1'}:env;
  const child=spawn(process.execPath,[path.join(consoleRoot,'server.mjs'),'--port',String(port)],{
    cwd:consoleRoot,env:nodeEnv,windowsHide:true,stdio:['ignore',log.fd,log.fd,'ipc']
  });
  let failed=null;child.once('error',error=>failed=error);const exit=once(child,'exit').catch(()=>[]);
  await log.close();
  async function stop(){
    if(child.connected)child.disconnect();
    const timer=setTimeout(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();},10000).unref();
    try{await exit;}finally{clearTimeout(timer);}
  }
  try{
    const end=Date.now()+30000;let current;
    while(Date.now()<end){signal?.throwIfAborted();if(failed)throw failed;if(child.exitCode!==null||child.signalCode!==null)throw Error('本机服务启动失败，请查看日志');current=await health(url);if(current?.version===APP_VERSION&&current?.buildId===build.buildId)break;await delay(100);}
    if(current?.version!==APP_VERSION||current?.buildId!==build.buildId)throw Error('本机服务未在预期时间内启动');
    const result={url:url+'/paint.html?project='+seedId,version:APP_VERSION,data,owned:true,pid:child.pid};await write(record,result);return {...result,stop,exit};
  }catch(error){await stop();throw error;}
}
if(process.argv[1]&&await fs.realpath(process.argv[1]).catch(()=>null)===fileURLToPath(import.meta.url)){
  let result,stopping=false;const controller=new AbortController();
  async function stop(){if(stopping)return;stopping=true;controller.abort();if(result){await result.stop?.();process.exit(0);}}
  process.on('SIGTERM',stop);process.on('SIGINT',stop);
  try{
    result=await startRelease({signal:controller.signal});
    if(stopping){await result.stop?.();process.exit(0);}
    process.stdout.write('ARACHNE_READY '+JSON.stringify({url:result.url,version:result.version,data:result.data,owned:result.owned})+'\n');
    if(result.owned){await result.exit;if(!stopping)process.exitCode=1;}
    else setInterval(()=>{},60000);
  }catch(error){if(!stopping){process.stderr.write(error.message+'\n');process.exitCode=1;}}
}
