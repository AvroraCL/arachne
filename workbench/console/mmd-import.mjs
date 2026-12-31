// Only staged uploads are readable. PMX texture references never become local paths.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {toonLook} from './public/toon-look.mjs';
import {decodeMesh} from './public/mesh-wire.mjs';
import {writer} from './mesh-glb.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {stageMultipartUpload} from './file-upload.mjs';
import {importModelProject} from './model-registration.mjs';
import {applyProjectRender} from './public/paint-delivery-options.mjs';

const execute=promisify(execFile);
async function tool(command,scratch,...args){
  try{
    return (await execute(paintToolsExecutable(),[command,scratch,...args],{
      env:command==='mmd-import'?{...process.env,ARACHNE_MMD_MESH:'AMP1'}:process.env,
      windowsHide:true,timeout:600000,maxBuffer:1024*1024
    })).stdout;
  }catch(e){
    throw Error(e.killed?'MMD 处理超时，请缩短导入帧数':e.stderr?.trim().slice(0,240)||'MMD 处理失败，请检查文件');
  }
}
function key(s){
  return path.posix.normalize(s.normalize('NFC').replaceAll('\\','/')).toLowerCase();
}
// Index only staged files, never filesystem paths. Legacy flat selections
// may omit directories, but a single leaf must not paint two distinct maps.
function textureLookup(parts,attachments){
  const exact=new Map(),byName=new Map(),requested=new Map();
  for(const file of attachments){
    exact.set(file.key,exact.has(file.key)?null:file);
    const name=path.posix.basename(file.key);
    if(!byName.has(name))byName.set(name,[]);
    byName.get(name).push(file);
  }
  for(const {texture,look} of parts){
    for(const name of [texture,look.sphere,look.ramp]){
      if(!name)continue;
      const ref=key(name),leaf=path.posix.basename(ref);
      if(!requested.has(leaf))requested.set(leaf,new Set());
      requested.get(leaf).add(ref);
    }
  }
  function find(name){
    const ref=key(name);
    if(exact.has(ref))return exact.get(ref);
    const leaf=path.posix.basename(ref),candidates=byName.get(leaf);
    if(!candidates||requested.get(leaf)?.size>1)return;
    if(candidates.length===1)return candidates[0];
    const matches=candidates.filter(file=>file.key.endsWith('/'+ref));
    if(matches.length===1)return matches[0];
  }
  return {find,hasFaceMap:byName.has('face.sdf.png')};
}
async function assemble(scratch,parts,attachments,report){
  const doc={asset:{version:'2.0',generator:'Arachne MMD / mmd-anim'},scene:0,scenes:[{nodes:[0]}],
    nodes:[{name:'MMD',mesh:0}],meshes:[{name:'MMD',primitives:[]}],materials:[],buffers:[{}],bufferViews:[],accessors:[]};
  const glb=writer(doc,Buffer.alloc(0)),seen=new Map(),missing=new Set();
  const maps=textureLookup(parts,attachments);
  async function texture(name){
    if(!name)return;
    const match=maps.find(name);
    if(!match){missing.add(name);return;}
    const {index,ext}=match;
    if(seen.has(index))return seen.get(index);
    let file='attachment-'+index;
    if(ext==='bmp'||ext==='tga'||ext==='sph'||ext==='spa'){
      const magic=await fs.open(path.join(scratch,file),'r');
      const signature=Buffer.alloc(2);
      try{await magic.read(signature);}finally{await magic.close();}
      if(![0x8950,0xffd8].includes(signature.readUInt16BE())){
        await tool('mmd-texture',scratch,String(index),signature.toString()==='BM'?'bmp':'tga');
        file='decoded-'+index+'.png';
      }
    }
    const data=await fs.readFile(path.join(scratch,file));
    const png=data.length>=24&&data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
    if(!png&&!(data[0]===255&&data[1]===216))throw Error('贴图格式不符 '+name);
    const source=(doc.images??=[]).push({bufferView:glb.append(data),mimeType:png?'image/png':'image/jpeg'})-1;
    const id=(doc.textures??=[]).push({source})-1;
    seen.set(index,id);return id;
  }
  const suffixes=new Map(),surfaces=new Map();
  const faceMap=maps.hasFaceMap?await texture('face.sdf.png'):undefined;
  for(const part of parts){
    // GLB registration replaces reserved object keys. Apply the same fallback
    // before binding the toon settings, including any collision with a real name.
    const raw=part.name.trim();
    const base=!raw||['constructor','prototype','__proto__'].includes(raw)?'材质 '+(surfaces.size+1):raw;
    let name=base;
    if(surfaces.has(base)){
      let i=suffixes.get(base)??2;
      do{name=base+' '+i++;}while(surfaces.has(name));
      suffixes.set(base,i);
    }
    const index=await texture(part.texture);
    const {sphere,ramp,role,width,...style}=part.look;
    surfaces.set(name,{role,width});
    const toon={...style,role,sphere:await texture(sphere),ramp:await texture(ramp),faceMap};
    const pbr={baseColorFactor:part.color,metallicFactor:0,roughnessFactor:.85};
    if(index!==undefined)pbr.baseColorTexture={index};
    const material=doc.materials.push({name,extras:{arachneToon:toon},doubleSided:part.doubleSided,pbrMetallicRoughness:pbr,
      alphaMode:part.color[3]<1?'BLEND':index!==undefined?'MASK':'OPAQUE'})-1;
    doc.meshes[0].primitives.push({material,attributes:{
      POSITION:glb.attribute(part.positions,'VEC3',5126),NORMAL:glb.attribute(part.normals,'VEC3',5126),
      _ARACHNE_EDGE:glb.attribute(part.factors,'VEC2',5126),TEXCOORD_0:glb.attribute(part.uvs??part.uv,'VEC2',5126)},indices:glb.attribute(part.indices,'SCALAR',5125)});
  }
  report.textures=seen.size;
  report.missingTextures=[...missing];
  const input=path.join(scratch,'incoming.glb');
  await fs.writeFile(input,glb.finish(),{flag:'wx'});
  report.materials=Object.fromEntries(surfaces);
  report.faceMap=faceMap!==undefined;
  return input;
}

