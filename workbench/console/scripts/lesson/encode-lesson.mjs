// Encode a bounded fixed logical frame sequence using Arachne's existing WebM encoder.
// This is an optional source-tree companion, not a replacement for live UI recording.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';

export async function encodeLesson({consoleDir,framesDir,output,fps=8}){
  if(!Number.isInteger(fps)||fps<1||fps>60)throw Error('invalid fps');
  const filenames=(await fs.readdir(framesDir)).filter(n=>/^frame-\d+\.png$/.test(n)).sort((a,b)=>Number(a.match(/\d+/)[0])-Number(b.match(/\d+/)[0]));
  if(!filenames.length||filenames.length>1800||filenames.some((n,i)=>Number(n.match(/\d+/)[0])!==i))throw Error('expected consecutive frame-0.png ... sequence');
  await fs.stat(output).then(()=>{throw Error('output already exists');},e=>{if(e.code!=='ENOENT')throw e;});
  const timing=JSON.parse(await fs.readFile(path.join(framesDir,'duration.json'),'utf8'));
  if(!Array.isArray(timing.durationsMs)||timing.durationsMs.length!==filenames.length||timing.durationsMs.some((v,i)=>v!==Math.round((i+1)*1000/fps)-Math.round(i*1000/fps)))throw Error('frame duration does not match fixed fps');
  let width,height;
  for(const n of filenames){
    const bytes=await fs.readFile(path.join(framesDir,n));if(bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('invalid PNG');
    const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20);
    if(width===undefined){width=w;height=h;}
    if(w!==width||h!==height||w<1||h<1||w>1920||h>1920)throw Error('inconsistent or excessive frame dimensions');
  }
  const {chromium}=createRequire(path.join(consoleDir,'package.json'))('playwright-core');
  const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    const page=await browser.newPage({acceptDownloads:true});
    const origin='http://127.0.0.1';
    const importmap=(await fs.readFile(path.join(consoleDir,'public','paint.html'),'utf8')).match(/<script type="importmap">.*?<\/script>/s)?.[0];
    if(!importmap)throw Error('native import map missing');
    const allowed=new Set(filenames);
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin)return route.abort();
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Lesson encoder</title>'+importmap});
      const name=url.pathname.slice(1);
      if(allowed.has(name))return route.fulfill({path:path.join(framesDir,name),contentType:'image/png'});
      if(name.startsWith('vendor/')){
        const root=path.join(consoleDir,'node_modules'),file=path.resolve(root,name.slice(7));
        if(!file.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({path:file,contentType:'text/javascript'});}catch{}
      }
      if(/^[a-z0-9_\-/]+\.(mjs|js|wasm)$/i.test(name)){
        const root=path.join(consoleDir,'public'),file=path.resolve(root,name);
        if(!file.startsWith(root+path.sep))return route.abort();
        try{return await route.fulfill({path:file,contentType:file.endsWith('.wasm')?'application/wasm':'text/javascript'});}catch{}
      }
      return route.fulfill({status:404,body:'not found'});
    });
    await page.goto(origin);
    const [download,result]=await Promise.all([
      page.waitForEvent('download',{timeout:180000}),
      page.evaluate(async({filenames,width,height,fps})=>{
        const {lessonEncoder}=await import('/ui-video.mjs');
        const encoder=await lessonEncoder(width,height,fps);
        try{
          for(let i=0;i<filenames.length;i++){
            const bmp=await createImageBitmap(await(await fetch('/'+filenames[i])).blob());
            try{await encoder.add(bmp,i*1000/fps);}finally{bmp.close();}
          }
          await encoder.finish();
          return {count:filenames.length,durationSec:filenames.length/fps,width,height,fps};
        }finally{encoder.close();}
      },{filenames,width,height,fps}),
    ]);
    await download.saveAs(output);
    return result;
  }finally{await browser.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [consoleDir,framesDir,output,fps]=process.argv.slice(2);
  if(!consoleDir||!framesDir||!output)throw Error('usage: node encode-lesson.mjs console-dir frame-dir output.webm [fps]');
  console.log(JSON.stringify(await encodeLesson({consoleDir:path.resolve(consoleDir),framesDir:path.resolve(framesDir),output:path.resolve(output),fps:fps===undefined?8:Number(fps)})));
}
