import {paintChannels,channelSpecs} from './public/paint-channels.mjs';
import {textureLayout,tileMap,tileSize} from './public/texture-layout.mjs';
import {projectDir} from './store.mjs';
import {spawn} from 'node:child_process';
import {pipeline} from 'node:stream/promises';
import fs from 'node:fs';
import {scratchRoot} from './workbench-scratch.mjs';
import path from 'node:path';
import {paintToolsExecutable} from './paint-tools.mjs';
import {livePaintInput,textureSetDocument,tileBasePreview} from './paint.mjs';
import {preparePaintGeometry} from './project-model.mjs';

// The browser selects a registered page. Never take a path, asset ID or
// output size from the request, and do not rebuild shared scene geometry.
function tileInput(doc,{textureSet,channel,tile,inspectionPixels,strokeBase}){
  const scalar=channelSpecs[channel].type==='scalar';
  if(!Number.isInteger(tile)||inspectionPixels!==undefined||(!scalar&&strokeBase===true)||
    (textureSet!==undefined&&typeof textureSet!=='string'))throw Error('需要已登记的瓦片');
  const layout=textureLayout(doc,textureSet??doc.source.material);
  const page=layout.tiles.find(t=>t.number===tile);
  const id=strokeBase===true?page?.layers?.find(l=>l.channel===channel)?.source:tileMap(page,channel)?.asset;
  const file='paint-'+id+'.png';
  if(typeof id!=='string'||!/^[a-f0-9]{64}$/.test(id)||doc.paint.assets[id]?.file!==file)
    throw Error('瓦片缺少已登记的通道贴图');
  return {channel,[scalar?'scalarTile':'rgbTile']:{id,size:tileSize(layout,tile),file:path.join(projectDir(doc.id),'assets',file)}};
}

// One atlas at a time across all windows. Never return a partial file on a
// revision race, and keep the compressed image out of the server JS heap.
let running=null;
export async function exportChannel(doc,body,res,current){
  if(running)throw Error('另一个贴图导出仍在进行');
  if(body.revision!==doc.revision)throw Error('工程已更新，请重新导出');
  if(!paintChannels.includes(body.channel))
    throw Error('无效的贴图通道');
  const samples=body.inspectionPixels;
  const tile=body.tile===undefined?null:tileInput(doc,body);
  if(!tile&&samples!==undefined){
    if(body.channel!=='color'||!Array.isArray(samples)||!samples.length||samples.length>16384||
      samples.some(n=>!Number.isSafeInteger(n)||n<0||n>=8192**2))throw Error('8K 采样位置无效');
  }else if(!tile){
    const layout=doc.paint.textureLayout?.[body.textureSet??doc.source.material];
    if(layout?.size!==8192&&!layout?.tiles.some(t=>t.size===8192))throw Error('请先选择 8K 纹理集');
  }
  if(!tile&&(doc.source.format!=='glb'||doc.source.preservedSurface))throw Error('8K 烘焙需要已登记的 GLB 模型');
  const controller=new AbortController(),{signal}=controller;
  const cancel=()=>{if(!res.writableEnded)controller.abort();};
  res.on('close',cancel);
  running=controller;
  let dir,child;
  try{
    await using base=tile?null:await tileBasePreview(doc,body);
    let json;
    if(tile)json=JSON.stringify(tile);
    else{
      const scoped=base?.view??textureSetDocument(doc,body.textureSet);
      const input=livePaintInput(scoped,{revision:body.revision,format:'pbr8',resolution:4096});
      if(base)Object.assign(input.assets,base.assets);
      const {source,surfaceSources}=await preparePaintGeometry(scoped,{signal});
      signal.throwIfAborted();
      json=JSON.stringify({...input,source,surfaceSources,modeling:doc.modeling,
        registration:doc.source,channel:body.channel,inspectionPixels:samples});
    }
    dir=await fs.promises.mkdtemp(path.join(scratchRoot(),'arachne-tex-'));
    const file=path.join(dir,'channel.png');
    child=spawn(paintToolsExecutable(),['texture-export'],{stdio:['pipe','pipe','pipe'],windowsHide:true,signal});
    let error='';
    child.stderr.on('data',chunk=>{if(error.length<2048)error+=chunk;});
    const done=new Promise((resolve,reject)=>{
      child.on('error',reject);
      child.on('close',code=>code===0?resolve():reject(Error(error.trim()||'贴图导出失败')));
    });
    child.stdin.on('error',()=>{});child.stdin.end(json);
    await Promise.all([done,pipeline(child.stdout,fs.createWriteStream(file,{flags:'wx'}),{signal})]);
    if(!current())throw Error('工程已更新，请重新导出');
    const {size}=await fs.promises.stat(file);
    // The atlas and encoder are now released. A browser can request its
    // next page as soon as the last byte arrives, before pipeline resolves.
    running=null;
    res.writeHead(200,{'Content-Type':samples?'application/json':'image/png','Content-Length':size,'Cache-Control':'no-store'});
    await pipeline(fs.createReadStream(file),res,{signal});
  }finally{
    if(running===controller)running=null;
    if(child?.exitCode===null)child.kill();
    res.off('close',cancel);
    if(dir)await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}
