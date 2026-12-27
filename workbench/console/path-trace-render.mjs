import {renderBands} from './public/render-bands.mjs';
import path from 'node:path';
import {capacity} from './public/uv-selection-geometry.mjs';
import fs from 'node:fs/promises';
import {scratchRoot} from './workbench-scratch.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {hardwareRenderArgs,launchRenderBrowser} from './render-browser.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {openRenderInputs} from './path-trace-inputs.mjs';
import {openRenderPreview} from './render-preview.mjs';
import {textureLabel} from './public/paint-channels.mjs';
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

function imageFailure(input,route,reason){
  let label='渲染贴图';
  for(const [name,maps] of [[input.material,input.maps],...Object.entries(input.textureSets??{})]){
    const channel=Object.keys(maps??{}).find(key=>maps[key]===route);
    if(channel){label='材质「'+name+'」的'+textureLabel(channel)+'贴图';break;}
  }
  for(const [name,source] of Object.entries(input.sourceMaterials??{})){
    if(source.mark&&route==='/input/mark-'+source.mark.coverage+'.png'){
      label='材质「'+name+'」的标记蒙版';break;
    }
  }
  return Error(label+'加载失败：'+reason+'（'+path.posix.basename(route)+'）');
}

export async function renderPathTrace(input,files,options){
  try{return await renderAttempt(input,files,options);}
  catch(error){
    options.signal?.throwIfAborted();
    if(input.settings.device!=='auto'||!/图形设备连接中断|Error creating WebGL context|浮点颜色缓冲/.test(error.message))throw error;
    options.onFallback?.();
    return renderAttempt({...input,settings:{...input.settings,device:'cpu'}},files,options);
  }
}

// Only completed samples and stage transitions are progress. A live but
// stalled renderer must still release its device and temporary files.
export function renderWatchdog(expire,delay=30*60*1000){
  let last=0,timer,closed=false;
  function stage(){
    if(closed)return;
    clearTimeout(timer);
    timer=setTimeout(()=>{closed=true;expire();},delay);
  }
  stage();
  return {
    sample(n){if(n>last){last=n;stage();}},
    stage,
    stop(){closed=true;clearTimeout(timer);}
  };
}

