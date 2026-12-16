import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';

const prefix='.arachne-session-';
const marker='.owner-v1';
const task=/^(?:arachne-(?:extension|mesh|render-png|tex|plugin-model|image-output|model-glb)|\.paint-import|\.file-import|\.mesh-edit)-[a-zA-Z0-9]{6}$/;
let active;
// Standalone tools without a service profile retain their own task-level cleanup.
export function scratchRoot(){return active?.folder??os.tmpdir();}

async function identity(folder){
  const st=await fs.lstat(folder,{bigint:true});
  if(!st.isDirectory())throw Error('临时目录无效');
  return st.dev+':'+st.ino+':'+st.birthtimeNs;
}
function gone(pid){
  if(!Number.isSafeInteger(pid)||pid<=0)return false;
  try{process.kill(pid,0);return false;}catch(e){return e.code==='ESRCH';}
}
async function removeSession(folder,own){
  const stamp=await identity(folder);
  const file=path.join(folder,marker);
  const stat=await fs.lstat(file);
  if(!stat.isFile()||stat.size>512||stat.nlink!==1)return;
  const meta=JSON.parse(await fs.readFile(file,'utf8'));
  if(meta.id!==path.basename(folder)||meta.stamp!==stamp||
    (own?meta.pid!==process.pid||own.stamp!==stamp:!gone(meta.pid)))return;
  const entries=await fs.readdir(folder,{withFileTypes:true});
  if(entries.some(e=>e.name!==marker&&(!e.isDirectory()||!task.test(e.name))))return;
  // Keep the marker until the last task is gone, so Windows sharing violations can be retried.
  for(const e of entries){
    if(e.name===marker)continue;
    if(await identity(folder)!==stamp)return;
    await fs.rm(path.join(folder,e.name),{recursive:true,force:true,maxRetries:2});
  }
  await fs.unlink(file);await fs.rmdir(folder);
}

// The caller holds the exclusive service profile lock.
export async function openScratch(data,root=data){
  if(active)throw Error('临时会话已启动');
  for(const dir of [data,...(await fs.readdir(data,{withFileTypes:true}))
    .filter(e=>e.isDirectory()&&/^\.scratch-[\p{L}\p{N}_-]{1,64}$/u.test(e.name)).map(e=>path.join(data,e.name))]){
    for(const name of await fs.readdir(dir).catch(()=>[])){
      if(!/^\.arachne-session-[0-9a-f-]{36}$/.test(name))continue;
      await removeSession(path.join(dir,name)).catch(()=>{});
    }
  }
  const id=prefix+randomUUID(),folder=path.join(root,id);
  await fs.mkdir(folder,{mode:0o700});
  const stamp=await identity(folder);
  await fs.writeFile(path.join(folder,marker),JSON.stringify({id,pid:process.pid,stamp}),{flag:'wx',mode:0o600});
  active={folder,stamp};
  return async()=>{
    if(active?.folder!==folder)return;
    const own=active;active=null;
    await removeSession(folder,own);
  };
}
