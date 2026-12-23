// Never import ZIP code into Node. The CLI uses the same isolated, CSP-bound
// browser Worker, PNG gate, filename rules and deadline as a manual click.
import fs from 'node:fs/promises';
import path from 'node:path';
import {launchRenderBrowser} from '../../render-browser.mjs';
import {check,problem} from './protocol.mjs';
import {validPath} from './storage.mjs';
import {pluginRuntime} from '../runtime.mjs';

export async function runWorker({origin,plugin,input,command,projects,output,signal,onProgress}){
  signal.throwIfAborted();
  const {browser:executablePath,desktop}=pluginRuntime();
  // Development/CI may install only the headless shell. Playwright resolves
  // it at launch. Packaged builds must still use their own browser.
  if(desktop&&!executablePath)
    throw problem('runtime_missing','缺少工作台渲染组件',409);
  const browser=await launchRenderBrowser({executablePath,timeout:30000});
  const abort=()=>{void browser.close().catch(()=>{});};
  signal.addEventListener('abort',abort,{once:true});
  try{
    signal.throwIfAborted();
    const page=await browser.newPage({serviceWorkers:'block',acceptDownloads:false});
    const url=origin+'/__plugin_runtime__';
    await page.route('**/*',route=>{
      const target=route.request().url();
      if(target===url)return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Plugin</title>'});
      if(!target.startsWith(origin+'/'))return route.abort();
      return route.continue();
    });
    await page.goto(url);
    onProgress({phase:'worker',progress:0.3});
    const file=await page.evaluate(async({plugin,command,input,projects})=>{
      const {executeWorker}=await import('/plugin-worker.mjs');
      const controller=new AbortController();
      const options={signal:controller.signal,context:{command,params:input.params},
        notice:text=>globalThis.pluginResult.message=text,
        download:(blob,name)=>Object.assign(globalThis.pluginResult,{blob,name})};
      globalThis.pluginResult={};
      if(plugin.point==='texture.export'){
        const response=await fetch('/api/projects/'+encodeURIComponent(input.project),{cache:'no-store'});
        if(!response.ok)throw Error('无法读取工程');
        const doc=await response.json();
        if(doc.revision!==input.if_revision)throw Error('工程修订已变化');
        const {textureContext}=await import('/texture-plugins.mjs');
        const context=textureContext({read:()=>doc,slot:input.slot,signal:controller.signal});
        const layout=context.layout(input.slot);
        const allowed=new Set([1001,...layout.tiles.map(tile=>tile.number)]);
        Object.assign(options.context,{id:doc.id,revision:doc.revision,slot:input.slot,layout});
        options.verify=context.verify;
        options.readPng=(number,channel,signal)=>{
          if(!allowed.has(number))throw Error('瓦片不属于当前纹理集');
          return context.png(input.slot,number,channel,signal);
        };
      }else if(plugin.permissions.includes('projects.list')){
        options.context.projects=projects;
      }
      await executeWorker(plugin,options);
      const {name,blob,message}=globalThis.pluginResult;
      return {name,size:blob?.size,message};
    },{plugin,command,input,projects});
    if(!file.name)return {files:[],message:file.message};
    check(validPath(file.name)&&!file.name.includes('/')&&file.size>0&&file.size<=128*1024**2,'无效的插件文件');
    const handle=await fs.open(path.join(output,file.name),'wx');
    try{
      for(let offset=0;offset<file.size;offset+=1024*1024){
        signal.throwIfAborted();
        const encoded=await page.evaluate(async offset=>{
          const data=await globalThis.pluginResult.blob.slice(offset,offset+1024*1024).arrayBuffer();
          const bytes=new Uint8Array(data);
          if(bytes.toBase64)return bytes.toBase64();
          let raw='';
          for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
          return btoa(raw);
        },offset);
        const chunk=Buffer.from(encoded,'base64');
        check(chunk.length===Math.min(1024*1024,file.size-offset),'插件文件不完整');
        await handle.writeFile(chunk);
      }
    }finally{await handle.close();}
    return {files:[file.name],message:file.message};
  }finally{
    signal.removeEventListener('abort',abort);
    await browser.close();
  }
}
