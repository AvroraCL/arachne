import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as pause} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
const out=path.resolve('evidence'),dir=path.resolve(process.env.RUNNER_TEMP,'m01');
const capture=path.join(dir,'frame.json');
const run=promisify(execFile),mode=process.argv[2],file=k=>path.join(out,k);
const write=(k,x)=>fs.writeFileSync(file(k),JSON.stringify(x,null,2));
const read=k=>JSON.parse(fs.readFileSync(k));
fs.mkdirSync(dir,{recursive:true});
process.env.ARACHNE_DATA_DIR=path.join(dir,'db');
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
process.env.ARACHNE_GPU_BACKEND='vulkan';
process.env.ARACHNE_GPU_TRACE='1';
const bin=path.resolve('arachne-paint-tools.exe');
const shader=fs.globSync('**/vk_swiftshader.dll',{cwd:path.join(process.env.LOCALAPPDATA,'ms-playwright'),withFileTypes:true})[0];
async function worker(name,frame) {
  const start=performance.now();
  const child=spawn(bin,['trace-frame',file(name+'.png')],{stdio:['pipe','pipe','pipe'],timeout:420000});
  let output='',err='';
  child.stdout.on('data',x=>output+=x);
  child.stderr.on('data',x=>{err+=x;process.stdout.write(x)});
  child.stdin.on('error',()=>{});
  child.stdin.end(JSON.stringify(frame));
  const code=await new Promise((ok,fail)=>{child.on('error',fail);child.on('close',ok)});
  fs.writeFileSync(file(name+'.txt'),err);
  assert.equal(code,0,'Rust trace-frame failed '+err);
  const report=JSON.parse(output);
  report.wall=Math.round(performance.now()-start);
  assert.equal(report.backend,'Vulkan');
  assert.equal(report.maps,25);
  assert.equal(report.triangles,88736);
  console.log(name,report);
  write(name+'.json',report);
  return report;
}
if(mode==='freeze'){
 const server=spawn(process.execPath,['--import','./scripts/vk-freeze.mjs','server.mjs','--port','18794'],{env:{...process.env,ARACHNE_GPU_BACKEND:'auto',M01_CAPTURE:dir},stdio:'inherit'});
 try{
 const url='http://127.0.0.1:18794/api/';
 for(let i=0;i<240;i++){if(await fetch(url+'health').then(r=>r.ok,()=>false))break;await pause(250)}
 const archive=fs.readFileSync('../../examples/m01/M-01.arcd');
 const project=await (await fetch(url+'projects/paint-import',{method:'POST',headers:{'Content-Type':'application/zip'},body:archive})).json();
 assert(project.id,project.error);
 const settings={width:256,height:192,samples:4,maxBounces:4,device:'cpu',fileFormat:'PNG',bitDepth:8,oidn:false};
 write('settings.json',settings);
 const {stdout}=await run(path.resolve('arachne.exe'),['render','start','--project',project.id,'--data-dir',process.env.ARACHNE_DATA_DIR,'--use-project-camera','--settings',file('settings.json'),'--output',file('reference-job.png'),'--json'],{maxBuffer:5000000});
 const job=JSON.parse(stdout);
 write('reference.json',{render:job.render,revision:job.revision,created:job.created,updated:job.updated});
 console.log('M01',job.render.camera,job.render.textureSampling);
 assert(fs.existsSync(capture));
 }finally{server.kill()}
}else{
 const frame=read(capture);
 const {nativeInput}=await import('../native-trace.mjs');
 const native=()=>({input:nativeInput({...frame.input,settings:{...frame.input.settings,device:'gpu'}}),files:frame.files});
 if(mode==='hardware'){
   const request=native();request.input.settings.samples=1;
   try{await worker('hardware',request)}catch(e){console.log('Stock hardware unavailable:',e.message);fs.writeFileSync(file('unavailable.txt'),e.message)}
 }else{
   const software=fs.existsSync(file('unavailable.txt'));
   const {renderPathTrace}=await import('../path-trace-render.mjs');
   const {enableRenderReuse,stopRenderReuse}=await import('../render-browser.mjs');
   if(software){
    assert(shader,'Playwright SwiftShader not found');
    const folder=shader.parentPath;
    const icd=path.join(folder,'vk_swiftshader_icd.json');
    console.log('Software Vulkan / CPU only',folder);
    if(!fs.existsSync(icd))fs.writeFileSync(icd,JSON.stringify({file_format_version:'1.0.0',ICD:{library_path:'.\\vk_swiftshader.dll',api_version:'1.3.0'}}));
    if(fs.existsSync(path.join(folder,'vulkan-1.dll')))fs.copyFileSync(path.join(folder,'vulkan-1.dll'),'vulkan-1.dll');
    process.env.VK_ICD_FILENAMES=icd;
    process.env.VK_DRIVER_FILES=icd;
    process.env.M01_TEST_CPU_VK='1';
    console.log(read(icd));
   }else{frame.input.settings.device='gpu'}
   const rows=[];
   enableRenderReuse();
   try{
   for(let i=0;i<5;i++){
     const samples=i===4?16:4;
     frame.input.settings.samples=samples;
     for(const k of (i%2?['official','native']:['native','official'])){
       const name=k+i;
       let ms;
       if(k==='native'){
         const report=await worker(name,native());ms=report.wall;
       }else{
         const start=performance.now();
         const r=await renderPathTrace(frame.input,frame.files,{onSample(){}});
         fs.writeFileSync(file(name+'.png'),r.png);
         ms=Math.round(performance.now()-start);
       }
       console.log(name,samples,ms);
       rows.push({name,samples,ms});write('times.json',{software,rows});
     }
   }
   }finally{await stopRenderReuse()}
 }
}
