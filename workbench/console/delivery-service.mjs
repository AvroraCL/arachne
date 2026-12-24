// The panel does not get filesystem access. Only the native runner selects files.
import fs from 'node:fs';
import path from 'node:path';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {pipeline} from 'node:stream/promises';
import {Zip,ZipPassThrough} from 'three/addons/libs/fflate.module.js';
import {arachneCliPath,paintToolsExecutable} from './paint-tools.mjs';
import {scratchRoot} from './workbench-scratch.mjs';

async function* streamArchive(folder,names){
  const queue=[];
  const zip=new Zip((err,chunk)=>{if(err)throw err;queue.push(chunk);});
  for(const name of names){
    const entry=new ZipPassThrough(name);
    zip.add(entry);
    for await(const chunk of fs.createReadStream(path.join(folder,name))){
      entry.push(chunk,false);
      yield* queue.splice(0);
    }
    entry.push(new Uint8Array(),true);
    yield* queue.splice(0);
  }
  zip.end();
  yield* queue;
}

const active=new Set();
export async function deliverFromPanel({id,data,revision,preset,scan,res,upload}){
  if(active.has(id))throw Error('此工程正在交付');
  if((!scan&&!preset?.skin&&!upload)||!Number.isSafeInteger(revision)||revision<0)throw Error('需要战雷涂装预设和工程修订');
  active.add(id);
  let root;
  try{
    root=await fs.promises.mkdtemp(path.join(scratchRoot(),'arachne-delivery-'));
    const file=path.join(root,'preset.json'),folder=path.join(root,'out');
    if(upload){
      const length=Number(upload.headers['content-length']);
      if(!Number.isSafeInteger(length)||length<22||length>512*1024*1024)throw Error('预设包应小于 512 MiB');
      await pipeline(upload,fs.createWriteStream(file,{flags:'wx'}));
    }else if(!scan)await fs.promises.writeFile(file,JSON.stringify(preset),{flag:'wx'});
    const args=['deliver',scan?'scan':'run','--project',id,'--data-dir',data,'--if-revision',String(revision),
      ...(scan?[]:['--preset',file]),'--output',folder,'--brief'];
    try{
      await promisify(execFile)(arachneCliPath(),args,{windowsHide:true,maxBuffer:4*1024*1024});
    }catch(e){
      let report;
      try{report=JSON.parse(e.stdout);}catch{}
      throw Error(report?.error||'交付失败，请检查原生 CLI 和工作台版本');
    }
    if(res.destroyed)return;
    const names=['inspection.png','report.json',...(scan?['seams.json']:['skin.zip','views.png'])];
    if(!scan&&preset?.glbSize!=null)names.push('model.glb');
    const report=JSON.parse(await fs.promises.readFile(path.join(folder,'report.json'),'utf8'));
    if(report.project!==id||report.revision!==revision||!report.passed||!report.inspection||(!scan&&!report.skin?.archiveVerified))
      throw Error('交付报告与工程不匹配');
    if(upload){
      if(report.version!==2)throw Error('请选择多车型预设包');
      res.writeHead(200,{'Content-Type':'application/zip','Cache-Control':'no-store',
        'X-Arachne-Review':String(report.skin.changedImages.length),'X-Arachne-Ready':String(report.skin.installReady)});
      await pipeline(fs.createReadStream(path.join(folder,'skin.zip')),res);
      return;
    }
    for(const name of names)await fs.promises.access(path.join(folder,name));
    res.writeHead(200,{'Content-Type':'application/zip','Cache-Control':'no-store'});
    await pipeline(streamArchive(folder,names),res);
  }finally{
    active.delete(id);
    if(root)await fs.promises.rm(root,{recursive:true,force:true});
  }
}

