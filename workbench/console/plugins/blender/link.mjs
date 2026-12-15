// The manager can register a cached native addon using a tiny reference ZIP.
// It has no install hook, path, executable code or user-provided display name.
import {zipSync,unzipSync,strToU8} from 'three/addons/libs/fflate.module.js';
import {check,validHash,keysOnly} from '../agent/protocol.mjs';

const format='arachne.blender/1';
function reference({id,hash}){
  check(typeof id==='string'&&/^blender\.[a-z][a-z0-9_]{0,49}$/.test(id)&&validHash(hash),'原生插件引用无效');
  return {id,hash};
}
export function blenderLink(module){
  return zipSync({'blender.json':strToU8(JSON.stringify({format,...reference(module)}))},{level:0});
}
export function readBlenderLink(bytes){
  if(bytes.length>2048)return;
  let files,entries=0;
  try{
    files=unzipSync(bytes,{filter:entry=>{
      entries++;
      return entry.name==='blender.json'&&entry.compression===0&&entry.originalSize<=512&&entry.size===entry.originalSize;
    }});
  }catch{return;}
  if(!files['blender.json'])return;
  check(entries===1,'原生插件引用包只能包含一个文件');
  const ref=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(files['blender.json']));
  keysOnly(ref,['format','id','hash']);
  check(ref.format===format,'未知的原生插件引用格式');
  return reference(ref);
}
