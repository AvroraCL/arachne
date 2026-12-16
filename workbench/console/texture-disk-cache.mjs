import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

// Only derived gzip frames are evictable. Asset and project paths never enter this directory.
const digest=bytes=>createHash('sha256').update(bytes).digest();
export function textureDisk(root,limit=1024**3,profile=root){
  const dir=path.join(root,'.texture-cache-v1');
  const file=key=>path.join(dir,key+'.gz');
  let queue=Promise.resolve();
  const schedule=fn=>queue=queue.then(fn).catch(()=>null);
  async function safe(folder){
    return (await fs.lstat(folder).catch(()=>null))?.isDirectory();
  }
  async function collect(folder,items){
    if(!await safe(folder))return;
    for(const name of await fs.readdir(folder).catch(()=>[])){
      if(!/^[0-9a-f]{64}\.gz$/.test(name))continue;
      const filename=path.join(folder,name),info=await fs.lstat(filename).catch(()=>null);
      if(info?.isFile()&&info.nlink===1)items.push({filename,size:info.size,time:info.mtimeMs});
    }
  }
  async function scan(){
    const items=[];
    await collect(path.join(profile,'.texture-cache-v1'),items);
    for(const e of await fs.readdir(profile,{withFileTypes:true}).catch(()=>[])){
      if(e.isDirectory()&&/^\.preview-[\p{L}\p{N}_-]{1,64}$/u.test(e.name))
        await collect(path.join(profile,e.name,'.texture-cache-v1'),items);
    }
    return items.sort((a,b)=>a.time-b.time);
  }
  let bytes=0;
  async function trim(target){
    const items=await scan();
    bytes=items.reduce((sum,it)=>sum+it.size,0);
    for(const item of items){
      if(bytes<=target)break;
      try{await fs.unlink(item.filename);bytes-=item.size;}catch{/* Retry busy files on the next pass. */}
    }
  }
  schedule(()=>trim(limit));
  return {
    get bytes(){return bytes;},
    setLimit:value=>schedule(async()=>{
      if(Number.isSafeInteger(value)&&value>=0)limit=value;
      await trim(limit);
    }),
    read:key=>schedule(async()=>{
      if(!/^[0-9a-f]{64}$/.test(key)||!await safe(root)||!await safe(dir))return null;
      const filename=file(key),info=await fs.lstat(filename);
      if(!info.isFile()||info.nlink!==1||info.size>limit)return null;
      const record=await fs.readFile(filename),data=record.subarray(32);
      if(!digest(data).equals(record.subarray(0,32))){
        await fs.unlink(filename);bytes=Math.max(0,bytes-info.size);return null;
      }
      const now=new Date();await fs.utimes(filename,now,now);
      return data;
    }),
    save:(key,data)=>schedule(async()=>{
      if(!/^[0-9a-f]{64}$/.test(key)||data.length+32>limit)return;
      if(!await safe(root))return;
      await fs.mkdir(dir,{recursive:true});
      if(!await safe(dir))return;
      const temp=path.join(dir,randomUUID()+'.tmp');
      try{
        const handle=await fs.open(temp,'wx');
        try{await handle.writeFile(digest(data));await handle.writeFile(data);}finally{await handle.close();}
        await fs.rename(temp,file(key));
        await trim(limit);
      }finally{await fs.unlink(temp).catch(()=>{});}
    }),
    clear:()=>schedule(()=>trim(0))
  };
}
