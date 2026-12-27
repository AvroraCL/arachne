// Immutable distribution contract. Each gzip member is independently addressable.
// Only built-in modules: this also runs before the installed workbench starts.
import {createHash,createPublicKey,verify,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export const channels=['stable','preview'], maxIndex=12*1024**2, maxPackage=1536*1024**2;
export const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const asset=(channel,platform)=>'arachne-'+channel+'-'+platform;
export const sha=data=>createHash('sha256').update(data).digest('hex');
export const readJson=async file=>JSON.parse(await fs.readFile(file,'utf8'));
export function ensure(ok,msg='更新清单无效'){if(!ok)throw Error(msg);}
// Windows scanners can briefly hold the old state or a newly verified file.
// Retry only the same atomic rename. Never unlink the live destination.
export async function renameUpdate(from,to){
  for(let attempt=0;;attempt++){
    try{return await fs.rename(from,to);}
    catch(error){
      if(attempt>=10||!['EBUSY','EPERM','EACCES'].includes(error.code))throw error;
      await delay(Math.min(25*2**attempt,500));
    }
  }
}
export async function atomic(file,value){
  await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{
    await fs.writeFile(tmp,JSON.stringify(value),{flag:'wx',flush:true,mode:0o600});
    await renameUpdate(tmp,file);
  }catch(error){
    if(error.code!=='EEXIST')await fs.rm(tmp,{force:true}).catch(()=>{});
    throw error;
  }
}
export function compare(a,b){
  const parse=v=>{
    ensure(typeof v==='string'&&/^\d{1,6}\.\d{1,6}\.\d{1,6}(-(?:alpha|beta|rc)\.\d{1,6})?$/.test(v),'无法比较版本');
    const [core,preview]=v.split('-'),[name,n]=preview?.split('.')??['release','0'];
    return [...core.split('.').map(Number),['alpha','beta','rc','release'].indexOf(name),Number(n)];
  };
  const x=parse(a),y=parse(b);
  return x.map((n,i)=>Math.sign(n-y[i])).find(Boolean)??0;
}
export function checkPath(name){
  ensure(typeof name==='string'&&name.length<=512&&name.split('/').every(part=>part&&!/[. ]$|[\\:*?"<>|\x00-\x1f]|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)),'更新路径无效');
}
export function decode(bytes,host,channel){
  ensure(bytes.length<=maxIndex);
  const {payload,signature}=JSON.parse(bytes);
  ensure(typeof payload==='string'&&typeof signature==='string');
  const key=createPublicKey(host.updateKey);
  ensure(key.asymmetricKeyType==='ed25519'&&verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')),'更新签名无效');
  const m=JSON.parse(payload);
  ensure(m.protocol===1&&m.host===1&&m.storage===1&&Array.isArray(m.read)&&m.read.includes(1)&&m.read?.includes(2),'需完整安装新版桌面端，保留原环境');
  ensure(m.platform===host.platform&&channels.includes(m.channel)&&(!channel||channel===m.channel),'更新平台或渠道不符');
  ensure(typeof m.buildId==='string'&&uuid.test(m.buildId)&&typeof m.notes==='string'&&m.notes.length<=16000);
  compare(m.version,m.version);
  ensure(m.channel!=='stable'||!m.version.includes('-'));
  ensure(Array.isArray(m.files)&&m.files.length>0&&m.files.length<=40000);
  let offset=bytes.length+4,total=0;
  const names=new Set();
  const files=m.files.map(([name,size,hash,packed,exec])=>{
    checkPath(name);
    const key=name.normalize('NFC').toLowerCase();
    ensure(!names.has(key),'更新路径冲突');names.add(key);
    ensure(Number.isSafeInteger(size)&&size>=0&&size<=256*1024**2&&/^[a-f0-9]{64}$/.test(hash)
      &&Number.isSafeInteger(packed)&&packed>0&&typeof exec==='boolean');
    const file={name,size,hash,packed,exec,offset};
    offset+=packed;total+=size;return file;
  });
  ensure(offset<=maxPackage&&total<=3*1024**3);
  ensure(names.has('workbench/console/server.mjs')&&names.has('workspace-paths.json'),'工作台组件不完整');
  return {...m,files,bytes,total,length:offset};
}
export async function digest(file){
  const h=createHash('sha256');
  for await(const block of createReadStream(file))h.update(block);
  return h.digest('hex');
}
export async function walk(root,dir=''){
  const result=[];
  for(const e of await fs.readdir(path.join(root,dir),{withFileTypes:true})){
    const relative=dir?dir+'/'+e.name:e.name;
    checkPath(relative);
    if(e.isDirectory())result.push(...await walk(root,relative));
    else {ensure(e.isFile(),'不接受符号链接或特殊文件');result.push(relative);}
  }
  return result;
}
export async function verified(root,f){
  const file=path.join(root,f.name),s=await fs.lstat(file).catch(()=>null);
  return !!s?.isFile()&&s.size===f.size&&(!f.exec||process.platform==='win32'||(s.mode&0o111)!==0)&&await digest(file)===f.hash;
}
export async function checkTree(root,m){
  ensure((await fs.lstat(root)).isDirectory()&&(await walk(root)).length===m.files.length,'工作台文件数量变化');
  for(const f of m.files)ensure(await verified(root,f),'更新文件校验失败 · '+f.name);
}
export const stateFile=dir=>path.join(dir,'state.json');
export async function state(dir){
  const s=await readJson(stateFile(dir)).catch(e=>{if(e.code!=='ENOENT')throw e;return {active:'base'};});
  for(const key of ['active','previous','pending','trial'])ensure(s[key]===undefined||s[key]==='base'||uuid.test(s[key]),'更新状态无效');
  ensure(s.active);
  return s;
}
export async function slotInfo(dir,host,id,check=false){
  if(id==='base')return host;
  ensure(uuid.test(id));
  ensure((await fs.lstat(path.join(dir,'slots'))).isDirectory(),'版本目录异常');
  const root=path.join(dir,'slots',id);
  ensure((await fs.lstat(root)).isDirectory());
  const m=decode(await fs.readFile(path.join(root,'index.json')),host);
  ensure(m.buildId===id);
  if(check){
    const info=await readJson(path.join(root,'build-info.json'));
    ensure(info.buildId===id&&info.version===m.version&&info.platform===m.platform,'本地构建信息损坏');
    await checkTree(path.join(root,'workspace'),m);
  }
  return {version:m.version,buildId:id,notes:m.notes,channel:m.channel};
}
