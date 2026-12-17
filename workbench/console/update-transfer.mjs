import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {request,networkSession,downloader} from './update-network.mjs';
export {request};
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {gunzip} from 'node:zlib';
import {asset,decode,maxIndex,ensure,verified,checkTree,sha,atomic,renameUpdate,state,readJson} from './update-format.mjs';

const unzip=promisify(gunzip);
const github='https://github.com/AvroraCL/arachne/releases';
export function mirror(value){
  if(value==='')return '';
  const u=new URL(value);
  ensure(u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash,'镜像须为 HTTPS 目录');
  return u.href.replace(/\/+$/,'');
}
async function limited(res){
  const parts=[];let n=0;
  for await(const chunk of res.body){
    n+=chunk.length;ensure(n<=maxIndex,'更新索引过大');parts.push(chunk);
  }
  return Buffer.concat(parts);
}
export async function discover(host,settings,signal,notify=()=>{}){
  const {channel}=settings,name=asset(channel,host.platform);
  const mirrors=[...new Set([settings.mirror,settings.backup].filter(Boolean).map(mirror))];
  const official=async()=>{
    if(channel==='stable')return github+'/latest/download';
    const list=JSON.parse(await limited(await request('https://api.github.com/repos/AvroraCL/arachne/releases?per_page=30',signal)));
    const entry=list.find(r=>r.prerelease&&!r.draft&&/^v[\w.-]+$/.test(r.tag_name)&&r.assets.some(a=>a.name===name+'.json'));
    ensure(entry,'暂无预览版本');return github+'/download/'+entry.tag_name;
  };
  const available=new Set(mirrors);
  const {attempt}=await networkSession([...mirrors,official],signal,notify);
  try{
    return await attempt(async source=>{
      const base=typeof source==='string'?source:await source();
      let bytes;
      try{bytes=await limited(await request(base+'/'+name+'.json',signal));}
      catch(e){available.delete(source);throw e;}
      let m;
      try{m=decode(bytes,host,channel);}
      catch(e){available.delete(source);throw Object.assign(e,{status:422});}
      const roots=source===official?[]:[base,...available];
      const urls=[...new Set([...roots,github+'/download/v'+m.version])]
        .map(root=>root+'/'+name+'.arcupdate');
      return {m,urls};
    });
  }catch(e){
    signal.throwIfAborted();
    throw Error('无法取得可信更新，当前版本可继续使用 · '+e.message);
  }
}
async function readAt(handle,offset,size){
  const b=Buffer.allocUnsafe(size);
  for(let n=0;n<size;){
    const {bytesRead}=await handle.read(b,n,size-n,offset+n);
    ensure(bytesRead,'更新包不完整');n+=bytesRead;
  }
  return b;
}
export async function offlineIndex(file,host,channel){
  const h=await fs.open(file);
  try{
    const n=(await readAt(h,0,4)).readUInt32BE();
    ensure(n>0&&n<=maxIndex);
    const m=decode(await readAt(h,4,n),host,channel);
    ensure((await h.stat()).size===m.length,'离线包大小不符');return m;
  }finally{await h.close();}
}
export async function plan(root,m,signal){
  const groups=[];let bytes=0,last;
  for(const f of m.files){
    signal.throwIfAborted();
    if(await verified(root,f))continue;
    if(last?.end!==f.offset){
      last={start:f.offset,end:f.offset,files:[]};groups.push(last);
    }
    last.files.push(f);last.end+=f.packed;bytes+=f.packed;
  }
  return {groups,bytes};
}
async function unpack(file,start,entries,root,signal){
  const input=await fs.open(file);
  try{
    for(const f of entries){
      signal.throwIfAborted();
      const data=await unzip(await readAt(input,f.offset-start,f.packed),{maxOutputLength:Math.max(1,f.size)});
      ensure(data.length===f.size&&sha(data)===f.hash,'更新内容指纹不符 · '+f.name);
      const dst=path.join(root,f.name);
      await fs.mkdir(path.dirname(dst),{recursive:true});
      await fs.writeFile(dst,data,{mode:f.exec?0o755:0o644,flag:'wx'});
    }
  }finally{await input.close();}
}

// Only the destination of the final rename is ever eligible for activation.
export async function stage({dir,root,m,urls,offline,signal,progress,fetcher=request,full=false}){
  const slots=path.join(dir,'slots'),slot=path.join(slots,m.buildId);
  const cache=path.join(dir,'cache',sha(m.bytes));
  await fs.mkdir(cache,{recursive:true});await fs.mkdir(slots,{recursive:true});
  const existing=await fs.lstat(slot).catch(e=>{if(e.code!=='ENOENT')throw e;});
  if(existing){
    ensure(existing.isDirectory(),'版本目录无效');
    try{
      const info=await readJson(path.join(slot,'build-info.json'));
      ensure(info.buildId===m.buildId&&info.platform===m.platform&&info.version===m.version);
      ensure((await fs.readFile(path.join(slot,'index.json'))).equals(m.bytes));
      await checkTree(path.join(slot,'workspace'),m);
      return;
    }catch{
      ensure(full||offline,'已下载版本损坏，请选择完整工作台或导入离线包');
    }
  }
  const temp=await fs.mkdtemp(path.join(slots,'.stage-')),target=path.join(temp,'workspace');
  try{
    const space=await fs.statfs(dir);
    const {groups,bytes}=full||offline?{groups:[],bytes:m.length}:await plan(root,m,signal);
    ensure(space.bavail*space.bsize>m.total+bytes,'可用磁盘空间不足');
    const download=offline?null:await downloader({urls,signal,progress,fetcher},cache,m.length,bytes);
    if(offline||full){
      const src=offline??await download(0,m.length,true);
      try{await unpack(src,0,m.files,target,signal);}
      catch(e){if(!offline&&!signal.aborted)await fs.rm(src,{force:true});throw e;}
    }else{
      const missing=new Set(groups.flatMap(g=>g.files));
      for(const f of m.files){
        signal.throwIfAborted();
        if(missing.has(f))continue;
        const dst=path.join(target,f.name);
        await fs.mkdir(path.dirname(dst),{recursive:true});
        await fs.copyFile(path.join(root,f.name),dst,constants.COPYFILE_FICLONE|constants.COPYFILE_EXCL);
      }
      for(const g of groups){
        const src=await download(g.start,g.end);
        try{await unpack(src,g.start,g.files,target,signal);}
        catch(e){if(!signal.aborted)await fs.rm(src,{force:true});throw e;}
      }
    }
    progress(bytes,bytes,'verify');
    await checkTree(target,m);signal.throwIfAborted();
    await fs.writeFile(path.join(temp,'index.json'),m.bytes,{flush:true});
    await atomic(path.join(temp,'build-info.json'),{version:m.version,buildId:m.buildId,platform:m.platform});
    if(existing){
      // Only explicit full/offline installs may replace a broken inactive copy.
      // A failed repair must leave the running, previous and pending builds alone.
      const s=await state(dir);
      ensure(![s.active,s.previous,s.pending,s.trial,process.env.ARACHNE_BUILD_ID].includes(m.buildId),'不能覆盖受保护的版本');
      const quarantine=path.join(slots,'.stage-'+randomUUID());
      await renameUpdate(slot,quarantine);
      try{await renameUpdate(temp,slot);}
      catch(error){await renameUpdate(quarantine,slot);throw error;}
      await fs.rm(quarantine,{recursive:true,force:true}).catch(()=>{});
    }else await renameUpdate(temp,slot);
    await fs.rm(cache,{recursive:true,force:true}).catch(()=>{});
  }finally{await fs.rm(temp,{recursive:true,force:true});}
}