// Stream a single encoded surface chain to the local Rust decoder. The
// project path is supplied by the workbench, never by the upload.
export async function inspectDDS(req,params,doc){
  const slot=params.get('slot'),size=Number(params.get('size'));
  const width=Number(params.get('width')??size),height=Number(params.get('height')??size);
  const color=params.get('color')==='true',bc3=params.get('bc3')==='true';
  const reference=color&&bc3&&params.get('reference')==='true';
  const length=Number(req.headers['content-length']);
  if(size!==Math.max(width,height)||![width,height].every(n=>Number.isInteger(n)&&n>0&&n<=4096&&!(n&(n-1)))||
    !slot||!Number.isSafeInteger(length)||length<128||
    length>128+size*size*(bc3?2:6)+(reference?size*size*3:0))throw Error('DDS 数据长度或参数不符');
  const meta=Buffer.from(JSON.stringify({size,width,height,slot,color,bc3,reference,
    source:color?doc.source:null,modeling:color?doc.modeling:null}));
  const header=Buffer.alloc(4);header.writeUInt32LE(meta.length);
  const child=spawn(paintToolsExecutable(),['verify-dds'],{windowsHide:true});
  let output='',error='';
  child.stdout.setEncoding('utf8').on('data',s=>{output+=s;});
  child.stderr.setEncoding('utf8').on('data',s=>{if(error.length<2048)error+=s;});
  const done=new Promise((resolve,reject)=>{
    child.on('error',reject);
    child.on('close',code=>code===0?resolve():reject(Error(error.trim()||'DDS 回读失败')));
  });
  try{
    child.stdin.write(header);child.stdin.write(meta);
    await Promise.all([done,pipeline(req,child.stdin)]);
    return JSON.parse(output);
  }finally{if(child.exitCode===null)child.kill();}
}

// Only host-owned modules run here. The native CLI never evaluates extension JS.
// Return byte ranges into the fingerprinted model, never paths or base64 images.
export async function planSkin(doc,skin,enabled,{textureSets}){
  const {readSkin,verifyReferences}=await import('./public/wt-delivery-plan.mjs');
  const request=readSkin(doc,skin,enabled);
  const {plan,protections}=request;
  verifyReferences(plan);
  for(const {slot} of plan.groups){
    if(!textureSets.some(s=>s.name===slot&&s.paintable))throw Error('找不到可绘制的材质 '+slot);
  }
  const auto=request.size==='source';
  if(!protections.length&&!auto&&!request.padding)return request;
  const {viewportManifest,viewportFile}=await import('./viewport.mjs');
  const {originalRegions}=await import('./public/wt-glb-source.mjs');
  const {createHash}=await import('node:crypto');
  const {key,modelSha256:sha}=await viewportManifest(doc);
  if(!sha||protections.some(rule=>rule.model!==sha))throw Error('模型已更换，请重新设置原图保护');
  const bytes=await fs.promises.readFile(await viewportFile(doc,'model.glb',key));
  if(createHash('sha256').update(bytes).digest('hex')!==sha)throw Error('原图模型指纹不符');
  const regions=originalRegions(bytes.byteOffset||bytes.length!==bytes.buffer.byteLength
    ?bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length):bytes.buffer);
  const range=view=>[view.byteOffset,view.byteLength];
  const ranges=(meshes,images=[])=>({images:images.map(range),meshes:meshes.map(({uv,indices,protect})=>[range(uv),range(indices),protect])});
  for(const group of plan.groups){
    if(auto)group.targets=regions.targets(group.slot,group.files.length===2);
    if(request.padding)group.padding=group.files.map((_,i)=>ranges(regions.padding(group.slot,i!==0)));
    const rule=protections.find(r=>r.slot===group.slot);
    if(!rule)continue;
    const {images,meshes}=regions(group.slot,rule.objects,group.files.length===2);
    group.original=ranges(meshes,images);
  }
  if(auto)request.size=Math.max(...plan.groups.flatMap(g=>g.targets.flat()));
  if(protections.length||request.padding)request.original={key,sha,length:bytes.length};
  return request;
}
