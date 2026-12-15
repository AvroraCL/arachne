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
import packages from './extensions-win32-x64.json' with {type:'json'};

const manifest='https://raw.githubusercontent.com/MinatoJT/arachne/69804c423d28eac9ed72b4e6052ac04177f13e7d/workbench/console/plugins/blender/runtime-win32-x64.json';
const resources=lock.version.split('.').slice(0,2).join('.');
const python=path.join(resources,'python/bin/python.exe');
function extensionInfo(id){
  if(!Object.hasOwn(packages,id))return;
  const {sha256,bytes,file,version}=packages[id];
  return {id,version,sha256,bytes,approval_required:true,
    url:'https://extensions.blender.org/download/sha256:'+sha256+'/'+file};
}
const unpackArchive=async(file,root,signal)=>{
  await promisify(execFile)(paintToolsExecutable(),['unpack-release',file,root],{windowsHide:true,timeout:300000,signal});
};
// The official extension endpoint redirects once to its content-addressed ZIP.
// Only the same host, digest and file name from the release lock are valid.
export function extensionRedirect(url,location){
  const match=/^https:\/\/extensions\.blender\.org\/download\/sha256:([a-f0-9]{64})\/([\w.-]+\.zip)$/.exec(url);
  if(!match||typeof location!=='string')return;
  const [,hash,file]=match;
  const expected='/media/files/'+hash.slice(0,2)+'/'+hash+'.zip?filename='+file;
  const origin='https://extensions.blender.org';
  if(location===expected||location===origin+expected)return origin+expected;
}
function get(url,signal){
  return new Promise((resolve,reject)=>{
    const request=https.get(url,{signal,agent:new https.Agent({proxyEnv:process.env,keepAlive:false}),
      headers:{'Accept-Encoding':'identity','User-Agent':'Arachne-Plugin-Manager/2'}},res=>{
      if(res.statusCode!==200){
        res.resume();
        const next=res.statusCode===302&&extensionRedirect(url,res.headers.location);
        if(next)return resolve(get(next,signal));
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
  if(!isDeepStrictEqual(remote,lock)||createHash('sha256').update(JSON.stringify(packages)).digest('hex')!==lock.extensions_sha256)
    throw problem('dependency_manifest','GitHub 清单与本版工作台固定的依赖版本不符',409);
}
async function archive(file,receive,target=lock){
  const hash=createHash('sha256'),handle=await fs.promises.open(file,'wx',0o600);
  let size=0;
  try{
    for await(const chunk of await receive(target.url,AbortSignal.timeout(900000))){
      size+=chunk.length;
      if(size>target.bytes)throw problem('dependency_integrity','组件超过预期大小',409);
      hash.update(chunk);await handle.writeFile(chunk);
    }
    if(size!==target.bytes||hash.digest('hex')!==target.sha256)
      throw problem('dependency_integrity','组件大小或 SHA-256 不匹配',409);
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
  const extensions={root:path.join(root,'extensions-'+lock.version+'-'+lock.extensions_sha256.slice(0,12)),
    modules:Object.values(packages).map(p=>p.module)};
  function pending(id){
    const extra=extensionInfo(id);
    if(!extra||!supported)return;
    const folder=path.join(extensions.root,packages[id].module);
    if(isDirectory(extensions.root)&&isDirectory(folder)&&isFile(path.join(folder,'__init__.py'))&&
      isFile(path.join(folder,'blender_manifest.toml')))return;
    return extra;
  }
  let installing;
  function executable(){
    if(!supported||!isDirectory(destination)||!isFile(metadata))return;
    const entry=path.join(destination,lock.entry);
    try{
      if(isFile(entry)&&fs.statSync(metadata).size<4096&&isDeepStrictEqual(JSON.parse(fs.readFileSync(metadata,'utf8')),lock))
        return entry;
    }catch{}
  }
  async function install(signal,id){
    signal?.throwIfAborted();
    if(!supported)throw problem('runtime_unsupported','该平台暂无托管的 Blender 运行组件',409);
    const extension=pending(id);
    if(executable()&&!extension)return executable();
    if(!executable()&&fs.existsSync(destination))throw problem('dependency_integrity','运行库目录状态异常，请检查已缓存的组件',409);
    const scratch=await fs.promises.mkdtemp(path.join(root,'.install-blender-'));
    const owner=await fs.promises.lstat(scratch,{bigint:true});
    try{
      const fetchPart=(url,timeout)=>receive(url,signal?AbortSignal.any([timeout,signal]):timeout);
      await getLock(fetchPart);
      signal?.throwIfAborted();
      if(!executable())await installRuntime(scratch,fetchPart,signal);
      if(extension){
        const mod=packages[id],folder=path.join(extensions.root,mod.module);
        await fs.promises.mkdir(extensions.root,{recursive:true});
        check(isDirectory(extensions.root)&&!fs.existsSync(folder),'扩展缓存状态异常，请检查已缓存的组件');
        const file=path.join(scratch,'extension.zip'),stage=path.join(scratch,'module');
        await archive(file,fetchPart,extension);
        signal?.throwIfAborted();
        // Official extension ZIPs can use LZMA. Use the verified runtime's isolated
        // Python, never import the addon or use a system Python to unpack it.
        await promisify(execFile)(path.join(destination,python),['-I','-B','-S',
          path.join(import.meta.dirname,'unpack_extension.py'),file,stage,mod.id,mod.version],
          {windowsHide:true,timeout:120000,signal});
        signal?.throwIfAborted();
        await fs.promises.rename(stage,folder);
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
  async function installRuntime(scratch,fetchPart,signal){
    const file=path.join(scratch,'blender.zip'),output=path.join(scratch,'unpacked');
    await archive(file,fetchPart);
    signal?.throwIfAborted();
    await unpack(file,output,signal);
    signal?.throwIfAborted();
    const dir=path.join(output,lock.directory);
    check(isDirectory(dir)&&isFile(path.join(dir,lock.entry))&&isFile(path.join(dir,python))&&
      isDirectory(path.join(dir,resources,'scripts/addons_core')),'运行库缺少必需的程序或脚本');
    await fs.promises.writeFile(path.join(dir,'arachne-runtime.json'),JSON.stringify(lock),{flag:'wx',mode:0o600,flush:true});
    for(let attempt=0;;attempt++){
      signal?.throwIfAborted();
      try{await fs.promises.rename(dir,destination);break;}
      catch(e){
        if(attempt>=16||!['EBUSY','EPERM','EACCES'].includes(e.code)||fs.existsSync(destination))throw e;
        await delay(Math.min(1000,(attempt+1)*100));
      }
    }
  }
  async function ensure(signal,id){
    while(installing)await installing;
    installing=install(signal,id).finally(()=>{installing=undefined;});
    return installing;
  }
  return {executable,ensure,supported,info,extensions,pending,catalog:supported?catalog:[]};
}
