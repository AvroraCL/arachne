import path from 'node:path';
import fs from 'node:fs/promises';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {chromium} from 'playwright-core';
import {paintToolsExecutable} from './paint-tools.mjs';
import {openRenderInputs} from './path-trace-inputs.mjs';
export {pathTraceOptions} from './render-options.mjs';

const run=promisify(execFile);
const root=import.meta.dirname;
const importMap={imports:{
  three:'/vendor/three/build/three.module.js',
  'three/addons/':'/vendor/three/examples/jsm/',
  'three/examples/jsm/':'/vendor/three/examples/jsm/',
  'three-gpu-pathtracer':'/vendor/three-gpu-pathtracer/build/index.module.js',
  'three-mesh-bvh':'/vendor/three-mesh-bvh/build/index.module.js'
}};

export async function renderPathTrace(input,files,options){
  try{return await renderAttempt(input,files,options);}
  catch(error){
    options.signal?.throwIfAborted();
    if(input.settings.device!=='auto'||!/图形设备连接中断|Error creating WebGL context|浮点颜色缓冲/.test(error.message))throw error;
    options.onFallback?.();
    return renderAttempt({...input,settings:{...input.settings,device:'cpu'}},files,options);
  }
}

async function renderAttempt(input,files,{signal,onSample,onDenoise,registerBrowser,pngFile,exrFile}){
  signal?.throwIfAborted();
  let inputs,browser,closing,timeout,expired=false;
  const closeBrowser=()=>closing??=browser?.close().catch(()=>{});
  const onAbort=()=>void closeBrowser();
  try{
    const {width,height,bitDepth,pngSpace,exrSpace,fileFormat,oidn,device}=input.settings;
    const cpu=device==='cpu';
    inputs=await openRenderInputs(files,{signal,oidn:oidn?{width,height,cpu}:undefined});
    browser=await chromium.launch({
      ...(process.env.ARACHNE_BROWSER?{executablePath:process.env.ARACHNE_BROWSER}:{}),
      args:cpu?['--enable-unsafe-swiftshader','--use-angle=swiftshader']:
        ['--enable-gpu','--enable-unsafe-swiftshader',...(process.platform==='darwin'?['--use-angle=metal']:[])]
    });
    registerBrowser?.(browser);
    signal?.addEventListener('abort',onAbort,{once:true});
    timeout=setTimeout(()=>{expired=true;void closeBrowser();},30*60*1000);
    signal?.throwIfAborted();
    const {origin,headers:inputHeaders}=inputs;
    const page=await browser.newPage({serviceWorkers:'block'});
    const fault=Promise.withResolvers();
    page.on('console',message=>{
      if(message.type()==='error'&&message.text().includes('Shader Error'))
        fault.reject(Error(message.text()));
    });
    // The worker can only read the verified inputs and local modules for this job.
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin)return route.abort();
      const name=url.pathname;
      if(name==='/')return route.fulfill({contentType:'text/html',body:
        '<!doctype html><meta charset="utf-8"><script type="importmap">'+JSON.stringify(importMap)+'</script>'});
      if(oidn&&name==='/denoise-oidn'&&!url.search&&route.request().method()==='POST'){
        onDenoise?.();
        return route.continue({headers:{...route.request().headers(),...inputHeaders}});
      }
      if(Object.hasOwn(files,name)&&!url.search)return route.continue({
        headers:{...route.request().headers(),...inputHeaders}
      });
      if(name==='/image-move-kernel.wasm'||name==='/uv-selection-kernel.wasm')
        return route.fulfill({path:path.join(root,'public',name.slice(1)),contentType:'application/wasm'});
      if(/^\/[\w-]+\.mjs$/.test(name))return route.fulfill({path:path.join(root,'public',name.slice(1)),contentType:'text/javascript'});
      if(/^\/vendor\/three\/(?:build|examples\/jsm)(?:\/[\w.-]+)+\.js$/.test(name)||
        /^\/vendor\/(?:three-gpu-pathtracer|three-mesh-bvh)\/build\/index\.module\.js$/.test(name))
        return route.fulfill({path:path.join(root,'node_modules',name.slice('/vendor/'.length)),contentType:'text/javascript'});
      return route.abort();
    });
    await page.exposeFunction('reportRenderSample',onSample);
    await page.goto(origin);
    const exr=fileFormat==='OPEN_EXR';
    const waitForDownload=name=>page.waitForEvent('download',{
      predicate:file=>file.suggestedFilename()===name,timeout:0
    });
    const pngDownload=waitForDownload('render-scanlines.zlib');
    const exrDownload=exr?waitForDownload('render.exr'):null;
    const render=page.evaluate(async config=>{
      const {renderImage}=await import('/path-trace-image.mjs');
      return renderImage(config);
    },input);
    const [result,png,linear]=await Promise.race([fault.promise,Promise.all([render,pngDownload,exrDownload])]);
    signal?.throwIfAborted();
    const scratch=pngFile?null:await fs.mkdtemp(path.join(os.tmpdir(),'arachne-render-png-'));
    try{
      const output=pngFile??path.join(scratch,'render.png');
      const source=await linear?.path();
      const request={scanlines:await png.path(),png:output,resolution:input.region?.output??[width,height],
        bitDepth,pngSpace,linear:source?{file:source,output:exrFile,colorSpace:exrSpace}:undefined};
      signal?.throwIfAborted();
      const {stdout}=await run(paintToolsExecutable(),['pack-path-trace-artifacts',JSON.stringify(request)],
        {signal,windowsHide:true}).catch(error=>{
        signal?.throwIfAborted();
        throw Error(error.stderr?.trim()||'无法交付路径追踪输出',{cause:error});
      });
      const artifacts=JSON.parse(stdout);
      if(pngFile)result.stagedPng={sha256:artifacts.png.sha256,header:Buffer.from(artifacts.png.header)};
      else result.png=await fs.readFile(output,{signal});
      if(source){
        if(exrFile)result.exrSha256=artifacts.exrSha256;
        else result.exr=await fs.readFile(source,{signal});
      }
    }finally{
      if(scratch)await fs.rm(scratch,{recursive:true,force:true});
    }
    return result;
  }catch(error){
    signal?.throwIfAborted();
    if(expired)throw Error('路径追踪超过 30 分钟，请降低分辨率或采样数后重试');
    throw error;
  }finally{
    clearTimeout(timeout);
    signal?.removeEventListener('abort',onAbort);
    await Promise.all([closeBrowser(),inputs?.close()]);
    registerBrowser?.(null);
  }
}
