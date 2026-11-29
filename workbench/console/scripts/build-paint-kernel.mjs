import {execFileSync} from 'node:child_process';
import {copyFile,mkdir,rename,rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const workbench=path.resolve(import.meta.dirname,'..');
const nativeSource=path.join(workbench,'native-paint');

export function paintKernelName(platform=process.platform){
  if(platform==='win32')return 'arachne_paint.dll';
  if(platform==='darwin')return 'libarachne_paint.dylib';
  return 'libarachne_paint.so';
}

export async function buildPaintKernel(destination=workbench){
  await mkdir(destination,{recursive:true});
  const library=path.join(destination,paintKernelName());
  const temporary=path.join(destination,'.paint-kernel-'+randomUUID()+path.extname(library));
  const target=path.join(nativeSource,'target');
  const env={...process.env};
  if(env.ARACHNE_RUSTC)env.RUSTC=env.ARACHNE_RUSTC;
  if(process.platform==='darwin')env.MACOSX_DEPLOYMENT_TARGET='14.0';
  try{
    execFileSync('cargo',['build','--locked','--release','--lib','--manifest-path',path.join(nativeSource,'Cargo.toml'),
      '--target-dir',target],{
      stdio:'inherit',windowsHide:true,env
    });
    await copyFile(path.join(target,'release',paintKernelName()),temporary);
    await rename(temporary,library);
  }catch(error){
    if(error.code==='ENOENT'&&error.syscall==='spawnSync cargo')throw Error('找不到 Cargo，请安装 Rust 工具链并将 cargo 加入 PATH',{cause:error});
    throw error;
  }finally{await rm(temporary,{force:true});}
  return library;
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)
  console.log(await buildPaintKernel(process.argv[2]&&path.resolve(process.argv[2])));
