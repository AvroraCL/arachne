// Run inventory in a worker. Never derive a removal path from a document or a saved plan.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {parentPort,workerData} from 'node:worker_threads';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const limit=96*1024**2;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const day=86400000;
const core=['model.glb','base.png','metadata.json','registration.json'];
const generated=/^(topology\.json|surface\/(\.build\.lock|build\.log|report\.json|cache\/((geometry_report|resolved_config)\.json|mapping\/(faces|edges|surface)\.npz)|guides\/(cameras\.json|surfaces\.npz|top\/(raster\.npz|(receiver|silhouette|protected|facing|layout_guide)\.png))))$/;

function checked(file){
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.nlink!==1)throw Error('非独立文件');
  return st;
}
function json(file,digest){
  if(checked(file).size>limit)throw Error('记录过大');
  let data=fs.readFileSync(file);
  if(digest){
    data=gunzipSync(data,{maxOutputLength:limit});
    if(hash(data)!==digest)throw Error('历史快照指纹不符');
  }
  return JSON.parse(data);
}
function fileHash(file){
  const stream=createHash('sha256'),buf=Buffer.allocUnsafe(1024*1024);
  const fd=fs.openSync(file,'r');
  try{
    for(let n;(n=fs.readSync(fd,buf,0,buf.length,null));)stream.update(buf.subarray(0,n));
    return stream.digest('hex');
  }finally{fs.closeSync(fd);}
}
function entries(folder){
  if(!fs.lstatSync(folder).isDirectory())throw Error('目录被重定向');
  return fs.readdirSync(folder,{withFileTypes:true});
}
function walk(folder,visit,relative=''){
  if(relative.split('/').length>32)throw Error('目录层级异常');
  for(const entry of entries(folder)){
    const name=relative+entry.name,file=path.join(folder,entry.name);
    if(entry.isDirectory())walk(file,visit,name+'/');
    else if(entry.isFile())visit(name,file,fs.lstatSync(file));
    else throw Error('发现链接');
  }
}
function modelCandidate(folder,files){
  if(!core.every(f=>files.has(f)))return null;
  for(const name of files.keys()){
    if(files.get(name).st.nlink!==1)return null;
    if(!core.includes(name)&&!generated.test(name)&&
       !/^history\/[a-f0-9]{64}\/(model\.glb|base\.png|metadata\.json|registration\.json)$/.test(name))return null;
  }
  const meta=json(path.join(folder,'metadata.json'));
  if(!/^[a-f0-9]{64}$/.test(meta.source_sha256)||!meta.uv_before||!meta.material)return null;
  return meta.source_sha256;
}

