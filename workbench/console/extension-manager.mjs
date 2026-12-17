import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {atomic,readJson,ensure} from './update-format.mjs';
import {idOK,loadRegistry,saveRegistry,archiveRegistry,collectPackages} from './extension-registry.mjs';
import {download,sourceUrl} from './extension-download.mjs';
import {bundled,components,nativePolicy,unpack} from './extension-package.mjs';
import {compatibility,requireCompatible} from './plugins/compatibility.mjs';
import {installation,provenance} from './plugins/registry.mjs';

const missing=e=>{if(e.code!=='ENOENT')throw e;};
const summary=entry=>entry&&({manifest:entry.manifest,digest:entry.digest,signer:entry.signer,source:entry.source});
const portableSummary=entry=>({...summary(entry),trusted:!!entry.trusted});
const token=()=>randomUUID();

// Only the owning service mutates the registry. Neither project archives nor
// portable workspace preferences carry installation records or approvals.
export async function openExtensions(root,data){
  const base=path.join(data,'.extensions');
  const cache=path.join(base,'downloads');
  const packagePath=digest=>{
    ensure(/^[a-f0-9]{64}$/.test(digest));
    return path.join(base,'packages',digest+'.arcplugin');
  };
  const catalog=await readJson(path.join(root,'extensions/catalog.json')).catch(missing);
  const defaults=new Map();
  for(const id of Object.keys(components)){
    const manifest=catalog?.[id]?.manifest??await readJson(path.join(root,'extensions',id,'manifest.json'));
    const available=!catalog||await fs.access(path.join(root,'extensions',id+'.arcplugin')).then(()=>true,missing);
    defaults.set(id,{manifest,source:'bundled',digest:catalog?.[id]?.digest,signer:catalog?.[id]?.signer,available:!!available});
  }
  let {state,damaged}=await loadRegistry(base);
  let writing=false;
  // Host-owned packages track the active workbench build across upgrades and
  // rollbacks. Preserve explicit removal and disabled state in either direction.
  for(const [id,d] of defaults){
    const row=state.installed[id];
    if(!row?.active)continue;
    if(row.active.source==='bundled'||row.active.digest!==d.digest){
      if(id==='agent'&&row.active.source!=='bundled')row.enabled=false;
      if(d.available)row.active=d;
      else {delete row.active;row.enabled=false;}
    }
    if(row.previous?.digest!==d.digest)delete row.previous;
  }
  const profile=path.join(data,'workbench-settings.json');
  const hasProfile=await fs.access(profile).then(()=>true,missing);
  const setup=!!catalog&&!state.configured&&!hasProfile
    &&!(await fs.readdir(path.join(data,'projects')).catch(missing))?.some(id=>/^[a-f0-9-]{36}$/.test(id));
  const own=(obj,id)=>Object.hasOwn(obj,id)?obj[id]:undefined;
  const get=id=>own(state.installed,id)??(defaults.get(id)?.available?
    {active:defaults.get(id),enabled:id==='video'&&catalog?.[id]?.enabledByDefault!==false}:undefined);
  function issues(entry){
    try{return compatibility(entry?.manifest?.requires);}catch(error){return [error.message];}
  }
  const enabled=id=>!damaged&&!!get(id)?.enabled&&!issues(get(id).active).length;
  function list(ui=true){
    const ids=new Set([...defaults.keys(),...Object.keys(state.installed),...Object.keys(state.pending)]);
    return {api:1,damaged,setup:!damaged&&setup&&!state.configured,sources:state.sources,plugins:[...ids].map(id=>{
      const item=get(id),entry=item?.active,offer=defaults.get(id),pending=own(state.pending,id);
      if(!entry&&!offer&&!pending)return null;
      return {id,incompatible:issues(entry),installed:!!entry,removeRequested:!!item?.removeRequested,enabled:enabled(id),bundled:!!offer?.available,official:!!offer,download:catalog?.[id]?.url,
        ...(offer?{installed_by:'system'}:provenance(entry??pending)),
        ...portableSummary(entry??offer??pending),locked:!!item?.locked,previous:item?.previous?.manifest.version,
        pending:pending&&{...summary(pending),token:ui?pending.token:undefined}};
    }).filter(Boolean)};
  }
  async function bytes(entry){
    requireCompatible(entry.manifest);
    const id=entry.manifest.id;
    const raw=entry.source==='bundled'?(catalog?await fs.readFile(path.join(root,'extensions',id+'.arcplugin'),'utf8'):await bundled(root,id)):
      await fs.readFile(packagePath(entry.digest),'utf8');
    const pkg=unpack(raw);
    if(defaults.has(id)&&entry.source!=='bundled')ensure(pkg.digest===catalog?.[id]?.digest,'请安装与当前工作台匹配的官方组件');
    ensure((!entry.digest||entry.digest===pkg.digest)&&pkg.manifest.id===id&&
      (pkg.signer??null)===(entry.signer??null)&&JSON.stringify(entry.manifest)===JSON.stringify(pkg.manifest),'插件文件已变化，请重新安装');
    return pkg;
  }
  async function moduleFile(name){
    for(const [id,names] of Object.entries(components)){
      if(!names.includes(name))continue;
      ensure(enabled(id),'请先安装并启用 '+defaults.get(id).manifest.name);
      const entry=get(id).active;
      if(entry.source==='bundled'&&!catalog)return fs.readFile(path.join(root,'public',name));
      return Buffer.from((await bytes(entry)).files[name],'base64');
    }
  }
  async function install(next,input,signal,channel){
    const source=input.source?sourceUrl(input.source):'local';
    const raw=source==='local'?input.package:await download(source,cache,signal);
    const pkg=unpack(raw),{manifest,digest,signer}=pkg,id=manifest.id;
    ensure(idOK(id),'无效的插件标识');
    if(input.id)ensure(input.id===id,'更新包插件标识不符');
    if(input.digest)ensure(input.digest===digest,'插件与清单摘要不符');
    if(defaults.has(id))ensure(signer&&catalog?.[id]?.digest===digest,'官方组件必须签名且与本次发行的摘要一致');
    await nativePolicy({manifest,official:defaults.has(id)},signal);
    requireCompatible(manifest);
    const old=get(id);
    if(old?.active?.digest===digest){
      // Only restore the exact bytes already approved. No new trust, activation,
      // history entry or rollback changes are needed for a repaired package.
      ensure(old.active.signer===signer&&old.active.source!=='bundled','已安装此版本，签名或来源不同');
      const intact=await bytes(old.active).then(()=>true,()=>false);
      ensure(!intact,'已安装这个版本');
      signal.throwIfAborted();
      await atomic(packagePath(digest),JSON.parse(raw));
      return {id,version:manifest.version,digest,repaired:true};
    }
    ensure(!old?.locked,'版本已锁定');
    ensure(!old?.active?.signer||signer,'已签名插件不能降级到无签名版本');
    // A changed signature must never overwrite an installed rollback package.
    for(const saved of [old?.active,old?.previous]){
      if(saved?.digest===digest)ensure(saved.signer===signer,'历史版本签名身份不匹配');
    }
    await atomic(packagePath(digest),JSON.parse(raw));
    const pending={manifest,digest,signer,source,token:token(),...installation(channel)};
    next.pending[id]=pending;
    return {id,version:manifest.version,digest,pending:true,message:'请在设置的插件与工具中核对来源及权限'};
  }
  async function change(input,ui,signal){
    const {action,id}=input;
    const next=structuredClone(state);
    let receipt;
    if(action==='setup'){
      ensure(ui&&setup&&!state.configured&&Array.isArray(input.ids));
      for(const [id,entry] of defaults)if(entry.available){
        const enabled=input.ids.includes(id);
        next.installed[id]=enabled||id!=='video'?{active:entry,enabled}:{enabled:false};
      }
      next.configured=true;
    }else if(action==='install'||action==='update'){
      if(action==='update'){
        ensure(idOK(id)&&get(id)?.active?.source?.startsWith('https://'),'本地包请重新选择文件，内置组件随宿主更新');
        input={id,source:get(id).active.source};
      }
      receipt=await install(next,input,signal,ui?'manager':input.manual===true?'manual-cli':'agent');
    }else if(action==='source'||action==='forget'){
      ensure(ui,'请在工作台管理来源');
      const source=sourceUrl(input.source);
      next.sources=next.sources.filter(s=>s!==source);
      if(action==='source')next.sources.push(source);
      ensure(next.sources.length<=32,'最多添加 32 个源');
    }else{
      ensure(idOK(id),'无效的插件标识');
      const row=structuredClone(get(id)??{enabled:false});
      if(input.packageDigest!==undefined)ensure(row.active?.digest===input.packageDigest,'插件已更新，请刷新列表');
      const pending=own(next.pending,id);
      switch(action){
        case 'approve':{
          ensure(ui&&pending&&input.token===pending.token,'请重新核对待安装版本');
          ensure(!row.locked,'版本已锁定');
          await bytes(pending);
          const process=pending.manifest.permissions.includes('process');
          ensure(!process||input.trust===pending.digest,'本机程序需要单独授权');
          delete pending.token;
          row.previous=row.active;row.active={...pending,trusted:process};row.enabled=true;
          delete row.removeRequested;
          delete next.pending[id];break;
        }
        case 'reject':
          ensure(ui&&pending&&input.token===pending.token,'待确认版本已变化，请刷新插件中心');
          delete next.pending[id];break;
        case 'restore':
          ensure(ui&&defaults.get(id)?.available,'没有可用的内置副本');
          row.active=defaults.get(id);row.enabled=true;delete row.previous;delete row.locked;break;
        case 'remove':
          if(!ui){
            ensure(row.active,'插件未安装');
            row.removeRequested=true;
            break;
          }
          delete next.pending[id];break;
        case 'keep':delete row.removeRequested;break;
        case 'lock':ensure(ui&&row.active);row.locked=!row.locked;break;
        case 'rollback':
          ensure(row.previous,'没有可回滚版本');
          await bytes(row.previous);
          [row.active,row.previous]=[row.previous,row.active];row.locked=true;break;
        case 'enable':case 'disable':
          ensure(row.active,'请先安装插件');
          if(action==='enable'&&id==='agent')ensure(ui,'请在插件中心手动启用智能体');
          if(action==='enable')await bytes(row.active);
          row.enabled=action==='enable';break;
        default:throw Error('未知插件操作');
      }
      if(action==='remove'&&ui)next.installed[id]={enabled:false};
      else if(action!=='reject')next.installed[id]=row;
    }
    signal.throwIfAborted();
    await saveRegistry(base,next);
    state=next;
    await collectPackages(base,state);
    return receipt??{id,action,enabled:enabled(id),...(action==='remove'&&!ui?{pending:true,message:'请在插件中心确认卸载'}:{})};
  }
  async function manage(input,ui=false,signal=new AbortController().signal){
    const {action,id}=input;
    if(action==='list')return list(ui);
    if(action==='inspect'){
      const item=list(ui).plugins.find(p=>p.id===id);ensure(item,'插件未安装');return item;
    }
    if(writing)throw Error('正在处理另一项插件操作');
    writing=true;
    try{
      if(damaged){
        ensure(ui&&action==='recover','插件记录损坏，请先在设置中备份并重建');
        signal.throwIfAborted();
        const backup=await archiveRegistry(base);
        damaged=false;
        return {backup};
      }
      if(action==='catalog'){
        ensure(ui&&state.sources.includes(input.source));
        const entries=JSON.parse(await download(input.source,cache,signal));
        ensure(Array.isArray(entries)&&entries.length<=128,'插件源格式无效');
        return entries.map(({id,name,version,url,digest})=>{
          ensure(idOK(id)&&typeof name==='string'&&typeof version==='string'&&/^[a-f0-9]{64}$/.test(digest));
          return {id,name,version,source:sourceUrl(url),digest};
        });
      }
      return await change(input,ui,signal);
    }finally{writing=false;}
  }
  return {enabled,get,list,manage,bytes,moduleFile,base,isOfficial:id=>defaults.has(id)};
}
