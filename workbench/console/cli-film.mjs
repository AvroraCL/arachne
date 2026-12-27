import {sequenceCacheVersion} from './public/render-validation.mjs';
// CLI adapter for the production viewport. No editor, UI events or external network.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {APP_VERSION} from './public/app-version.mjs';
import {pluginRuntime} from './plugins/runtime.mjs';
import {hardwareRenderArgs,launchRenderBrowser} from './render-browser.mjs';
import {fileURLToPath} from 'node:url';

async function installCache(page,job){
  const hash=data=>createHash('sha256').update(data).digest('hex');
  const signature=hash(JSON.stringify([sequenceCacheVersion,APP_VERSION,job.project,job.revision,job.width,job.height,job.options,job.type]));
  const dir=path.join(process.env.ARACHNE_DATA_DIR,'.animation-cache',signature);
  await fs.mkdir(dir,{recursive:true,mode:0o700});
  const file=(n,simulation)=>{
    if(!Number.isSafeInteger(n)||n<job.options.start||n>job.options.end)throw Error('帧号错误');
    // Older CLI frames omitted simulated surfaces. Keep ordinary resumes valid.
    return path.join(dir,(simulation?'sim-':'')+n+'.png');
  };
  await page.exposeFunction('readFrame',async(n,simulation)=>{
    try{
      const buf=await fs.readFile(file(n,simulation));
      if(buf.length>32&&hash(buf.subarray(32))===buf.subarray(0,32).toString('hex'))return buf.subarray(32).toString('base64');
    }catch(e){if(e.code!=='ENOENT')throw e;}
    return null;
  });
  await page.exposeFunction('storeFrame',async(n,png,simulation)=>{
    const bytes=Buffer.from(png,'base64'),dest=file(n,simulation),tmp=dest+'.'+randomUUID();
    try{
      await fs.writeFile(tmp,Buffer.concat([Buffer.from(hash(bytes),'hex'),bytes]),{flag:'wx'});
      await fs.rename(tmp,dest);
    }finally{await fs.rm(tmp,{force:true});}
  });
  return dir;
}

async function render(job){
  const runtime=pluginRuntime();
  if(runtime.desktop&&!runtime.browser)throw Error('桌面版缺少渲染组件');
  if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(job.base))throw Error('请使用本机工作台');
  const started=performance.now();
  const browser=await launchRenderBrowser({executablePath:runtime.browser,args:['--disable-background-networking',...hardwareRenderArgs()]});
  const tmp=job.output&&job.output+'.'+randomUUID()+'.part';
  try{
    const page=await browser.newPage({acceptDownloads:true,serviceWorkers:'block',viewport:{width:960,height:540}});
    const html=await fs.readFile(fileURLToPath(new URL('./public/paint.html',import.meta.url)),'utf8');
    const map=html.match(/<script type="importmap">.*?<\/script>/s)?.[0];
    if(!map)throw Error('无法加载渲染器');
    await page.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin!==job.base)return route.abort();
      if(url.pathname==='/film')return route.fulfill({contentType:'text/html',body:map+'<body></body>'});
      return route.continue();
    });
    await page.goto(job.base+'/film');
    const revision=await page.evaluate(async id=>{
      const res=await fetch('/api/projects/'+encodeURIComponent(id)+'/paint/scene-summary');
      if(!res.ok)throw Error('需要支持动画导出的工作台');
      return (await res.json()).revision;
    },job.project);
    if(job.revision!==null&&job.revision!==revision)throw Error('工程修订已变化，当前 '+revision);
    job.revision=revision;
    if(job.compare)job.compare='data:image/png;base64,'+(await fs.readFile(job.compare)).toString('base64');
    const cache=job.options?.resume?await installCache(page,job):null;
    const file=new Promise(resolve=>page.once('download',resolve));
    const result=await page.evaluate(async job=>{
      const {renderFilm}=await import('/film-render.mjs');
      return renderFilm(job);
    },job);
    if(job.type!=='png'&&job.audio==='on'&&!(result.audio?.mixed>0))
      throw Error('工作台未确认混音结果，请更新并重启工作台后重试');
    let timer;
    const download=await Promise.race([file,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('未收到导出文件')),30000);})]).finally(()=>clearTimeout(timer));
    await download.saveAs(tmp);
    await fs.link(tmp,job.output);
    if(cache)await fs.rm(cache,{recursive:true,force:true}).catch(()=>{result.cacheRetained=true;});
    return {...result,project:job.project,revision,output:job.output,elapsedMs:Math.round(performance.now()-started)};
  }finally{await browser.close();if(tmp)await fs.rm(tmp,{force:true});}
}

try{
  let raw='';
  process.stdin.setEncoding('utf8');
  for await(const data of process.stdin)raw+=data;
  process.stdout.write(JSON.stringify(await render(JSON.parse(raw))));
}catch(e){console.error(e.message.slice(0,850));process.exitCode=1;}
