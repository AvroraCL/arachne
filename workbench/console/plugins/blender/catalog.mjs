import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import exporters from './exporters.json' with {type:'json'};

export function problem(message,status=400){
  return Object.assign(Error(message),{status});
}

export function absolute(file){
  return typeof file==='string'&&path.isAbsolute(file)&&!file.includes('\0')&&
    (process.platform!=='win32'||/^[a-z]:[\\/][^:]*$/i.test(file));
}

async function entries(dir){
  try{
    const stat=await fs.lstat(dir);
    return stat.isDirectory()?await fs.readdir(dir,{withFileTypes:true}):[];
  }catch(error){
    if(error.code==='ENOENT')return [];
    throw error;
  }
}

// Read just the labels from source. Never import an extension or launch Blender to build the catalog.
function labels(module,source,manifest){
  const info=/^bl_info\s*=\s*\{/m.exec(source);
  if(!info&&!manifest)return;
  const block=info?source.slice(info.index,info.index+8192).split(/\r?\n\}/,1)[0]:'';
  const clean=(value,limit)=>value?.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,limit);
  const field=key=>new RegExp('["\']'+key+'["\']\\s*:\\s*(["\'])(.*?)\\1').exec(block)?.[2];
  const toml=key=>new RegExp('^\\s*'+key+'\\s*=\\s*(["\'])(.*?)\\1','m').exec(manifest)?.[2];
  const version=toml('version')||/["']version["']\s*:\s*[\[(]([\d,\s]+)[\])]/.exec(block)?.[1].match(/\d+/g)?.join('.');
  return {
    name:clean(toml('name')||field('name'),96)||module,
    version:clean(version,48)||'0.0.0',
    category:clean(field('category'),80)||'Blender',
    description:clean(toml('tagline')||field('description'),400)||''
  };
}

async function bundledRoots(executable){
  const dir=path.dirname(executable);
  const shared=process.platform==='darwin'&&path.basename(dir)==='MacOS'?path.join(dir,'../Resources'):
    process.platform==='linux'&&['/usr/bin','/usr/local/bin'].includes(dir)?path.join(dir,'../share/blender'):dir;
  const versions=(await entries(shared)).filter(e=>e.isDirectory()&&/^\d+\.\d+$/.test(e.name))
    .map(e=>e.name).sort((a,b)=>b.localeCompare(a,'en',{numeric:true}));
  for(const version of versions){
    const scripts=path.join(shared,version,'scripts');
    const roots=(await entries(scripts)).filter(e=>e.isDirectory()&&['addons_core','addons'].includes(e.name));
    if(roots.length)return roots.map(e=>path.join(scripts,e.name));
  }
  return [];
}

async function candidates(executable,userRoots,extensions){
  const catalog=new Map(),seen=new Set();
  const roots=executable?await bundledRoots(executable):[];
  // In Blender 5 these exporters moved from Python add-ons into the application.
  // Keep the historic IDs, but expose only our fixed export settings.
  const version=roots.length?path.basename(path.dirname(path.dirname(roots[0]))):'';
  if(/^5\.[0-9]+$/.test(version)){
    for(const [module,profile] of Object.entries(exporters)){
      if(!profile.native)continue;
      const id='blender.'+module;
      catalog.set(id,{id,module,version,source:'bundled',entry:'exporters.json',native:profile.native});
    }
  }
  if(executable&&extensions)roots.push(extensions.root);
  for(const dir of [...roots,...userRoots]){
    const key=process.platform==='win32'?dir.toLowerCase():dir;
    if(seen.has(key))continue;
    seen.add(key);
    const source=roots.includes(dir)?'bundled':'user';
    for(const file of await entries(dir)){
      const packaged=file.isDirectory();
      if(!packaged&&!(file.isFile()&&file.name.endsWith('.py')))continue;
      const module=packaged?file.name:file.name.slice(0,-3);
      if(!/^[a-zA-Z][a-zA-Z0-9_]{0,49}$/.test(module))continue;
      if(dir===extensions?.root&&(!packaged||!extensions.modules.includes(module)))continue;
      const id=(source==='bundled'?'blender.':'blender.user.')+module.toLowerCase();
      const entry=packaged?path.join(file.name,'__init__.py'):file.name;
      // Never silently resolve case collisions or competing user roots by search order.
      catalog.set(id,catalog.has(id)?null:{id,dir,source,module,entry,root:file.name});
    }
  }
  return [...catalog.values()].filter(Boolean);
}

