import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {compatibility,requireCompatible} from './compatibility.mjs';
import {parsePackage,validId,packageLimit} from './package.mjs';

const conflict=message=>Object.assign(Error(message),{status:409,code:'conflict'});
const describe=p=>({...p.meta,hash:p.hash,enabled:p.enabled,builtin:p.builtin,
  ...(p.incompatible?{incompatible:p.incompatible}:{}),
  ...(p.builtin?{installed_by:'system'}:provenance(p.installation))});

// Provenance is for attribution, never a grant of additional permissions.
export function provenance(record){
  if(!record||!['agent','user'].includes(record.installed_by)||typeof record.installation_id!=='string')
    return {installed_by:'unknown'};
  const {installed_by,installation_id,installed_at,installation_channel}=record;
  return {installed_by,installation_id,installed_at,installation_channel};
}
export function installation(channel){
  return {installation_id:randomUUID(),installed_at:new Date().toISOString(),
    installed_by:channel==='agent'?'agent':'user',installation_channel:channel};
}

// The workbench already owns an exclusive lease on its data directory. Each
// mutation persists one complete record before changing the in-memory catalog.
export function registry(data,bundled){
  const root=path.join(data,'plugins-v1');
  const entries=new Map(bundled.entries.map(p=>[p.meta.id,{...p,builtin:true,enabled:true}]));
  const activeNamespaces=new Set([...entries.keys(),...bundled.unavailable]);
  const reservedNamespaces=new Set(activeNamespaces);
  const builtinKey=id=>'.trusted.'+id;
  const conflictsWith=(ids,id)=>[...ids].some(key=>key===id||id.startsWith(key+'.'));
  const errors=[...bundled.unavailable].map(id=>'内置插件 '+id+' 损坏或缺失，已隔离');
  const file=id=>path.join(root,id+'.json');
  function ensureRoot(){
    fs.mkdirSync(root,{recursive:true});
    if(!fs.lstatSync(root).isDirectory()||path.dirname(fs.realpathSync(root))!==fs.realpathSync(data))
      throw Error('插件目录不能重定向');
  }
  function persist(id,record){
    ensureRoot();
    const tmp=path.join(root,randomUUID()+'.tmp');
    try{
      fs.writeFileSync(tmp,JSON.stringify(record),{flag:'wx',mode:0o600});
      fs.renameSync(tmp,file(id));
    }finally{fs.rmSync(tmp,{force:true});}
  }
  function installed(bytes,enabled,record){
    const pkg=parsePackage(bytes);
    return {...pkg,enabled,builtin:false,bytes,installation:provenance(record)};
  }
  function restore(id){
    if(bundled.unavailable.has(id))return;
    const builtin=entries.get(id);
    if(!builtin&&conflictsWith(activeNamespaces,id)){
      errors.push(id+' 与当前发行配置的模块名称冲突，已暂停加载');
      return;
    }
    try{
      const stat=fs.lstatSync(file(id));
      if(!stat.isFile()||stat.size>2*packageLimit)throw Error('存档无效');
      const saved=JSON.parse(fs.readFileSync(file(id),'utf8'));
      if(typeof saved.enabled!=='boolean')throw Error('状态无效');
      if(builtin){
        if(saved.zip!==undefined)throw Error('用户包不能覆盖内置插件');
        builtin.enabled=saved.enabled;
      }else if(saved.zip!==undefined){
        const entry=installed(Buffer.from(saved.zip,'base64'),saved.enabled,saved.installation);
        if(entry.meta.id!==id||entry.hash!==saved.hash)throw Error('文件名或校验值不符');
        if(entry.meta.commands?.some(c=>activeNamespaces.has(id+'.'+c.id)))throw Error('命令与发行模块冲突');
        entries.set(id,entry);
      }
    }catch{
      if(builtin)builtin.enabled=false;
      errors.push(id+' 的本地记录损坏，已停止加载');
    }
  }
  if(fs.existsSync(root)){
    try{
      ensureRoot();
      for(const name of fs.readdirSync(root)){
        if(name.startsWith('.trusted.')&&name.endsWith('.json')&&validId(name.slice(9,-5)))
          reservedNamespaces.add(name.slice(9,-5));
        if(name.endsWith('.json')&&validId(name.slice(0,-5)))restore(name.slice(0,-5));
      }
    }catch{errors.push('无法安全读取插件目录');for(const p of entries.values())p.enabled=false;}
  }
  // An optional distribution module and a user ZIP from a different profile
  // may share an ID. Never overwrite the ZIP when persisting trusted state.
  for(const id of activeNamespaces){
    const p=entries.get(id);
    if(!p)continue;
    const key=builtinKey(id);
    try{
      if(!fs.existsSync(file(key)))persist(key,{enabled:p.enabled});
      else{
        ensureRoot();
        const stat=fs.lstatSync(file(key));
        if(!stat.isFile()||stat.size>512)throw Error();
        const {enabled}=JSON.parse(fs.readFileSync(file(key),'utf8'));
        if(typeof enabled!=='boolean')throw Error();
        p.enabled=enabled;
      }
    }catch{p.enabled=false;errors.push(id+' 的内置模块状态不可用');}
  }
  // Apply host requirements after restoring ZIP and distribution preferences.
  // Keep the saved choice for when a compatible host returns.
  for(const entry of entries.values()){
    const issues=compatibility(entry.meta.requires);
    if(issues.length){entry.enabled=false;entry.incompatible=issues;}
  }
  return {
    list(){
      const plugins=[...entries.values()].map(describe);
      const unavailable=plugins.filter(p=>p.incompatible).map(p=>p.id+' '+p.incompatible.join('，'));
      return {plugins,errors:[...errors,...unavailable]};
    },
    get(id){return entries.get(id);},
    install(bytes,channel='manager',reserved=new Set()){
      const p=installed(Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes),false,installation(channel)),{id}=p.meta;
      requireCompatible(p.meta);
      if(entries.has(id)||conflictsWith(reservedNamespaces,id)||fs.existsSync(file(id)))throw conflict('插件 ID 已存在，请先核对已安装版本');
      if(reserved.has(id)||p.meta.commands?.some(c=>entries.has(id+'.'+c.id)||reservedNamespaces.has(id+'.'+c.id)))
        throw conflict('插件 ID 与命令名称冲突，请更换 ID');
      persist(id,{enabled:false,hash:p.hash,zip:p.bytes.toString('base64'),installation:p.installation});
      entries.set(id,p);
      return describe(p);
    },
    change(id,action,hash){
      const p=entries.get(id);
      if(!p||hash!==p.hash)throw conflict('插件已变化，请刷新列表');
      if(action==='uninstall'){
        if(p.builtin)throw conflict('内置插件可以停用');
        ensureRoot();
        fs.unlinkSync(file(id));
        entries.delete(id);
        return {id};
      }
      if(action!=='enable'&&action!=='disable')throw Error('未知插件操作');
      const enabled=action==='enable';
      if(enabled)requireCompatible(p.meta);
      persist(p.builtin?builtinKey(id):id,p.builtin?{enabled}:{enabled,hash,zip:p.bytes.toString('base64'),installation:p.installation});
      p.enabled=enabled;
      return describe(p);
    }
  };
}
