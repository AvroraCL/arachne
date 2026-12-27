// Audio belongs to the project that received it. Only live, packed tracks
// can be read. Undo and redo keep their files, not a copy in each snapshot.
import {createWriteStream,lstatSync} from 'node:fs';
import {rename,rm} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {projectDir,currentProjectRevision,read} from './store.mjs';

const limit=64*1024**2;
const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
function audioPath(id,digest){
  if(typeof digest!=='string'||!/^[0-9a-f]{64}$/.test(digest))fail(400,'音频标识无效');
  return path.join(projectDir(id),'assets','audio-'+digest);
}
function packed(clip){
  const tracks=clip?.audio?[clip.audio]:clip?.sounds??[];
  return new Set(tracks.filter(t=>t.packed).map(t=>t.id));
}
function available(file){
  const info=lstatSync(file,{throwIfNoEntry:false});
  return info?.isFile()&&info.size>0&&info.size<=limit;
}
export function checkNewSounds(id,before,after){
  const old=packed(before);
  for(const key of packed(after)){
    if(!old.has(key)&&!available(audioPath(id,key)))fail(409,'请先将音频文件存入当前工程');
  }
}
export function trackFile(id,digest){
  const file=audioPath(id,digest);
  if(!packed(read(id).paint?.animation).has(digest)||!available(file))fail(404,'工程内缺少此音频，请重新关联');
  return file;
}
export async function storeTrack(req,id,digest,revision){
  const file=audioPath(id,digest);
  const check=()=>{
    if(String(currentProjectRevision(id))!==revision)fail(409,'工程已变化，请重新载入音频');
  };
  check();
  const length=Number(req.headers['content-length']);
  if(!Number.isSafeInteger(length)||length<1||length>limit)fail(413,'请选择不超过 64 MiB 的非空音频');
  const temp=file+'.'+randomUUID()+'.partial',hash=createHash('sha256');
  let total=0;
  async function* verify(){
    for await(const bytes of req){
      total+=bytes.length;
      if(total>length)fail(413,'音频超过声明大小');
      hash.update(bytes);
      yield bytes;
    }
  }
  try{
    await pipeline(verify(),createWriteStream(temp,{flags:'wx'}));
    if(total!==length||hash.digest('hex')!==digest)fail(400,'音频校验失败，请重新选择文件');
    check();
    // A verified re-link must also repair a truncated or corrupted local copy.
    await rename(temp,file);
  }finally{await rm(temp,{force:true});}
  return {id:digest,bytes:total};
}
