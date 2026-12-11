import {existsSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {APP_VERSION} from './public/app-version.mjs';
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

export function checkWorkbenchRuntime(){
  const tool=paintToolsExecutable();
  const library=process.env.ARACHNE_PAINT_KERNEL
    ?path.resolve(import.meta.dirname,process.env.ARACHNE_PAINT_KERNEL)
    :path.join(path.dirname(tool),paintKernelName());
  const check=spawnSync(tool,['workbench-version',library],{encoding:'utf8',windowsHide:true,timeout:10000});
  let result;
  if(check.status===0){
    try{result=JSON.parse(check.stdout);}catch{}
  }
  if(result?.version!==APP_VERSION||result.api!==1){
    const reason=check.error?.message||check.stderr?.trim().split('\n').at(-1);
    const detail=result?.version?'Rust '+result.version+'，接口 '+result.api:
      reason?.includes('绘制库')?reason:'无法核对 Rust 组件版本';
    throw Error(`Web ${APP_VERSION} 与本机原生组件不匹配（${detail}）。请更新完整安装包，或在源码根目录运行 cargo run --locked --manifest-path workbench/console/native-paint/build-tools/Cargo.toml -- native`);
  }
  return result;
}
