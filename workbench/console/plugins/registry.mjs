import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {parsePackage,validId,packageLimit} from './package.mjs';

const conflict=message=>Object.assign(Error(message),{status:409});
const describe=p=>({...p.meta,hash:p.hash,enabled:p.enabled,builtin:p.builtin});

// The workbench already owns an exclusive lease on its data directory. Each
// mutation persists one complete record before changing the in-memory catalog.
export function registry(data,bundled){
  const root=path.join(data,'plugins-v1');
  const entries=new Map(bundled.entries.map(p=>[p.meta.id,{...p,builtin:true,enabled:true}]));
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
  function installed(bytes,enabled){
    return {...parsePackage(bytes),enabled,builtin:false,bytes};
  }
  function restore(id){
    if(bundled.unavailable.has(id))return;
    const builtin=entries.get(id);
    try{
      const stat=fs.lstatSync(file(id));
      if(!stat.isFile()||stat.size>2*packageLimit)throw Error('存档无效');
      const saved=JSON.parse(fs.readFileSync(file(id),'utf8'));
      if(typeof saved.enabled!=='boolean')throw Error('状态无效');
      if(builtin){
        if(saved.zip!==undefined)throw Error('用户包不能覆盖内置插件');
        builtin.enabled=saved.enabled;
      }else{
        const entry=installed(Buffer.from(saved.zip,'base64'),saved.enabled);
        if(entry.meta.id!==id||entry.hash!==saved.hash)throw Error('文件名或校验值不符');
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
        if(name.endsWith('.json')&&validId(name.slice(0,-5)))restore(name.slice(0,-5));
      }
    }catch{errors.push('无法安全读取插件目录');for(const p of entries.values())p.enabled=false;}
  }
  return {
    list:()=>({plugins:[...entries.values()].map(describe),errors}),
    get(id){return entries.get(id);},
    install(bytes){
      const p=installed(bytes,false),{id}=p.meta;
      if(entries.has(id)||bundled.unavailable.has(id)||fs.existsSync(file(id)))throw conflict('插件 ID 已存在，请先核对已安装版本');
      persist(id,{enabled:false,hash:p.hash,zip:bytes.toString('base64')});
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
      persist(id,p.builtin?{enabled}:{enabled,hash,zip:p.bytes.toString('base64')});
      p.enabled=enabled;
      return describe(p);
    }
  };
}
