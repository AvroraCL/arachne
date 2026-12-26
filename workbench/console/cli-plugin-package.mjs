// Developer-only packaging command. No HTTP route, plugin registration or code execution.
import fs from 'node:fs/promises';
import path from 'node:path';
import {zipSync} from 'three/addons/libs/fflate.module.js';
import {requireCompatible,compatibility} from './plugins/compatibility.mjs';
import {limit as aepLimit,nativePolicy,packDirectory,unpack} from './extension-package.mjs';
import {parsePackage,packageLimit,fingerprint} from './plugins/package.mjs';
import {readBlenderLink} from './plugins/blender/link.mjs';
import {check,protocol,errorInfo,problem} from './plugins/agent/protocol.mjs';

async function file(input,limit){
  const stat=await fs.lstat(input);
  check(stat.isFile()&&stat.size>0&&stat.size<=limit,'应为非空普通文件且不超出大小限制 '+path.basename(input));
  return fs.readFile(input);
}
async function inspect({action,source,output}){
  check(path.isAbsolute(source)&&['pack','validate'].includes(action));
  let bytes,meta,hash,kind,signer;
  if(action==='pack'){
    check((await fs.lstat(source)).isDirectory(),'请选择插件源码目录');
    check(path.isAbsolute(output));
    const files=await fs.readdir(source);
    const aep=files.includes('manifest.json');
    check(!aep||!files.includes('plugin.json'),'请只保留一种插件清单');
    const ext=aep?'.arcplugin':'.zip';
    check(path.extname(output).toLowerCase()===ext,'输出文件扩展名应为 '+ext);
    bytes=aep?Buffer.from(await packDirectory(source)):zipSync({'plugin.json':await file(path.join(source,'plugin.json'),8192),
      'main.mjs':await file(path.join(source,'main.mjs'),packageLimit)},{level:6,mtime:new Date(2000,0,1)});
  }else bytes=await file(source,aepLimit);
  const ref=action==='validate'?readBlenderLink(bytes):undefined;
  if(ref)return {protocol,passed:true,action,kind:'blender-reference',plugin:ref,hash:fingerprint(bytes),
    bytes:bytes.length,code_executed:false};
  if(/^\s*\{/.test(bytes.subarray(0,64).toString())){
    ({manifest:meta,digest:hash,signer}=unpack(bytes.toString('utf8')));
    await nativePolicy({manifest:meta});
    kind='aep';
  }else{
    ({meta,hash}=parsePackage(bytes));
    kind='zip';
  }
  if(action==='validate')requireCompatible(meta);
  if(action==='pack'){
    try{await fs.writeFile(output,bytes,{flag:'wx',flush:true});}
    catch(e){
      if(e.code==='EEXIST')throw problem('already_exists','目标文件已存在',409);
      throw e;
    }
  }
  return {protocol,passed:true,action,kind,plugin:meta,hash,signer,...(meta.requires?{incompatible:compatibility(meta.requires)}:{}),bytes:bytes.length,output,code_executed:false};
}
try{
  let body='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin){body+=chunk;check(body.length<=65536);}
  process.stdout.write(JSON.stringify(await inspect(JSON.parse(body))));
}catch(e){process.stdout.write(JSON.stringify({protocol,passed:false,error:errorInfo(e)}));}
