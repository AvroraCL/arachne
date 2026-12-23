// Native proof renderer for a complete 39-operation course. Reuses the same
// Arachne stage viewport and WebCodecs encoder as the existing example.
// Fixed logical frames; actual geometry snapshots only; repeated phase images
// hard-linked rather than redrawn or recomposited.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {buildMiniCourse} from './mini-course-plan.mjs';
import {miniOverlay} from './mini-course-overlay.mjs';
import {attachMotionProof} from './mini-motion-proof.mjs';
import {practiceBackground} from './practice-overlay.mjs';
const [console0,stage0,proofFile,scriptFile,out0,mode='--all']=process.argv.slice(2);
assert(console0&&stage0&&proofFile&&scriptFile&&out0&&['--all','--samples'].includes(mode),'usage: node mini-course-render.mjs consoleDir visual/stage.mjs course-proof.json native-course-keys.json NEW_OUT [--all|--samples]');
const root=path.resolve(console0),stagePath=path.resolve(stage0),out=path.resolve(out0),W=1280,H=720;
const p=await buildMiniCourse(proofFile,{scriptFile});await attachMotionProof(p,proofFile,root);
const require=createRequire(path.join(root,'package.json')),sharp=require('sharp'),THREE=require('three');
const {launchRenderBrowser}=await import(pathToFileURL(path.join(root,'render-browser.mjs')));
const {encodeLesson}=await import(pathToFileURL(path.join(root,'scripts/lesson/encode-lesson.mjs')));
const {unpack,rows,worldMatrix}=await import(pathToFileURL(path.join(root,'mesh-glb.mjs')));
const assets=new Map(p.assets.map(a=>[a.sha256,a]));
const hash=b=>createHash('sha256').update(b).digest('hex');
const begin=performance.now();let nativeDraws=0,composites=0,reusedFrames=0,renderMs=0,composeMs=0;
async function boundsFor(asset){
  const g=unpack(await fs.readFile(asset.file)),box=new THREE.Box3();
  for(const [i,n] of g.doc.nodes.entries())if(n.mesh!=null){
    const m=worldMatrix(g.doc,i);
    for(const primitive of g.doc.meshes[n.mesh].primitives)for(const v of rows(g,primitive.attributes.POSITION,'VEC3'))box.expandByPoint(new THREE.Vector3(...v).applyMatrix4(m));
  }
  assert(!box.isEmpty());return box;
}
const bounds=[];
for(const a of p.assets)bounds.push(await boundsFor(a));
const boundsJSON=b=>({min:b.min.toArray(),max:b.max.toArray()});
const html=await fs.readFile(path.join(root,'public/paint.html'),'utf8'),importmap=html.match(/<script type="importmap">.*?<\/script>/s)?.[0];
assert(importmap);
await fs.mkdir(out,{recursive:false});const framesDir=path.join(out,'frames');await fs.mkdir(framesDir);
let fc=0,encoded=null,records=[];
const origin='http://127.0.0.1',mime={'.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.json':'application/json','.glb':'model/gltf-binary','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2'};
const browser=await launchRenderBrowser({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const nativeCache=new Map(),compositeCache=new Map();
try{
  const page=await browser.newPage({viewport:{width:W,height:H},deviceScaleFactor:1}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
    if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html>'+importmap+'<body></body>'});
    if(u.pathname==='/stage.mjs')return route.fulfill({path:stagePath,contentType:'text/javascript'});
    const m=/^\/model\/([\da-f]{64})\.glb$/.exec(u.pathname);
    if(m){const a=assets.get(m[1]);return a?route.fulfill({path:a.file,contentType:'model/gltf-binary'}):route.abort();}
    const vendor=u.pathname.startsWith('/vendor/'),base=path.join(root,vendor?'node_modules':'public'),file=path.resolve(base,u.pathname.slice(vendor?8:1));
    if(!file.startsWith(base+path.sep))return route.abort();
    try{return await route.fulfill({path:file,contentType:mime[path.extname(file)]??'application/octet-stream'});}catch{return route.abort()}
  });
  await page.goto(origin);await page.evaluate(async({W,H})=>{window.stage=await import('/stage.mjs');window.stage.open(W,H)},{W,H});
  const cameras=new Map();
  for(const g of p.groups){
    const b=new THREE.Box3();
    for(let i=g.first;i<=g.last+1;i++)b.union(bounds[i]);
    // Identical camera before/after and throughout each native component group.
    const camera=await page.evaluate(b=>window.stage.cameraFor(b,.54,false),boundsJSON(b));
    camera.orthoHeight*=1.08;cameras.set(g.id,camera);
  }
  const heroBounds=boundsJSON(bounds.at(-1));let loadedKey=null;
  async function capture(f){
    const hero=f.kind!=='work',active=f.active??[],source=f.source??[],asset=f.asset;
    const loadKey=JSON.stringify([asset.sha256,active,source,hero]);
    const cameraId=hero?f.angle:f.group,nativeKey=JSON.stringify([loadKey,cameraId,f.motion?.target??null,f.motion?.matrix??null]);
    if(nativeCache.has(nativeKey))return {r:nativeCache.get(nativeKey),nativeKey};
    const camera=hero?await page.evaluate(({bounds,angle})=>window.stage.cameraFor(bounds,angle,true),{bounds:heroBounds,angle:f.angle}):cameras.get(f.group);
    const started=performance.now();
    if(loadKey!==loadedKey){
      const status=await page.evaluate(({sha,active,source,hero})=>window.stage.load('/model/'+sha+'.glb',active,source,hero),{sha:asset.sha256,active,source,hero});
      assert.equal(status.meshes,asset.partCount);for(const n of [...active,...source])assert(status.names.includes(n),'actual object name drift');loadedKey=loadKey;
    }
    const z=await page.evaluate(({camera,hero,motion})=>window.stage.capture(camera,{hero,motion}),{camera,hero,motion:f.motion??null}),r={...z,png:Buffer.from(z.png.split(',')[1],'base64')};
    if(f.motion?.expectedWorld){assert(r.appliedWorld?.length===16);assert(Math.max(...r.appliedWorld.map((v,i)=>Math.abs(v-f.motion.expectedWorld[i])))<1e-7,'actual browser selected-node endpoint drift');}
    r.sha256=hash(r.png);nativeCache.set(nativeKey,r);nativeDraws++;renderMs+=performance.now()-started;return {r,nativeKey};
  }
  let frames=p.frames;
  if(mode==='--samples'){
    const first=new Map();for(const f of p.frames){const k=[f.kind,f.action,f.phase].join('/');if(!first.has(k))first.set(k,f);if(f.motion?.expectedWorld&&!first.has(k+'/endpoint'))first.set(k+'/endpoint',f);}
    frames=[...first.values()];
  }
  for(const f of frames){
    const {r,nativeKey}=await capture(f),key=JSON.stringify([nativeKey,f.kind,f.action,f.phase,f.keyIndex,f.progress]),file=path.join(framesDir,'frame-'+String(fc).padStart(4,'0')+'.png');let h;
    if(compositeCache.has(key)){const prev=compositeCache.get(key);await fs.link(prev.file,file);h=prev.hash;reusedFrames++}
    else{
      const t=performance.now(),b=await sharp(practiceBackground(f,r,W,H)).composite([{input:r.png},{input:miniOverlay(f,p,r,W,H)}]).png({compressionLevel:2}).toBuffer();
      h=hash(b);await fs.writeFile(file,b);compositeCache.set(key,{file,hash:h});composites++;composeMs+=performance.now()-t;
    }
    records.push({frame:fc,logicalFrame:f.index,action:f.action??null,phase:f.phase??f.kind,viewportSourceSha256:f.asset.sha256,active:f.active??[],source:f.source??[],keyIndex:f.keyIndex??null,nativeImageSha256:r.sha256,imageSha256:h,geometry:f.motion?'actual recorded selected-object world delta sample, no interpolation':'actual committed native snapshot, no interpolation',motionSampleMs:f.motion?.sampleMs??null});
    if(fc%100===0)console.log('logical',fc,'/',frames.length,'native',nativeDraws,'composites',composites,'reused',reusedFrames);
    fc++;
  }
  await page.evaluate(()=>window.stage.close());assert.deepEqual(errors,[]);
}finally{await browser.close()}
if(mode==='--all'){
  const duration=new Array(fc).fill(0).map((_,i)=>Math.round((i+1)*1000/p.fps)-Math.round(i*1000/p.fps));
  await fs.writeFile(path.join(framesDir,'duration.json'),JSON.stringify({width:W,height:H,durationsMs:duration}));
  encoded=await encodeLesson({consoleDir:root,framesDir,output:path.join(out,'mini-course.webm'),fps:p.fps});
}
const proof={title:p.title,sourceProofSha256:p.sourceProofSha256,archiveSha256:p.archiveSha256,actions:p.actions.length,parts:p.assets.at(-1).partCount,mode,logicalFrames:p.frames.length,fps:p.fps,duration:p.duration,renderedFrames:fc,nativeDraws,composites,reusedFrames,encoded,motionProof:p.motionProof,renderMs,composeMs,seconds:(performance.now()-begin)/1000,recorder:p.recorder,bookmarks:p.bookmarks,frameReceipts:records};
await fs.writeFile(path.join(out,'proof.json'),JSON.stringify(proof,null,2));
console.log(JSON.stringify({...proof,frameReceipts:undefined,bookmarks:undefined,recorder:undefined}));
