import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {paintToolsExecutable} from './paint-tools.mjs';

const execute=promisify(execFile);

export async function writeRenderPng(scanlinesFile,output,[width,height],depth,space='srgb',{signal}={}){
  signal?.throwIfAborted();
  const {stdout}=await execute(paintToolsExecutable(),
    ['pack-render-png',scanlinesFile,output,String(width),String(height),String(depth),space],
    {signal,windowsHide:true}).catch(error=>{
    signal?.throwIfAborted();
    throw Error(error.stderr?.trim()||'无法封装渲染 PNG',{cause:error});
  });
  const sha256=stdout.trim();
  if(!/^[a-f0-9]{64}$/.test(sha256))throw Error('无法核对渲染 PNG 的文件指纹');
  return sha256;
}

export async function renderPngBytes(scanlinesFile,[width,height],depth,space='srgb',{signal}={}){
  signal?.throwIfAborted();
  const scratch=await mkdtemp(path.join(os.tmpdir(),'arachne-render-png-'));
  try{
    const output=path.join(scratch,'render.png');
    await writeRenderPng(scanlinesFile,output,[width,height],depth,space,{signal});
    return await readFile(output,{signal});
  }finally{
    await rm(scratch,{recursive:true,force:true});
  }
}
