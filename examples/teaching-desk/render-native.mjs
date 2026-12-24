// Source-tree-only proof runner. Stages are real Arachne-produced GLB files.
// Usage: node render-native.mjs upstream-console trajectory.json output-dir
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createHash} from 'node:crypto';
import {planLesson} from './timeline.mjs';

const [consoleDir0,trajectoryFile0,out0]=process.argv.slice(2);
if(!consoleDir0||!trajectoryFile0||!out0)throw Error('usage: node render-native.mjs upstream-console trajectory.json output-dir');
const consoleDir=path.resolve(consoleDir0), trajectoryFile=path.resolve(trajectoryFile0),out=path.resolve(out0);
const stagesDoc=JSON.parse(await fs.readFile(trajectoryFile,'utf8'));
const stages=Array.isArray(stagesDoc)?stagesDoc:stagesDoc.stages;
const authoredDuration=stages.at(-1).timeSec+(stages.at(-1).durationSec??(10-stages.at(-1).timeSec));
if(!Number.isFinite(authoredDuration)||authoredDuration<=0)throw Error("invalid total stage duration");
const fixedStages=stages.map(s=>({...s,timeSec:s.timeSec*8.75/authoredDuration}));
const plan=planLesson(fixedStages);
// Full 16:9 native viewport; UI belongs to the common lesson compositor.
// Keep the authored camera and orthographic height unchanged.
const width=1280,height=720;
const camera={eye:[2.3,1.8,2.1],target:[0,.48,0],up:[0,1,0],projection:'orthographic',orthoHeight:1.9,fov:38};
const hash=b=>createHash('sha256').update(b).digest('hex');
const input=consoleDir+'/public';
const local=path.dirname(fileURLToPath(import.meta.url));
const specs=stages.map((s,i)=>({i,glb:s.glb,name:'stage-'+String(i).padStart(2,'0'),fraction:1,kind:'stage'}));
const transitions=new Map();
for(const [i,s] of stages.entries()){
  if(!s.transition)continue;
  const indices=[];
  for(const t of s.transition){
    if(!Number.isFinite(t.fraction)||t.fraction<=0||t.fraction>=1)throw Error('invalid transition fraction');
    indices.push(specs.length);
    specs.push({i,glb:t.glb,name:'stage-'+String(i).padStart(2,'0')+'-transition-'+String(indices.length).padStart(2,'0'),fraction:t.fraction,kind:'native-transform',geometryReceipt:t});
  }
  if(indices.some((idx,j)=>j&&specs[indices[j-1]].fraction>=specs[idx].fraction))throw Error('unordered transition fractions');
  transitions.set(i,indices);
}
const stageFiles=await Promise.all(specs.map(async(spec,i)=>{
  if(spec.glb===null||spec.glb===undefined||spec.glb==='')return {file:null,sha256:null};
  const file=path.resolve(path.dirname(trajectoryFile),spec.glb);
  const bytes=await fs.readFile(file);
  if(bytes.toString('ascii',0,4)!=='glTF')throw Error('stage '+i+' is not a GLB');
  return {file,sha256:hash(bytes)};
}));
await fs.mkdir(out,{recursive:true});
const html=await fs.readFile(path.join(input,'paint.html'),'utf8');
const importmap=html.match(/<script type="importmap">.*?<\/script>/s)?.[0];
if(!importmap)throw Error('no native importmap');
const mimes={'.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.glb':'model/gltf-binary','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2','.ttf':'font/ttf'};
const within=(root,name)=>{
  const file=path.resolve(root,name);if(file!==root&&!file.startsWith(root+path.sep))throw Error('path outside root');return file;
};
const server=createServer(async(req,res)=>{
  try{
    const u=new URL(req.url,'http://localhost'),p=decodeURIComponent(u.pathname);
    if(p==='/'){res.writeHead(200,{'Content-Type':'text/html'});res.end(importmap+'<body></body>');return;}
    let file;
    if(p==='/native-stage-view.mjs')file=path.join(local,'native-stage-view.mjs');
    else if(/^\/stage\/\d+\.glb$/.test(p)){
      const i=Number(p.match(/\d+/)[0]);file=stageFiles[i]?.file;
      if(!file)throw Error('missing stage');
    }else if(p.startsWith('/vendor/'))file=within(path.join(consoleDir,'node_modules'),p.slice(8));
    else file=within(input,p.slice(1));
    await fs.access(file);
    res.writeHead(200,{'Content-Type':mimes[path.extname(file)]||'application/octet-stream'});
    createReadStream(file).pipe(res);
  }catch(e){res.writeHead(404);res.end('not found');}
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
let browser;
try{
  const {launchRenderBrowser}=await import(pathToFileURL(path.join(consoleDir,'render-browser.mjs')));
  browser=await launchRenderBrowser({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-background-networking']});
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1});
  await page.route('**/*',route=>new URL(route.request().url()).origin===base||route.request().url().startsWith('blob:')||route.request().url().startsWith('data:')?route.continue():route.abort());
  const pageErrors=[];
  page.on('pageerror',e=>{pageErrors.push(e.message);console.error(e.message);});
  await page.goto(base);
  await page.evaluate(async({width,height})=>{window.stageView=await import('/native-stage-view.mjs');window.stageView.open(width,height);},{width,height});
  const report=[];
  async function capture(i,shotCamera=camera,selection=null,hero=false,name=specs[i].name){
    const result=await page.evaluate(({url,shotCamera,selection,hero})=>window.stageView.loadCapture(url,shotCamera,selection,hero),{url:stageFiles[i].file?'/stage/'+i+'.glb':null,shotCamera,selection,hero});
    const png=Buffer.from(result.png.split(',')[1],'base64');
    if(png.readUInt32BE(16)!==width||png.readUInt32BE(20)!==height)throw Error('native output image dimensions mismatch');
    const image=name+'.png';
    await fs.writeFile(path.join(out,image),png,{flag:'wx'});
    const r={image,source:stageFiles[i].sha256,sha256:hash(png),meshes:result.meshes,triangles:result.triangles,camera:result.camera,selected:result.selected,outline:result.outline,selectionAnchors:result.selectionAnchors,activeLabel:result.activeLabel,width,height,spec:specs[i]};
    console.log(i,image,result.meshes,result.triangles,result.selected,result.outline);
    return r;
  }
  for(const [i,spec] of specs.entries()){
    const s=stages[spec.i];
    const selection=s.selection??([null,'Top','Top','Leg-FL','Leg-FR','Apron-Front','Apron-Left','Top'][spec.i]??null);
    report.push(await capture(i,camera,selection));
  }
  // Clean, explicitly camera-only hero turn. The exact same final GLB is
  // reused, with ten deterministic view samples, and no geometry writes.
  const heroShots=[];
  for(let i=0;i<10;i++){
    const t=i/9,angle=(t-.5)*Math.PI/7;
    const eye=[camera.eye[0]*Math.cos(angle)+camera.eye[2]*Math.sin(angle),camera.eye[1],
      -camera.eye[0]*Math.sin(angle)+camera.eye[2]*Math.cos(angle)];
    heroShots.push(await capture(stages.length-1,{...camera,eye},null,true,'hero-'+String(i).padStart(2,'0')));
  }
  await page.evaluate(()=>window.stageView.close());
  if(pageErrors.length)throw Error(pageErrors.join('\n'));
  const description=s=>String(s.caption??s.title??('阶段 '+(s.index??'')));
  const keyCaps=s=>{
    const cue=String(s.cue??'').split(/[：:]/)[0].trim().split(/\s+/).filter(Boolean);
    return cue.map(key=>({key:key.toUpperCase(),label:''}));
  };
  const frames=plan.frames.map(f=>{
    const s=stages[f.stageIndex],hero=f.index>=70;
    let shot=report[f.stageIndex],kind='hold';
    const ts=transitions.get(f.stageIndex);
    if(ts&&f.stageIndex>0&&!hero){
      const start=fixedStages[f.stageIndex].timeSec,end=(fixedStages[f.stageIndex+1]?.timeSec??8.75);
      // Reserve the final 20% of the authored step for its settled state.
      const fraction=Math.min(1,Math.max(0,(f.timeSec-start)/((end-start)*.8)));
      const choices=[{fraction:0,index:f.stageIndex-1},...ts.map(index=>({fraction:specs[index].fraction,index})),{fraction:1,index:f.stageIndex}];
      const best=choices.reduce((a,b)=>Math.abs(a.fraction-fraction)<=Math.abs(b.fraction-fraction)?a:b);
      shot=report[best.index];kind=best.fraction<1?'native-transform':'hold';
    }
    if(hero){shot=heroShots[f.index-70];kind='camera-only';}
    return {...f,image:shot.image,step:f.stageIndex+1,total:stages.length,title:description(s),mode:'物体模式',
      selection:shot.selected??'阶段快照',selectionAnchors:shot.selectionAnchors,activeLabel:shot.activeLabel,axis:'Y-up',keys:keyCaps(s),duration_ms:f.duration_us/1000,
      caption:description(s),command:s.commands??null,kind,...(hero?{type:'hero',ending:true}:{})};
  });
  const manifest={title:stagesDoc.title??'桌子',chapter:'真实阶段快照 · 原生视口',fps:plan.fps,durationSec:plan.durationSec,count:plan.count,camera,report,heroShots,
    authoredDuration,viewport:{width,height,anchorCoordinates:'normalized-source-top-left'},frames,hero:{image:heroShots.at(-1).image,title:stagesDoc.title??'桌子',subtitle:'完成',description:description(stages.at(-1))}};
  await fs.writeFile(path.join(out,'manifest.json'),JSON.stringify(manifest,null,2),{flag:'wx'});
  console.log('native stage render complete: '+manifest.count+' deterministic output frames');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
