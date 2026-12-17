import {createHash} from 'node:crypto';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {compatibility} from './compatibility.mjs';
import {validateCommands} from './agent/protocol.mjs';

export const packageLimit=1024*1024;
export const fingerprint=bytes=>createHash('sha256').update(bytes).digest('hex');
const allowed=['id','name','version','api','point','permissions','requires'];
const points=new Map([
  ['texture.export',new Set(['texture.read','download'])],
  ['workspace.command',new Set(['projects.list','download'])]
]);

export function validId(id){
  return typeof id==='string'&&/^[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*$/.test(id)&&id.length<=64&&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(id);
}

export function manifest(input){
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!allowed.includes(k)&&!(input.api===2&&k==='commands')))
    throw Error('清单不是有效的插件描述，或声明了未支持的字段');
  const {id,name,version,api,point,permissions:requested}=input;
  if(!validId(id)||/^(blender|aep)(\.|$)/.test(id))throw Error('插件 ID 无效或使用了保留前缀');
  if(typeof name!=='string'||name!==name.trim()||!name||name.length>64||/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name))
    throw Error('请提供有效的插件名称');
  if(typeof version!=='string'||!/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/.test(version))throw Error('插件版本需要三个数字段');
  const permissions=points.get(point);
  if(![1,2].includes(api)||!permissions)throw Error('插件版本或扩展点不受支持');
  if(!Array.isArray(requested)||requested.some(p=>!permissions.has(p))||new Set(requested).size!==requested.length)
    throw Error('插件申请了未知或重复的权限');
  compatibility(input.requires);
  return {id,name,version,api,point,permissions:requested,...(input.requires?{requires:input.requires}:{}),
    ...(api===2?{commands:validateCommands(input.commands)}:{})};
}

// Only two named in-memory entries. No extraction to the working directory, no install hooks.
export function parsePackage(bytes){
  if(bytes.length>packageLimit)throw Object.assign(Error('插件包超过 1 MiB'),{status:413});
  const remaining=new Map([['plugin.json',8192],['main.mjs',packageLimit]]);
  let files;
  try{
    files=unzipSync(bytes,{filter:entry=>{
      const limit=remaining.get(entry.name);
      if(!limit||!entry.originalSize||entry.originalSize>limit||entry.size>packageLimit||
         ![0,8].includes(entry.compression))throw Error('entry');
      remaining.delete(entry.name);
      return true;
    }});
  }catch{
    // Only inspect central-directory names. Never extract Python or enable a
    // Blender extension during an ordinary community ZIP upload.
    let native=false;
    try{
      unzipSync(bytes,{filter:entry=>{
        if(/(?:^|\/)(?:blender_manifest\.toml|__init__\.py)$/i.test(entry.name))native=true;
        return false;
      }});
    }catch{native=false;}
    if(native)throw Object.assign(Error('这是 Blender 扩展包。请通过原生模块桥接使用后台操作，交互菜单不能直接加载。'),
      {code:'blender_archive',status:400});
    throw Error('插件 ZIP 无效，根目录只能包含 plugin.json 和 main.mjs，且不能重复或超限');
  }
  if(remaining.size||!files['plugin.json']||!files['main.mjs']||files['plugin.json'].length>8192||
     files['main.mjs'].length>packageLimit)throw Error('缺少 plugin.json 或 main.mjs，或文件超限');
  const decode=buffer=>new TextDecoder('utf-8',{fatal:true}).decode(buffer);
  const meta=manifest(JSON.parse(decode(files['plugin.json'])));
  const source=decode(files['main.mjs']);
  if(!source.trim()||source.includes('\0'))throw Error('插件脚本无效');
  return {meta,source,hash:fingerprint(bytes)};
}
