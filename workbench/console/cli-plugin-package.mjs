// Developer-only packaging command. No HTTP route, plugin registration or code execution.
import fs from 'node:fs/promises';
import path from 'node:path';
import {zipSync} from 'three/addons/libs/fflate.module.js';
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
  let bytes;
  if(action==='pack'){
    check((await fs.lstat(source)).isDirectory(),'请选择插件源码目录');
    check(path.isAbsolute(output)&&path.extname(output).toLowerCase()==='.zip','输出需要 ZIP 文件名');
    bytes=zipSync({'plugin.json':await file(path.join(source,'plugin.json'),8192),
      'main.mjs':await file(path.join(source,'main.mjs'),packageLimit)},{level:6,mtime:new Date(2000,0,1)});
  }else bytes=await file(source,packageLimit);
  const ref=action==='validate'?readBlenderLink(bytes):undefined;
  if(ref)return {protocol,passed:true,action,kind:'blender-reference',plugin:ref,hash:fingerprint(bytes),
    bytes:bytes.length,code_executed:false};
  const {meta,hash}=parsePackage(bytes);
  if(action==='pack'){
    try{await fs.writeFile(output,bytes,{flag:'wx',flush:true});}
    catch(e){
      if(e.code==='EEXIST')throw problem('already_exists','目标文件已存在',409);
      throw e;
    }
  }
  return {protocol,passed:true,action,plugin:meta,hash,bytes:bytes.length,output,code_executed:false};
}
try{
  let body='';
  process.stdin.setEncoding('utf8');
  for await(const chunk of process.stdin){body+=chunk;check(body.length<=65536);}
  process.stdout.write(JSON.stringify(await inspect(JSON.parse(body))));
}catch(e){process.stdout.write(JSON.stringify({protocol,passed:false,error:errorInfo(e)}));}