async function renderAttempt(input,files,{glassMaps,signal,onSample,onDenoise,registerBrowser,pngFile,exrFile,memoryMiB:budget,previewJob}){
  // A worker may be assigned only part of host memory. Never raise the host limit.
  const memoryMiB=Number.isSafeInteger(budget)&&budget>0
    ?Math.min(budget,capacity.memoryMiB):capacity.memoryMiB;
  signal?.throwIfAborted();
  let inputs,browser,closing,timeout,preview,expired=false;
  const closeBrowser=()=>closing??=browser?.close().catch(()=>{});
  const onAbort=()=>void closeBrowser();
  try{
    const {width,height,bitDepth,pngSpace,exrSpace,fileFormat,oidn,device}=input.settings;
    const cpu=device==='cpu';
    inputs=await openRenderInputs(files,{signal,oidn:oidn?{width,height:renderBands(input.settings,input.region)[0].size,cpu}:undefined});
    browser=await launchRenderBrowser({
      ...(process.env.ARACHNE_BROWSER?{executablePath:process.env.ARACHNE_BROWSER}:{}),
      args:cpu?['--enable-unsafe-swiftshader','--use-angle=swiftshader']:
        [...hardwareRenderArgs(),'--enable-unsafe-swiftshader']
    });
    registerBrowser?.(browser);
    signal?.addEventListener('abort',onAbort,{once:true});
    timeout=renderWatchdog(()=>{expired=true;void closeBrowser();});
    signal?.throwIfAborted();
    const {origin,headers:inputHeaders}=inputs;
    const page=await browser.newPage({serviceWorkers:'block'});
    if(previewJob)preview=openRenderPreview(previewJob.project,previewJob.id);
    // Three.js rejects failed image loads with a DOM Event. Keep network
    // details by URL so a cancelled sibling cannot mask the failing texture.
    const failures=new Map();
    page.on('response',response=>{
      if(response.status()<400)return;
      const status=response.status(),url=new URL(response.url());
      if(url.origin!==origin||!url.pathname.startsWith('/input/'))return;
      const detail=status===404?'文件未找到':status===500?'无法读取文件':'请求失败';
      failures.set(url.pathname,detail+' HTTP '+status);
    });
    page.on('requestfailed',request=>{
      const url=new URL(request.url());
      if(url.origin!==origin||!url.pathname.startsWith('/input/')||failures.has(url.pathname))return;
      failures.set(url.pathname,'传输失败 '+(request.failure()?.errorText??''));
    });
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
      if(preview&&name==='/render-preview'&&route.request().method()==='POST'){
        const value=name=>Number(url.searchParams.get(name));
        preview.publish(value('sample'),route.request().postDataBuffer(),value('band'),value('bands'));
        return route.fulfill({status:204});
      }
      if(name==='/')return route.fulfill({contentType:'text/html',body:
        '<!doctype html><meta charset="utf-8"><script type="importmap">'+JSON.stringify(importMap)+'</script>'});
      if(oidn&&name==='/denoise-oidn'&&!url.search&&route.request().method()==='POST'){
        timeout.stage();
        onDenoise?.();
        return route.continue({headers:{...route.request().headers(),...inputHeaders}});
      }
      if(glassMaps?.has(name)&&!url.search)return route.fulfill({body:glassMaps.get(name),contentType:'application/octet-stream'});
      if(Object.hasOwn(files,name)&&!url.search)return route.continue({
        headers:{...route.request().headers(),...inputHeaders}
      });
      if(name==='/image-move-kernel.wasm'||name==='/uv-selection-kernel.wasm')
        return route.fulfill({path:path.join(root,'public',name.slice(1)),contentType:'application/wasm',headers:{'X-Arachne-Memory-MiB':String(memoryMiB)}});
      if(/^\/[\w-]+\.mjs$/.test(name))return route.fulfill({path:path.join(root,'public',name.slice(1)),contentType:'text/javascript'});
      if(/^\/vendor\/three\/(?:build|examples\/jsm)(?:\/[\w.-]+)+\.js$/.test(name)||
        /^\/vendor\/(?:three-gpu-pathtracer|three-mesh-bvh)\/build\/index\.module\.js$/.test(name))
        return route.fulfill({path:path.join(root,'node_modules',name.slice('/vendor/'.length)),contentType:'text/javascript'});
      return route.abort();
    });
    await page.exposeFunction('reportRenderSample',async (n,finishBand)=>{
      timeout.sample(n);await onSample?.(n);
      return preview?.wanted(finishBand)??false;
    });
    // A fixed blue-noise sequence only for repeatable CPU regression images.
    if(cpu&&process.env.ARACHNE_REGRESSION_RENDER==='1')await page.addInitScript(()=>{
      let state=0x41c6ce57;
      Math.random=()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296);
    });
    await page.goto(origin);
    const exr=fileFormat==='OPEN_EXR';
    const waitForDownload=name=>page.waitForEvent('download',{
      predicate:file=>file.suggestedFilename()===name,timeout:0
    });
    const pngDownload=waitForDownload('render-scanlines.zlib');
    const exrDownload=exr?waitForDownload('render.exr'):null;
    const auxiliary=exr&&input.settings.multilayer?waitForDownload('geometry.bin'):null;
    const render=page.evaluate(async config=>{
      const {renderImage}=await import('/path-trace-image.mjs');
      try{return await renderImage(config);}
      catch(error){
        if(!(error instanceof Event&&error.target instanceof HTMLImageElement))throw error;
        const url=new URL(error.target.currentSrc||error.target.src);
        if(url.origin!==location.origin||!url.pathname.startsWith('/input/'))throw Error('渲染图像解码失败');
        return {failedImage:url.pathname};
      }
    },input).then(result=>{
      if(result.failedImage){
        const route=result.failedImage;
        const reason=Object.hasOwn(files,route)?failures.get(route)??'无法解码图像，请检查贴图文件':'贴图未登记';
        throw imageFailure(input,route,reason);
      }
      return result;
    });
    const [result,png,linear,passes]=await Promise.race([fault.promise,Promise.all([render,pngDownload,exrDownload,auxiliary])]);
    signal?.throwIfAborted();
    timeout.stop();
    const scratch=pngFile?null:await fs.mkdtemp(path.join(scratchRoot(),'arachne-render-png-'));
    try{
      const output=pngFile??path.join(scratch,'render.png');
      const source=await linear?.path();
      const destination=exrFile??(passes?path.join(path.dirname(output),'multilayer.exr'):undefined);
      const request={scanlines:await png.path(),png:output,resolution:input.region?.output??[width,height],
        bitDepth,pngSpace,linear:source?{file:source,output:destination,colorSpace:exrSpace,passes:await passes?.path()}:undefined};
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
        else result.exr=await fs.readFile(destination??source,{signal});
      }
    }finally{
      if(scratch)await fs.rm(scratch,{recursive:true,force:true});
    }
    return result;
  }catch(error){
    signal?.throwIfAborted();
    if(expired)throw Error('路径追踪连续 30 分钟没有进展，请检查图形设备或降低分辨率后重试');
    throw error;
  }finally{
    timeout?.stop();
    preview?.close();
    signal?.removeEventListener('abort',onAbort);
    await Promise.all([closeBrowser(),inputs?.close()]);
    registerBrowser?.(null);
  }
}
