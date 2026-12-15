// No network or subprocess at module load, startup, listing, or registration
// of a non-native plugin. A caller may request only the pinned distribution.
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {paintToolsExecutable} from '../../paint-tools.mjs';
import {problem,check} from '../agent/protocol.mjs';
import lock from './runtime-win32-x64.json' with {type:'json'};
import catalog from './catalog-win32-x64.json' with {type:'json'};

const manifest='https://raw.githubusercontent.com/MinatoJT/arachne/2ee29573df21fc2ccde63613f927c4dfcb39aadb/workbench/console/plugins/blender/runtime-win32-x64.json';
const unpackArchive=async(file,root,signal)=>{
  await promisify(execFile)(paintToolsExecutable(),['unpack-release',file,root],{windowsHide:true,timeout:300000,signal});
};
function get(url,signal){
  return new Promise((resolve,reject)=>{
    const request=https.get(url,{signal,agent:new https.Agent({proxyEnv:process.env,keepAlive:false}),
      headers:{'Accept-Encoding':'identity','User-Agent':'Arachne-Plugin-Manager/2'}},res=>{
      if(res.statusCode!==200){
        res.resume();
        reject(problem('dependency_network','运行库服务器返回 HTTP '+res.statusCode,502,{retryable:true}));
      }else resolve(res);
    });
    request.on('error',reject);
  });
}
async function getLock(receive){
  const chunks=[];
  let size=0;
  for await(const chunk of await receive(manifest,AbortSignal.timeout(30000))){
    size+=chunk.length;
    if(size>4096)throw problem('dependency_manifest','依赖清单超限',409);
    chunks.push(chunk);
  }
  let remote;
  try{remote=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{}
  if(!isDeepStrictEqual(remote,lock))
    throw problem('dependency_manifest','GitHub 清单与本版工作台固定的依赖版本不符',409);
}
async function archive(file,receive){
  const hash=createHash('sha256'),handle=await fs.promises.open(file,'wx',0o600);
  let size=0;
  try{
    for await(const chunk of await receive(lock.url,AbortSignal.timeout(900000))){
      size+=chunk.length;
      if(size>lock.bytes)throw problem('dependency_integrity','运行库超过预期大小',409);
      hash.update(chunk);await handle.writeFile(chunk);
    }
    if(size!==lock.bytes||hash.digest('hex')!==lock.sha256)
      throw problem('dependency_integrity','运行库大小或 SHA-256 不匹配',409);
    await handle.sync();
  }finally{await handle.close();}
}
function isDirectory(p){return fs.lstatSync(p,{throwIfNoEntry:false})?.isDirectory();}
function isFile(p){return fs.lstatSync(p,{throwIfNoEntry:false})?.isFile();}
export function managedBlender({root,platform=process.platform+'-'+process.arch,receive=get,unpack=unpackArchive}){
  const supported=platform===lock.platform;
  const destination=path.join(root,'blender-'+lock.version+'-'+lock.sha256.slice(0,12));
  const metadata=path.join(destination,'arachne-runtime.json');
  const info=supported?{platform,version:lock.version,bytes:lock.bytes,sha256:lock.sha256,
    url:lock.url,manifest,approval_required:true}:undefined;
  let installing;
  function executable(){
    if(!supported||!isDirectory(destination)||!isFile(metadata))return;
    const entry=path.join(destination,lock.entry);
    try{
      if(isFile(entry)&&fs.statSync(metadata).size<4096&&isDeepStrictEqual(JSON.parse(fs.readFileSync(metadata,'utf8')),lock))
        return entry;
    }catch{}
  }
  async function install(signal){
    signal?.throwIfAborted();
    if(!supported)throw problem('runtime_unsupported','该平台暂无托管的 Blender 运行组件',409);
    if(executable())return executable();
    if(fs.existsSync(destination))throw problem('dependency_integrity','运行库目录状态异常，请检查已缓存的组件',409);
    const scratch=await fs.promises.mkdtemp(path.join(root,'.install-blender-'));
    const owner=await fs.promises.lstat(scratch,{bigint:true});
    try{
      const fetchPart=(url,timeout)=>receive(url,signal?AbortSignal.any([timeout,signal]):timeout);
      await getLock(fetchPart);
      signal?.throwIfAborted();
      const file=path.join(scratch,'blender.zip'),output=path.join(scratch,'unpacked');
      await archive(file,fetchPart);
      signal?.throwIfAborted();
      await unpack(file,output,signal);
      signal?.throwIfAborted();
      const dir=path.join(output,lock.directory);
      check(isDirectory(dir)&&isFile(path.join(dir,lock.entry))&&isFile(path.join(dir,'3.2/python/bin/python.exe'))&&
        isDirectory(path.join(dir,'3.2/scripts/addons')),'运行库缺少必需的程序或脚本');
      await fs.promises.writeFile(path.join(dir,'arachne-runtime.json'),JSON.stringify(lock),{flag:'wx',mode:0o600,flush:true});
      for(let attempt=0;;attempt++){
        signal?.throwIfAborted();
        try{await fs.promises.rename(dir,destination);break;}
        catch(e){
          if(attempt>=16||!['EBUSY','EPERM','EACCES'].includes(e.code)||fs.existsSync(destination))throw e;
          await delay(Math.min(1000,(attempt+1)*100));
        }
      }
      return executable();
    }catch(e){
      if(e.status)throw e;
      throw problem('dependency_unavailable','运行组件安装失败 '+(e.code||e.name),502,{retryable:true});
    }finally{
      const current=await fs.promises.lstat(scratch,{bigint:true}).catch(()=>null);
      if(current?.isDirectory()&&current.ino===owner.ino&&current.dev===owner.dev)
        await fs.promises.rm(scratch,{recursive:true,force:true,maxRetries:6,retryDelay:300});
    }
  }
  function ensure(signal){
    installing??=install(signal).finally(()=>{installing=undefined;});
    return installing;
  }
  return {executable,ensure,supported,info,catalog:supported?catalog:[]};
}
