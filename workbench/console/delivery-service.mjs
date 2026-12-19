// The panel does not get filesystem access. Only the native runner selects files.
import fs from 'node:fs';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pipeline} from 'node:stream/promises';
import {Zip,ZipPassThrough} from 'three/addons/libs/fflate.module.js';
import {arachneCliPath} from './paint-tools.mjs';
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
