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
export async function deliverFromPanel({id,data,revision,preset,scan,res}){
  if(active.has(id))throw Error('此工程正在交付');
  if((!scan&&!preset?.skin)||!Number.isSafeInteger(revision)||revision<0)throw Error('需要战雷涂装预设和工程修订');
  active.add(id);
  let root;
  try{
    root=await fs.promises.mkdtemp(path.join(scratchRoot(),'arachne-delivery-'));
    const file=path.join(root,'preset.json'),folder=path.join(root,'out');
    if(!scan)await fs.promises.writeFile(file,JSON.stringify(preset),{flag:'wx'});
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
    if(!scan&&preset.glbSize!=null)names.push('model.glb');
    const report=JSON.parse(await fs.promises.readFile(path.join(folder,'report.json'),'utf8'));
    if(report.project!==id||report.revision!==revision||!report.passed||!report.inspection||(!scan&&!report.skin?.archiveVerified))
      throw Error('交付报告与工程不匹配');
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
  const color=params.get('color')==='true',bc3=params.get('bc3')==='true';
  const reference=color&&bc3&&params.get('reference')==='true';
  const length=Number(req.headers['content-length']);
  if(![512,1024,2048,4096].includes(size)||!slot||!Number.isSafeInteger(length)||length<128||
    length>128+size*size*(bc3?2:6)+(reference?size*size*3:0))throw Error('DDS 数据长度或参数不符');
  const meta=Buffer.from(JSON.stringify({size,slot,color,bc3,reference,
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
