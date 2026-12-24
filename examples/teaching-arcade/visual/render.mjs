// Native stage snapshots + fixed-frame V8-style command presentation.
// Usage: ARACHNE_BROWSER=... node render.mjs ArachneConsole trajectory.json OUT
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {plan} from './plan.mjs';
import {mapFollowAlong} from './follow-along.mjs';
import {background,overlay} from './ui.mjs';
import {prepareNativePopover} from '../../../workbench/console/scripts/lesson/lesson-visuals.mjs';
const [root0,manifest0,out0,mode]=process.argv.slice(2);
assert(root0&&manifest0&&out0,'usage: node render.mjs ArachneConsole trajectory.json NEW_OUT [--samples]');
const root=path.resolve(root0),out=path.resolve(out0),p=await plan(manifest0),{W,H,stages,frames,fps}=p,require=createRequire(path.join(root,'package.json')),sharp=require('sharp');
const {launchRenderBrowser}=await import(pathToFileURL(path.join(root,'render-browser.mjs'))),{encodeLesson}=await import(pathToFileURL(path.join(root,'scripts/lesson/encode-lesson.mjs')));
const html=await fs.readFile(path.join(root,'public/paint.html'),'utf8'),importmap=html.match(/<script type="importmap">.*?<\/script>/s)?.[0];
assert(importmap,'native import map missing');
if(process.env.ARACHNE_FOLLOW_ALONG==='1')await mapFollowAlong(p,manifest0,root,process.env.ARACHNE_GUI_PROOF_DIR);
await fs.mkdir(out,{recursive:false});
if(process.env.ARACHNE_FOLLOW_ALONG==='1')await fs.writeFile(path.join(out,'follow-along.json'),JSON.stringify(stages.map(s=>({index:s.index,title:s.title,...s.follow})),null,2));const framesDir=path.join(out,'frames');await fs.mkdir(framesDir);
const origin='http://127.0.0.1',mime={'.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.json':'application/json','.glb':'model/gltf-binary','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2'};
const browser=await launchRenderBrowser({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const hash=b=>createHash('sha256').update(b).digest('hex'),cache=new Map(),records=[];let nativeDraws=0,renderMs=0,compositeMs=0,encoded=null,t0=performance.now();
try{
  const page=await browser.newPage({viewport:{width:W,height:H},deviceScaleFactor:1}),pageErrors=[];page.on('pageerror',e=>pageErrors.push(e.message));
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==origin)return route.abort();
    if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html>'+importmap+'<body></body>'});
    if(u.pathname==='/stage.mjs')return route.fulfill({path:path.resolve(import.meta.dirname,'stage.mjs'),contentType:'text/javascript'});
    const m=/^\/model\/(\d+)\.glb$/.exec(u.pathname);
    if(m){const s=stages[Number(m[1])];if(!s?.file)return route.abort();return route.fulfill({path:s.file,contentType:'model/gltf-binary'});}
    const vendor=u.pathname.startsWith('/vendor/'),base=path.join(root,vendor?'node_modules':'public'),file=path.resolve(base,u.pathname.slice(vendor?8:1));
    if(!file.startsWith(base+path.sep))return route.abort();
    try{return await route.fulfill({path:file,contentType:mime[path.extname(file)]??'application/octet-stream'});}catch{return route.abort();}
  });
  await page.goto(origin);await page.evaluate(async({W,H})=>{window.stage=await import('/stage.mjs');window.stage.open(W,H);},{W,H});
  let loadedKey=null;
  async function load(index,active,source,hero){
    const k=JSON.stringify([index,active,source,hero]);if(k===loadedKey)return;
    const result=await page.evaluate(({index,active,source,hero})=>window.stage.load('/model/'+index+'.glb',active,source,hero),{index,active,source,hero});
    const s=stages[index];assert(result.meshes>0,'native viewport loaded no geometry');
    for(const n of [...active,...source])assert(result.names.includes(n),'native name-binding drift: '+n);
    loadedKey=k;return result;
  }
  const final=await load(stages.length-1,[],[],true),finalBounds=final.bounds;
  // Early operations have a very low small model. Frame the actual early pair
  // with a safe footer margin; include the lowest recorded transform pose
  // (the source cube briefly extends below zero during the recorded scale).
  const early=await load(2,[],[],true),seed=await load(1,[],[],true),earlyBounds={
    min:early.bounds.min.map((v,i)=>Math.min(v,seed.bounds.min[i])),
    max:early.bounds.max.map((v,i)=>Math.max(v,seed.bounds.max[i])),
  };
  earlyBounds.min[1]-=.12;
  const earlyCamera=await page.evaluate(b=>window.stage.cameraFor(b,.53,false),earlyBounds);
  earlyCamera.orthoHeight*=1.12;
  const commonCamera=await page.evaluate(b=>window.stage.cameraFor(b,.53,false),finalBounds),empty=await sharp({create:{width:W,height:H,channels:4,background:{r:0,g:0,b:0,alpha:0}}}).png().toBuffer();
  const indices=mode==='--samples'?[12,...stages.map((s,i)=>p.intro+i*(p.pre+p.hold)+p.pre+8),frames.length-12]:frames.map((_,i)=>i);
  for(const i of indices){
    const f=frames[i],hero=f.kind!=='work',s=stages[f.stage];let shot,active=[],source=[],camera,key;
    if(hero){
      // Render actual camera poses of the original final GLB: sample every 2
      // logical frames (12 distinct poses/s, native geometry never changes).
      const j=f.kind==='intro'?Math.floor(f.index/2)*2:Math.floor((f.index-(frames.length-p.end))/2)*2;
      const angle=f.kind==='intro'?.45+(j/p.intro)*.45:.96+(j/p.end)*.65;
      shot=stages.length-1;camera=await page.evaluate(({bounds,angle})=>window.stage.cameraFor(bounds,angle,true),{bounds:finalBounds,angle});
      key=JSON.stringify([shot,'hero',angle]);
    }else{
      shot=f.shot;const shown=stages[shot];active=f.phase==='committed'?s.active:s.active.filter(n=>shown.names.includes(n));source=s.source.filter(n=>shown.names.includes(n));camera=f.stage<=2?earlyCamera:commonCamera;key=JSON.stringify([shot,active,source,'work',f.stage<=2?'early':'common',f.guiMatrices??null,f.phase==='committed']);
    }
    let r=cache.get(key),t=performance.now();
    if(!r){
      if(stages[shot].file){
        await load(shot,active,source,hero);
        const z=await page.evaluate(({camera,hero,guiMatrices})=>window.stage.capture(camera,{hero,guiMatrices}),{camera,hero,guiMatrices:f.guiMatrices??null});r={...z,png:Buffer.from(z.png.split(',')[1],'base64')};nativeDraws++;
        const meta=await sharp(r.png).metadata();assert.equal(meta.width,W);assert.equal(meta.height,H);
        // Small visible target: request a second, real Arachne camera capture.
        // This never shrinks the first native viewport or changes geometry.
        if(!hero&&f.phase==='committed'&&r.activeBounds&&r.activeRect&&r.anchors.active&&Math.max(r.activeRect[2]-r.activeRect[0],r.activeRect[3]-r.activeRect[1])<96){
          const b=r.activeBounds,c=b.min.map((v,i)=>(v+b.max[i])/2),span=b.min.map((v,i)=>Math.max((b.max[i]-v)*2.4,.12));
          const target={min:c.map((v,i)=>v-span[i]/2),max:c.map((v,i)=>v+span[i]/2)};
          const close=await page.evaluate(({target})=>window.stage.capture(window.stage.cameraFor(target,.53,true),{hero:false}),{target});
          nativeDraws++;
          if(close.anchors.active&&close.activeRect&&close.selectedName===r.selectedName)
            r.popover=await prepareNativePopover({sharp,native:r.png,detail:Buffer.from(close.png.split(',')[1],'base64'),point:r.anchors.active,targetRect:r.activeRect,detailRect:close.activeRect,label:r.selectedName,w:W,h:H});
        }

      }else r={png:empty,grid:[],anchors:{active:null,source:null},camera};
      r.sha256=hash(r.png);cache.set(key,r);
    }
    renderMs+=performance.now()-t;t=performance.now();
    const png=await sharp(background(f,r,W,H)).resize(W,H).composite([{input:r.png},{input:overlay(f,r,p)}]).png({compressionLevel:2}).toBuffer();
    await fs.writeFile(path.join(framesDir,'frame-'+String(i).padStart(4,'0')+'.png'),png,{flag:'wx'});
    compositeMs+=performance.now()-t;
    records.push({frame:i,stage:f.stage,shot,phase:f.phase,sourceSha256:stages[shot].sha,imageSha256:hash(png),nativeImageSha256:r.sha256,camera:r.camera,active,source,anchors:r.anchors,popover:r.popover?{modelOverlap:r.popover.modelOverlap,selectedName:r.selectedName}:null,geometry:f.guiMatrices?'actual GUI-recorded world transform samples (no interpolation)':'native snapshot (no interpolation)'});
    if(i%48===0)console.log('logical frame',i,'/',frames.length,'native captures',nativeDraws);
  }
  await page.evaluate(()=>window.stage.close());assert.deepEqual(pageErrors,[]);
}finally{await browser.close();}
if(mode!=='--samples'){
  await fs.writeFile(path.join(framesDir,'duration.json'),JSON.stringify({width:W,height:H,durationsMs:frames.map((_,i)=>Math.round((i+1)*1000/fps)-Math.round(i*1000/fps))}));
  encoded=await encodeLesson({consoleDir:root,framesDir,output:path.join(out,'lesson.webm'),fps});
}
const report={title:p.title,stages:stages.length,proof:p.proof,frameCount:records.length,encoded,nativeDraws,renderSeconds:renderMs/1000,compositeSeconds:compositeMs/1000,totalSeconds:(performance.now()-t0)/1000,frameReceipts:records,note:'Actual Arachne saved scene snapshots; no interpolated or fabricated geometry. Native command chips are not physical keyboard keys. Intro/outro are actual native camera-only sample views.'};
await fs.writeFile(path.join(out,'proof.json'),JSON.stringify(report,null,2),{flag:'wx'});console.log(JSON.stringify({...report,frameReceipts:undefined}));
