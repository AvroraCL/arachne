import fs from 'node:fs/promises';
import {createWriteStream,constants} from 'node:fs';
import {pipeline} from 'node:stream/promises';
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
export async function request(url,signal,headers={}){
  const timeout=AbortSignal.any([signal,AbortSignal.timeout(90000)]);
  for(let i=0;i<6;i++){
    ensure(new URL(url).protocol==='https:','更新只接受 HTTPS');
    const res=await fetch(url,{signal:timeout,redirect:'manual',headers:{...headers,'Accept-Encoding':'identity'}});
    if(res.status===200||res.status===206)return res;
    await res.body?.cancel();
    if(res.status===416)throw Object.assign(Error('更新源返回 416'),{status:416});
    ensure([301,302,303,307,308].includes(res.status)&&res.headers.get('location'),'更新源返回 '+res.status);
    url=new URL(res.headers.get('location'),url).href;
  }
  throw Error('更新源重定向次数过多');
}
async function limited(res){
  const parts=[];let n=0;
  for await(const chunk of res.body){
    n+=chunk.length;ensure(n<=maxIndex,'更新索引过大');parts.push(chunk);
  }
  return Buffer.concat(parts);
}
export async function discover(host,settings,signal){
  const {channel}=settings,name=asset(channel,host.platform);
  const mirrors=[...new Set([settings.mirror,settings.backup].filter(Boolean).map(mirror))];
  const official=async()=>{
    if(channel==='stable')return github+'/latest/download';
    const list=JSON.parse(await limited(await request('https://api.github.com/repos/AvroraCL/arachne/releases?per_page=30',signal)));
    const entry=list.find(r=>r.prerelease&&!r.draft&&/^v[\w.-]+$/.test(r.tag_name)&&r.assets.some(a=>a.name===name+'.json'));
    ensure(entry,'暂无预览版本');return github+'/download/'+entry.tag_name;
  };
  let failure;
  const available=new Set(mirrors);
  for(const source of [...mirrors,official]){
    try{
      const base=typeof source==='string'?source:await source();
      const bytes=await limited(await request(base+'/'+name+'.json',signal));
      const m=decode(bytes,host,channel);
      const urls=[...available,github+'/download/v'+m.version].map(root=>root+'/'+name+'.arcupdate');
      return {m,urls};
    }catch(e){signal.throwIfAborted();available.delete(source);failure=e;}
  }
  throw Error('无法取得可信更新，当前版本可继续使用 · '+failure.message);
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
async function range(urls,dir,start,end,length,signal,progress,full,fetcher){
  const target=path.join(dir,start+'-'+end+'.part');
  let error;
  for(const url of urls){
    try{
      signal.throwIfAborted();
      const info=await fs.lstat(target).catch(()=>null);
      ensure(!info||info.isFile(),'缓存异常');
      let received=info?.size??0;
      if(received===end-start)return target;
      if(received>end-start){await fs.unlink(target);received=0;}
      const begin=start+received;
      const res=await fetcher(url,signal,{Range:'bytes='+begin+'-'+(end-1)});
      if(res.status===200&&full){received=0;}
      else if(res.status!==206||res.headers.get('content-range')!=='bytes '+begin+'-'+(end-1)+'/'+length){
        await res.body?.cancel();throw Error('下载源不支持所需分段');
      }
      await pipeline(res.body,async function*(input){
        for await(const block of input){
          received+=block.length;ensure(received<=end-start,'下载超出清单大小');
          progress(received);yield block;
        }
      },createWriteStream(target,{flags:received?'a':'w',mode:0o600}),{signal});
      ensure(received===end-start,'下载中断');return target;
    }catch(e){signal.throwIfAborted();error=e;}
  }
  throw error??Error('未配置下载地址');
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
    if(offline||full){
      const src=offline??await range(urls,cache,0,m.length,m.length,signal,n=>progress(n,m.length),true,fetcher);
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
      let done=0;
      for(const g of groups){
        const src=await range(urls,cache,g.start,g.end,m.length,signal,n=>progress(done+n,bytes),false,fetcher);
        try{await unpack(src,g.start,g.files,target,signal);}
        catch(e){if(!signal.aborted)await fs.rm(src,{force:true});throw e;}
        done+=g.end-g.start;progress(done,bytes);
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