export function inventory(data,action='report',now=Date.now()){
  const plan=path.join(data,'.resource-cleanup-v1.json'),pending=new Map();
  const stats={projects:0,history:0,assets:0,models:0,temporary:0,reclaimable:0,count:0,scheduled:0,freed:0,blocked:false};
  try{
    if(fs.existsSync(plan)){
      const saved=json(plan);
      if(saved.version!==1||!Array.isArray(saved.items))throw Error('清理计划无效');
      for(const [key,due] of saved.items)if(Number.isSafeInteger(due))pending.set(key,due);
    }
    const live=new Set(),assets=[],models=[],next=[];
    // Also match references in map keys, embedded URIs, old schemas and frozen job inputs.
    function mark(doc){
      if(!doc||typeof doc!=='object')throw Error('工程记录无效');
      for(const match of JSON.stringify(doc).matchAll(/[0-9a-f]{64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi))
        live.add(match[0].toLowerCase());
    }
    const projects=path.join(data,'projects');
    for(const project of entries(projects)){
      if(project.isFile())continue;
      if(!project.isDirectory()||!/^[\w-]{1,100}$/.test(project.name))throw Error('工程目录正在变更');
      const dir=path.join(projects,project.name);
      const snapshots=new Set(),required=new Set();
      let formal=false;
      walk(dir,(name,file,st)=>{
        if(name==='.save-pending.json'||name.startsWith('.save-'))throw Error('存在待恢复事务');
        const image=/^assets\/paint-([a-f0-9]{64})\.png$/.exec(name);
        const snap=/^history-snapshots\/([a-f0-9]{64})\.json\.gz$/.exec(name);
        if(name.startsWith('assets/'))stats.assets+=st.size;
        else if(name==='history.json'||name.startsWith('history-snapshots/')||name.startsWith('.formal-copies/')||name.startsWith('.edit-recovery/'))stats.history+=st.size;
        else stats.projects+=st.size;
        if(image&&st.nlink===1)assets.push({file,st,id:image[1]});
        else if(snap){
          const doc=json(file,snap[1]);
          if(doc.id!==project.name)throw Error('历史与工程不匹配');
          mark(doc);snapshots.add(snap[1]);
        }else if(name.endsWith('.json')){
          const doc=json(file);
          if(name==='project.json'||name==='project-draft.json'||name.startsWith('.formal-copies/')){
            if(doc.id!==project.name||!doc.source||!doc.assets||!Array.isArray(doc.layers)||
               (doc.workflowType==='pbr_paint'&&(!doc.paint?.assets||!Array.isArray(doc.paint.layers))))throw Error('工程记录不完整');
            if(name==='project.json')formal=true;
          }
          if(name==='history.json'){
            for(const stack of ['undo','redo']){
              if(!Array.isArray(doc[stack]))throw Error('无效历史');
              if(doc.snapshots)for(const item of doc.snapshots[stack])required.add(item.hash);
            }
          }
          mark(doc);
        }else if(name.startsWith('history-snapshots/')||name.startsWith('.formal-copies/'))throw Error('未知恢复记录');
      });
      if(!formal||[...required].some(h=>!snapshots.has(h)))throw Error('工程或快照缺失');
    }
    const sources=path.join(data,'model-sources');
    if(fs.existsSync(sources))for(const entry of entries(sources)){
      if(!entry.isDirectory())continue;
      const folder=path.join(sources,entry.name),files=new Map();
      walk(folder,(name,file,st)=>{stats.models+=st.size;files.set(name,{file,st});});
      if(uuid.test(entry.name)&&!live.has(entry.name)){
        const digest=modelCandidate(folder,files);
        if(digest&&!live.has(digest))models.push({folder,files,digest});
      }
    }
    for(const root of [data,...entries(data).filter(e=>e.isDirectory()&&/^\.scratch-[\p{L}\p{N}_-]{1,64}$/u.test(e.name)).map(e=>path.join(data,e.name))]){
      for(const e of entries(root))if(e.isDirectory()&&e.name.startsWith('.arachne-session-')){
        try{walk(path.join(root,e.name),(_,file,st)=>{stats.temporary+=st.size;});}catch{/* an active task finished */}
      }
    }
    // A busy workbench may have edits only in memory. Only a new exclusive
    // service, before serving its first request, may apply a previously recorded plan.
    function consider(files,content,digest,folder){
      const list=[...files].sort((a,b)=>a.file.localeCompare(b.file));
      const key=hash(JSON.stringify(list.map(({file,st})=>[path.relative(data,file),st.dev,st.ino,st.size,st.ctimeMs,st.mtimeMs])));
      const bytes=list.reduce((n,item)=>n+item.st.size,0);
      const due=action==='schedule'?now:pending.get(key)??now+day;
      const reclaim=action==='startup'&&pending.has(key)&&due<=now;
      if((reclaim||!pending.has(key))&&fileHash(content)!==digest)return;
      if(reclaim){
        for(const {file,st} of list){
          const current=checked(file);
          if(st.ino!==current.ino||st.dev!==current.dev||st.ctimeMs!==current.ctimeMs||st.size!==current.size)return;
        }
        for(const {file,st} of list){fs.unlinkSync(file);stats.freed+=st.size;}
        if(folder){
          const dirs=new Set([folder]);
          for(const {file} of list)for(let d=path.dirname(file);d!==folder;d=path.dirname(d))dirs.add(d);
          for(const d of [...dirs].sort((a,b)=>b.length-a.length))try{fs.rmdirSync(d);}catch{/* never remove unknown files */}
        }
        return;
      }
      next.push([key,due]);stats.reclaimable+=bytes;stats.count++;
      if(due<=now)stats.scheduled+=bytes;
    }
    for(const a of assets)if(!live.has(a.id))consider([a],a.file,a.id);
    for(const {folder,files,digest} of models)consider(files.values(),path.join(folder,'model.glb'),digest,folder);
    if(action!=='report'){
      const tmp=plan+'.'+randomUUID();
      try{
        fs.writeFileSync(tmp,JSON.stringify({version:1,items:next}),{flag:'wx',mode:0o600});
        fs.renameSync(tmp,plan);
      }finally{fs.rmSync(tmp,{force:true});}
    }
  }catch{
    stats.blocked=true;stats.count=stats.reclaimable=stats.scheduled=0;
  }
  return stats;
}
if(workerData?.operation==='storage-inventory'){
  parentPort.postMessage(inventory(workerData.data,workerData.action));
}