async function snapshot(item,stage,signal,capture){
  const {dir,entry,root,module,id,source}=item;
  const digest=createHash('sha256').update(id+'\0');
  if(item.native){
    const bytes=Buffer.from(JSON.stringify({version:item.version,profile:exporters[module]}));
    if(capture)capture.bytes=bytes;
    return {id,module,source,hash:digest.update(bytes).digest('hex'),nativeExport:true,
      name:item.native.name,category:'Import-Export',description:'Blender '+item.native.name+' export',version:item.version+'.0'};
  }
  let total=0,count=0,main='',manifest='';
  async function visit(rel,depth){
    signal?.throwIfAborted();
    if(++count>6144||depth>24)throw problem('插件包含过多文件');
    const file=path.join(dir,rel);
    const stat=await fs.lstat(file);
    if(stat.isDirectory()){
      if(stage)await fs.mkdir(path.join(stage,rel));
      for(const child of (await fs.readdir(file)).sort()){
        if(child==='__pycache__'||child.endsWith('.pyc')||child.endsWith('.pyo'))continue;
        await visit(path.join(rel,child),depth+1);
      }
      return;
    }
    if(!stat.isFile()||(total+=stat.size)>256*1024*1024)throw problem('插件包含链接或体积过大');
    const bytes=await fs.readFile(file,{signal});
    digest.update(rel.split(path.sep).join('/')+'\0'+bytes.length+'\0').update(bytes);
    if(stage)await fs.writeFile(path.join(stage,rel),bytes,{flag:'wx',signal});
    if(rel===entry){
      main=bytes.subarray(0,65536).toString('utf8');
      if(capture)capture.bytes=bytes;
    }
    if(rel===path.join(root,'blender_manifest.toml'))manifest=bytes.subarray(0,8192).toString('utf8');
  }
  if(!await fs.lstat(path.join(dir,entry)).then(s=>s.isFile(),()=>false))return;
  await visit(root,0);
  const meta=labels(module,main,manifest);
  if(meta)return {id,module,source,hash:digest.digest('hex'),...meta};
}

export function nativeCatalog(executable,userRoots,extensions){
  if(!absolute(executable)||!/^blender(?:\.exe)?$/i.test(path.basename(executable)))
    throw problem('请在本机配置 Blender 可执行文件的绝对路径');
  return buildCatalog(executable,userRoots,extensions);
}

// Static user module discovery must also work before installing a runtime.
export function userAddonCatalog(userRoots){
  const {discover,lookup}=buildCatalog(null,userRoots);
  return {discover,lookup};
}

function buildCatalog(executable,userRoots,extensions){
  if(!Array.isArray(userRoots)||userRoots.some(root=>!absolute(root)))
    throw problem('Blender 扩展目录必须是本机绝对路径');
  const roots=userRoots.map(root=>path.resolve(root));
  let cached,expires=0,pending;
  async function scan(){
    const queue=await candidates(executable,roots,extensions),list=[];
    await Promise.all(Array.from({length:8},async()=>{
      while(queue.length){
        const item=queue.pop();
        try{
          const plugin=await snapshot(item);
          if(plugin)list.push(plugin);
        }catch(error){
          if(!error.status&&!['ENOENT','EACCES','EPERM'].includes(error.code))throw error;
        }
      }
    }));
    return list.sort((a,b)=>a.id.localeCompare(b.id));
  }
  async function discover({refresh=false}={}){
    if(!refresh&&Date.now()<expires)return structuredClone(cached);
    pending??=scan().then(list=>{
      cached=list;
      expires=Date.now()+30000;
      return list;
    }).finally(()=>{pending=undefined;});
    return structuredClone(await pending);
  }
  async function stagePlugin(id,hash,stage,signal,capture){
    const item=(await candidates(executable,roots,extensions)).find(candidate=>candidate.id===id);
    if(!item)throw problem('找不到指定的本机 Blender 插件',404);
    if(item.source==='user'&&!hash)throw problem('请先确认本机用户插件的 SHA-256 摘要',403);
    // Only copy the selected add-on. The exact bytes hashed here become the Blender import tree.
    const plugin=await snapshot(item,stage,signal,capture);
    if(!plugin)throw problem('无法读取 Blender 插件入口',404);
    if(hash!==undefined&&hash!==plugin.hash)throw problem('插件内容已变更，请重新确认摘要',409);
    return {...plugin,entry:item.entry};
  }
  async function source(id,{hash,offset=0,limit=16384}={}){
    if(!hash)throw problem('请先核对插件摘要',403);
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<4||limit>65536)
      throw problem('无效的源码分页范围');
    const capture={};
    const plugin=await stagePlugin(id,hash,null,undefined,capture);
    const {bytes}=capture;
    const continuation=i=>(bytes[i]&0xc0)===0x80;
    if(offset>bytes.length||continuation(offset))throw problem('偏移量必须在 UTF-8 字符边界上');
    let end=Math.min(offset+limit,bytes.length);
    while(end>offset&&continuation(end))end--;
    try{
      const source=new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(offset,end));
      if(!source&&offset!==bytes.length)throw Error();
      return {file:plugin.entry.split(path.sep).join('/'),source,offset,
        next_offset:end===bytes.length?null:end,total_bytes:bytes.length,hash:plugin.hash};
    }catch{throw problem('该插件入口不是有效的 UTF-8 文本');}
  }
  async function lookup(id,signal){
    const selected=(await candidates(executable,roots,extensions)).find(item=>item.id===id);
    return selected?await snapshot(selected,null,signal):undefined;
  }
  return {discover,stagePlugin,source,lookup};
}
