// SPDX-License-Identifier: GPL-3.0-only
// A portable preset carries only explicit references. Never resolve a file path
// from a BLK, an OBJ material, or a project.
import {unzipSync,Zip,ZipPassThrough} from 'three/addons/libs/fflate.module.js';
import {checkSupplement,readSkin,verifyReferences} from './wt-delivery-plan.mjs';
const limit=512*1024*1024;
const encode=o=>new TextEncoder().encode(JSON.stringify(o));
const decode=b=>new TextDecoder('utf-8',{fatal:true}).decode(b);
export async function fingerprint(b){
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
}
export async function readEntries(blob,accept,max=limit){
  if(blob.size>limit)throw Error('压缩包超过 512 MiB');
  const seen=new Set();
  let total=0;
  return unzipSync(new Uint8Array(await blob.arrayBuffer()),{filter:e=>{
    if(!accept(e.name))return false;
    total+=e.originalSize;
    if(total>max||seen.size>=256||seen.has(e.name.toLowerCase())||!e.originalSize||
      e.name.includes('..')||/[\\:\0]/.test(e.name)||e.name.startsWith('/')||['__proto__','constructor','prototype'].includes(e.name))
      throw Error('压缩包条目重复、过大或无效');
    seen.add(e.name.toLowerCase());
    return true;
  }});
}
export async function modelData(blob){
  const items=await readEntries(blob,n=>/\.(obj|mtl)$/i.test(n),60*1024*1024);
  function one(ext){
    const keys=Object.keys(items).filter(n=>n.toLowerCase().endsWith(ext));
    if(keys.length!==1)throw Error('载具 ZIP 需要一组 OBJ 和 MTL');
    return decode(items[keys[0]]);
  }
  const bytes=encode({obj:one('.obj'),mtl:one('.mtl')});
  if(bytes.length>64*1024*1024)throw Error('参考模型超过 64 MiB');
  return bytes;
}
export function checkPlane(bytes){
  checkSupplement(bytes);
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),u=i=>view.getUint32(i,true);
  const w=u(16),h=u(12);
  if([w,h].some(n=>n>4096||n&(n-1))||u(80)!==65||u(88)!==32||u(28)!==Math.log2(Math.max(w,h))+1)
    throw Error('专用图须为含完整 Mipmap 的阿拉克涅无损 32 位 DDS');
  return [w,h];
}
function members(fleet){
  const names=new Set();
  for(const a of fleet.assets)names.add(a.sha256+'.dds');
  for(const v of [fleet,...fleet.vehicles])if(v.model)names.add(v.model+'.model');
  return names;
}
export function validateFleet(doc,preset,enabled){
  if(!preset||preset.uvSha256!==doc.source.uvSha256||!doc.source.uvSha256)throw Error('原始 UV 指纹不符');
  if(preset.version!==(preset.skin?.fleet?2:1))throw Error('交付预设版本不符');
  const {plan}=readSkin(doc,preset.skin,enabled);
  verifyReferences(plan);
  return plan;
}
export async function readPreset(blob,doc,enabled){
  const json=blob.name?.toLowerCase().endsWith('.json');
  if(json&&blob.size>1048576)throw Error('预设超过 1 MiB');
  const files=json?{}:await readEntries(blob,n=>n==='preset.json'||/^[a-f0-9]{64}\.(model|dds)$/.test(n));
  if(!json&&(!files['preset.json']||files['preset.json'].length>1048576))throw Error('找不到有效的 preset.json');
  const preset=JSON.parse(json?await blob.text():decode(files['preset.json']));
  delete files['preset.json'];
  validateFleet(doc,preset,enabled);
  if(preset.version===2){
    const expected=members(preset.skin.fleet);
    if(expected.size!==Object.keys(files).length)throw Error('预设资源数量不符');
    for(const name of expected){
      const b=files[name];
      if(!b||await fingerprint(b)!==name.slice(0,64))throw Error('预设资源缺失或指纹不符');
      if(name.endsWith('.dds'))checkPlane(b);
    }
  }
  return {preset,files};
}
export function packPreset(preset,files){
  const parts=[];
  let total=0;
  const zip=new Zip((err,b)=>{if(err)throw err;total+=b.length;parts.push(b);});
  function add(name,b){
    if(!b)throw Error('缺少预设资源 '+name);
    const entry=new ZipPassThrough(name);
    zip.add(entry);
    entry.push(b,true);
  }
  const data=encode(preset);
  if(data.length>1048576)throw Error('预设配置超过 1 MiB');
  add('preset.json',data);
  for(const name of members(preset.skin.fleet))add(name,files[name]);
  zip.end();
  if(total>limit)throw Error('预设包超过 512 MiB');
  return new Blob(parts,{type:'application/zip'});
}
