import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {check,firstListHint,object,problem,validHash} from './protocol.mjs';

const maxRecords=4096;
export function directory(root,name){
  const dir=path.join(root,name);
  if(!fs.existsSync(dir))fs.mkdirSync(dir,{mode:0o700});
  const s=fs.lstatSync(dir);
  if(!s.isDirectory()||s.isSymbolicLink()||path.dirname(fs.realpathSync(dir))!==fs.realpathSync(root))
    throw problem('unsafe_path','插件目录不能重定向');
  return dir;
}
export function writeRecord(root,id,value){
  const file=path.join(root,id+'.json'),temp=path.join(root,randomUUID()+'.tmp');
  const json=JSON.stringify(value);
  check(Buffer.byteLength(json)<=4*1024**2,'任务回执超过 4 MiB');
  try{
    fs.writeFileSync(temp,json,{flag:'wx',mode:0o600,flush:true});
    fs.renameSync(temp,file);
  }finally{fs.rmSync(temp,{force:true});}
}
export function readRecord(root,id){
  const file=path.join(root,id+'.json');
  if(!fs.existsSync(file))return;
  const info=fs.lstatSync(file);
  if(!info.isFile()||info.isSymbolicLink()||info.size>4*1024**2)
    throw problem('unsafe_path','任务记录不是普通文件或超限');
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
export function validPath(file){
  return typeof file==='string'&&file.length>0&&file.length<=500&&file.split('/').every(s=>
    s.length>0&&s.length<=230&&!/[<>:"\\|?*\x00-\x1f]/.test(s)&&!/[. ]$/.test(s)&&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s));
}
export function expectations(value){
  if(value===undefined)return null;
  check(object(value)&&Object.keys(value).length>0&&Object.keys(value).length<=maxRecords,
    'expected 需要文件与 SHA-256 映射','expected');
  for(const [file,hash] of Object.entries(value)){
    check(validPath(file)&&validHash(hash),'验收清单需要相对文件名和小写 SHA-256','expected');
  }
  return value;
}
async function inventory(root,signal){
  const names=[],base=await fs.promises.realpath(root);
  async function walk(folder,prefix,depth){
    check(depth<=8,'输出层级过深');
    const folderInfo=await fs.promises.lstat(folder);
    check(folderInfo.isDirectory()&&!folderInfo.isSymbolicLink(),'输出目录不能重定向');
    for(const entry of await fs.promises.readdir(folder,{withFileTypes:true})){
      signal?.throwIfAborted();
      const name=prefix+entry.name,full=path.join(folder,entry.name);
      check(validPath(name)&&!entry.isSymbolicLink(),'无效的输出路径');
      const rel=path.relative(base,await fs.promises.realpath(full));
      check(!path.isAbsolute(rel)&&!rel.startsWith('..'+path.sep)&&rel!=='..','文件不在任务目录内');
      if(entry.isDirectory())await walk(full,name+'/',depth+1);
      else{
        check(entry.isFile()&&names.length<maxRecords,'只接受有限数量的普通文件');
        names.push(name);
      }
    }
  }
  await walk(root,'',0);
  return names.sort();
}
export async function scanArtifacts(root,files,signal){
  check(Array.isArray(files)&&files.length<=maxRecords&&files.every(validPath),'产物清单无效');
  const names=await inventory(root,signal),listed=new Set(files);
  check(listed.size===files.length&&listed.size===names.length&&names.every(name=>listed.has(name)),'产物和清单不一致');
  const rows=[];
  let total=0;
  for(const name of names){
    const file=path.join(root,name),stat=await fs.promises.lstat(file);
    total+=stat.size;
    check(stat.isFile()&&stat.nlink===1&&stat.size>0&&total<=8*1024**3,'产物为空、存在硬链接或总计超过 8 GiB');
    const hash=createHash('sha256');
    for await(const block of fs.createReadStream(file,{signal,highWaterMark:1024**2}))hash.update(block);
    const after=await fs.promises.lstat(file);
    check(stat.ino===after.ino&&stat.size===after.size&&stat.mtimeMs===after.mtimeMs,'校验时产物发生变化');
    rows.push({path:name,size:stat.size,sha256:hash.digest('hex')});
  }
  return rows;
}

export function compareArtifacts(actual,expected){
  const byName=new Map(actual.map(f=>[f.path,f.sha256]));
  if(!expected)return {method:'sha256',matched:actual.length,total:actual.length,expected:false,mismatches:[]};
  const wanted=Object.entries(expected),mismatches=[];
  for(const [file,digest] of wanted){
    if(byName.get(file)!==digest)mismatches.push(file);
  }
  return {method:'sha256',matched:wanted.length-mismatches.length,total:wanted.length,expected:true,mismatches};
}
export function repository(data){
  const root=directory(data,'plugin-agent-v1');
  const dir=name=>directory(root,name);
  const paths={plans:dir('plans'),jobs:dir('jobs'),stage:dir('stage'),out:dir('artifacts'),native:dir('native')};
  function oneTimeHint(client='local-cli'){
    const marker=client==='local-cli'?'first-list':'first-list-'+createHash('sha256').update(client).digest('hex');
    try{
      fs.writeFileSync(path.join(root,marker),new Date().toISOString(),{flag:'wx',mode:0o600});
      return {hint:firstListHint};
    }catch(error){
      if(error.code==='EEXIST')return {};
      throw error;
    }
  }
  function read(kind,id){
    check(validHash(id),'无效的任务或计划 ID');
    return readRecord(paths[kind],id);
  }
  function put(kind,id,value){
    check(validHash(id),'无效的任务或计划 ID');
    writeRecord(paths[kind],id,value);
  }
  function records(kind){
    return fs.readdirSync(paths[kind]).filter(name=>/^[0-9a-f]{64}\.json$/.test(name)).map(name=>name.slice(0,-5));
  }
  return {paths,read,put,records,oneTimeHint};
}