async function readMesh(scratch,report){
  // Older helpers ignore the AMP1 request and still write JSON.
  if(!Object.hasOwn(report,'meshEncoding'))return JSON.parse(await fs.readFile(path.join(scratch,'mesh.json'),'utf8'));
  if(report.meshEncoding!=='AMP1')throw Error('MMD 网格格式不受支持');
  delete report.meshEncoding;
  try{
    const bytes=await fs.readFile(path.join(scratch,'mesh.amp'));
    const buffer=bytes.byteLength===bytes.buffer.byteLength?bytes.buffer:bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
    const {parts}=decodeMesh(buffer);
    if(!parts?.length||parts[0].encoding!=='mmd32'||parts.some(p=>typeof p.name!=='string'||
      typeof p.texture!=='string'||!p.look||p.color?.length!==4))throw Error();
    return parts;
  }catch{throw Error('MMD 网格数据不完整');}
}

export async function receiveMmd({scratch,parts,contentType,limit,url,current}){
  const check=()=>{if(!current())throw Error('MMD 插件已停用或请求已取消');};
  const frames=url.searchParams.has('frames')?Number(url.searchParams.get('frames')):null;
  const physics=url.searchParams.get('physics')??'1';
  if(!['0','1'].includes(physics)||frames!==null&&(!Number.isSafeInteger(frames)||frames<1||frames>100000))
    throw Error('请检查物理设置和帧数');
  const files=await stageMultipartUpload(parts,scratch,contentType,'mmd',2048,'请使用 MMD 导入面板',limit,'素材超出导入预算');
  if(files.model.length!==1||Object.values(files).some(a=>a.includes(null))||files.pose.length&&files.motion.length)
    throw Error('请选择一个 PMX 和至多一份动作或姿态');
  const packed=!!files.audio?.length;
  if(files.sound[0]?.bytes>1024*1024)throw Error('配乐信息过大');
  if(packed&&(!files.sound.length||!files.audio[0].bytes||files.audio[0].bytes>64*1024**2))
    throw Error('请选择不超过 64 MiB 的音频及对应音轨');
  for(const [kind,ext] of Object.entries({model:'pmx',motion:'vmd',camera:'vmd',pose:'vpd',sound:'json'})){
    const item=files[kind][0];if(!item)continue;
    if(!item.bytes||!item.name.toLowerCase().endsWith('.'+ext))throw Error('文件类型不匹配 '+kind);
    if(kind!=='model')await fs.rename(path.join(scratch,kind+'-0'),path.join(scratch,kind+'.'+ext));
  }
  const attachments=files.attachment.map(({name},index)=>{
    const ext=path.extname(name).slice(1).toLowerCase();
    if(!['png','jpg','jpeg','bmp','tga','sph','spa'].includes(ext))throw Error('贴图仅支持 PNG、JPEG、BMP、TGA、SPH、SPA');
    return {key:key(name),index,ext};
  });
  const read=async name=>JSON.parse(await fs.readFile(path.join(scratch,name+'.json'),'utf8'));
  check();
  await fs.writeFile(path.join(scratch,'options.json'),JSON.stringify({physics:physics==='1',frames}),{flag:'wx'});
  const report=JSON.parse(await tool('mmd-import',scratch));
  check();
  const input=await assemble(scratch,await readMesh(scratch,report),attachments,report);
  const clip=await read('clip');
  clip.toon=toonLook(report.head??'',report.materials);
  if(files.sound.length){
    const sound=await read('sound');
    const {id,name,peaks,duration}=sound;
    if(packed){
      if(typeof id!=='string'||!/^[0-9a-f]{64}$/.test(id))throw Error('配乐标识无效');
      // The native fork verifies these bytes against the track digest before publishing.
      const assets=path.join(scratch,'paint-maps');
      await fs.mkdir(assets,{recursive:true});
      await fs.rename(path.join(scratch,'audio-0'),path.join(assets,'audio-'+id));
    }
    clip.sounds=[{id,name,peaks,duration,start:1,volume:.75,muted:false,...(packed?{packed:true}:{})}];
  }
  const name=path.parse(files.model[0].name).name.trim().slice(0,80)||'MMD';
  check();
  const doc=await importModelProject(input,scratch,'glb',{name,workingColorSpace:'srgb',preserveTextures:!!report.textures,stagedAssets:packed,initialize(doc){
    check();
    applyProjectRender(doc.paint,{op:'animation',clip});
    const v=clip.tracks.find(t=>t.kind==='camera')?.keys[0]?.values;
    if(v)doc.paint.renderCamera={eye:v.slice(0,3),target:v.slice(3,6),up:v.slice(6,9),
      fov:v[9],orthoHeight:v[10],projection:v[11]?'orthographic':'perspective'};
  }});
  return {id:doc.id,revision:doc.revision,report};
}
