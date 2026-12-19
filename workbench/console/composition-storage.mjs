// Media are immutable per-project files. Project history records the edit
// list and digests, never another copy of the audio, plates or mesh.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {duration,blankComposition,openComposition,validateComposition,validAsset} from './public/composition-project.mjs';
import {fitLayers} from './public/composition-edit.mjs';
import {commit,read,projectDir} from './store.mjs';

const limit=512*1024**2;
const validDigest=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const mediaPath=(id,sha)=>path.join(projectDir(id),'assets','composition-'+sha);

export function compositionFile(id,sha){
  if(validDigest(sha)&&Object.values(read(id).composition?.hashes??{}).includes(sha))return mediaPath(id,sha);
  throw Object.assign(Error('工程内没有此合成素材'),{status:404});
}

async function storeMedia(id,bytes){
  const sha=createHash('sha256').update(bytes).digest('hex');
  const target=mediaPath(id,sha);
  if((await fs.stat(target).catch(()=>null))?.size!==bytes.length){
    const tmp=target+'.'+randomUUID();
    try{
      await fs.writeFile(tmp,bytes,{flag:'wx'});
      await fs.rename(tmp,target);
    }finally{await fs.rm(tmp,{force:true});}
  }
  return sha;
}

export async function saveComposition(req,id,revision,body,mode='full'){
  const current=read(id);
  if(current.revision!==revision)throw Object.assign(Error('工程已更新，请重新载入'),{status:409});
  let project;
  const hashes={};
  const shotsOnly=mode==='shots'||mode===true;
  const patchMode=mode==='patch';
  let layersProvided=false;
  if(req.headers['content-type']==='application/zip'){
    const parts=[];let size=0;
    for await(const part of req){
      if((size+=part.length)>limit)throw Error('合成文件超过 512 MiB');
      parts.push(part);
    }
    const result=await openComposition(new Blob(parts),unzipSync);
    project=result.project;
    for(const [name,bytes] of Object.entries(result.assets))hashes[name]=await storeMedia(id,bytes);
  }else{
    project=await body(req,2*1024**2);
    if(shotsOnly||patchMode){
      const base=current.composition??{...blankComposition().project,name:current.name.slice(0,120)};
      if(base.profile!=='layers')throw Error('此合成已有专用特效镜头，无法替换为三维镜头');
      if(shotsOnly){
        if(!Array.isArray(project?.shots)||!project.shots.length)throw Error('请提供三维镜头');
        project={...base,layers:structuredClone(base.layers),shots:project.shots};
      }else{
        layersProvided=project?.layers!==undefined;
        const next={...base,layers:structuredClone(base.layers),shots:structuredClone(base.shots)};
        for(const key of ['name','width','height','fps','background','length']){
          if(project?.[key]!==undefined)next[key]=project[key];
        }
        if(project?.shots!==undefined)next.shots=project.shots;
        if(layersProvided)next.layers=project.layers;
        project=next;
      }
      delete project.hashes;
      if(Buffer.byteLength(JSON.stringify(project))>2*1024**2)throw Error('合成清单超过 2 MiB');
    }
    const assets={};
    for(const [name,sha] of Object.entries(current.composition?.hashes??{})){
      if(!validAsset(name)||!validDigest(sha))throw Error('合成素材登记无效');
      hashes[name]=sha;
      const file=mediaPath(id,sha);
      // Only motion samples need to be read to validate keyframe edits.
      assets[name]=name.startsWith('motion')?new Uint8Array(await fs.readFile(file)):{length:(await fs.stat(file)).size};
    }
    validateComposition(project,assets);
    if((shotsOnly||(patchMode&&!layersProvided))&&current.composition)fitLayers(project,duration(current.composition));
  }
  return commit(id,revision,doc=>{
    doc.composition={...project,hashes};
    return doc;
  },current.composition?'编辑视频序列':'创建动画合成');
}
