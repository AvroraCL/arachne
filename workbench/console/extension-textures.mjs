// Only a trusted host page ever sees the snapshot. Use the same tile and
// color-space implementation as the workbench, one channel at a time.
import path from 'node:path';
import fs from 'node:fs/promises';
import {launchRenderBrowser} from './render-browser.mjs';
import {ensure} from './update-format.mjs';
import {pluginRuntime} from './plugins/runtime.mjs';

export async function withWorkbenchPage(origin,signal,action,{staticOnly=false}={}){
  const timeout=AbortSignal.any([signal,AbortSignal.timeout(180000)]);
  timeout.throwIfAborted();
  const runtime=pluginRuntime();
  ensure(!runtime.desktop||runtime.browser,'当前版本缺少后台浏览器组件');
  const browser=await launchRenderBrowser({executablePath:runtime.browser||undefined});
  const close=()=>void browser.close().catch(()=>{});
  timeout.addEventListener('abort',close,{once:true});
  try{
    timeout.throwIfAborted();
    const page=await browser.newPage({serviceWorkers:'block'});
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/extension-worker')return route.fulfill({contentType:'text/html',
        body:'<script type="importmap">{"imports":{"three":"/vendor/three/build/three.module.js","three/addons/":"/vendor/three/examples/jsm/"}}</script>'});
      if(staticOnly&&(!/\.(?:m?js|wasm)$/.test(url.pathname)||url.pathname.startsWith('/api/')||
         route.request().method()!=='GET'))return route.abort();
      return route.continue();
    });
    await page.goto(origin+'/extension-worker');
    return await action(page);
  }finally{timeout.removeEventListener('abort',close);await browser.close();}
}

export async function withTextureContext(origin,doc,signal,action){
  return withWorkbenchPage(origin,signal,async page=>{
    await page.evaluate(async({id,revision,slot})=>{
      const {textureContext}=await import('/texture-plugins.mjs');
      const doc=await (await fetch('/api/projects/'+encodeURIComponent(id))).json();
      if(doc.revision!==revision)throw Error('工程修订已变化');
      window.ctx=textureContext({read:()=>doc,slot,signal:new AbortController().signal});
    },{id:doc.id,revision:doc.revision,slot:doc.source.material});
    return action(page);
  });
}

export async function materializeTiles(origin,doc,requests,dir,signal){
  ensure(Array.isArray(requests)&&requests.length>0&&requests.length<=32,'每次可读取 1–32 张贴图');
  return withTextureContext(origin,doc,signal,async page=>{
    let total=0;
    const tiles=[];
    for(const {slot,tile,channel} of requests){
      const name='tile-'+tiles.length+'.png';
      const download=page.waitForEvent('download',{timeout:60000});
      const [item]=await Promise.all([download,page.evaluate(async({slot,tile,channel,name})=>{
        const c=window.ctx,layout=c.layout(slot);
        if(tile!==1001&&!layout.tiles.some(t=>t.number===tile))throw Error('未知瓦片');
        const blob=await c.png(slot,tile,channel);
        await c.verify();c.download(blob,name);
      },{slot,tile,channel,name})]);
      const file=path.join(dir,name);
      await item.saveAs(file);
      total+=(await fs.stat(file)).size;
      ensure(total<=512*1024**2,'贴图总量超过 512 MiB');
      tiles.push({slot,tile,channel,file:name});
    }
    return tiles;
  });
}
