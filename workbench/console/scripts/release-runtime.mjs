import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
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
  const browser=path.join(resources,'runtime/browser',windows?'chrome-headless-shell.exe':'chrome-headless-shell');
  const bundledBlender=path.join(resources,'runtime/blender/blender.exe');
  const tool=path.join(consoleRoot,paintToolsName());
  if(!await exists(tool))
    throw Error('内置运行时不完整，请重新解压完整发布包');
  const kernel=path.join(consoleRoot,windows?'arachne_paint.dll':'libarachne_paint.dylib');
  await execute(tool,['check-runtime',kernel,browser],{cwd:consoleRoot,windowsHide:true,timeout:15000,signal}).catch(error=>{
    signal?.throwIfAborted();
    throw Error(error.stderr?.trim()||'无法核验内置运行时，请重新解压完整发布包',{cause:error});
  });
  const aliasesFile=path.join(userRoot,'install-roots.json');
  const previous=await exists(aliasesFile)?(await json(aliasesFile)).roots:[];
  const roots=checkedRootAliases(previous,workspace);
  await write(aliasesFile,{roots});
  const env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_PATH_ALIASES:aliasesFile,
    ARACHNE_PAINT_KERNEL:kernel,ARACHNE_PAINT_TOOLS:tool,ARACHNE_BUILD_ID:build.buildId};
  if(windows&&!env.ARACHNE_BLENDER&&await exists(bundledBlender))env.ARACHNE_BLENDER=bundledBlender;
  for(const name of ['PYTHONPATH','PYTHONHOME','VIRTUAL_ENV','ELECTRON_RUN_AS_NODE'])delete env[name];
  env.ARACHNE_BROWSER=browser;
  const seed=await execute(tool,['install-release-demo',consoleRoot,data],{
    cwd:consoleRoot,windowsHide:true,signal
  }).catch(error=>{
    signal?.throwIfAborted();
    throw Error(error.stderr?.trim()||'无法安装内置示例工程',{cause:error});
  });
  const seedId=JSON.parse(seed.stdout);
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
