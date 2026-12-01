import {existsSync} from 'node:fs';
import path from 'node:path';

export function paintKernelName(platform=process.platform){
  if(platform==='win32')return 'arachne_paint.dll';
  return platform==='darwin'?'libarachne_paint.dylib':'libarachne_paint.so';
}

export const paintToolsName=(platform=process.platform)=>platform==='win32'?'arachne-paint-tools.exe':'arachne-paint-tools';

export function paintToolsPath(){
  const {ARACHNE_PAINT_KERNEL:kernel}=process.env;
  const root=kernel?path.dirname(path.resolve(import.meta.dirname,kernel)):import.meta.dirname;
  return path.join(root,paintToolsName());
}

export function paintToolsExecutable(){
  const file=paintToolsPath();
  if(!existsSync(file))throw Error('缺少 Rust 工作台工具，请从源码重新构建原生组件或更新桌面版');
  return file;
}
