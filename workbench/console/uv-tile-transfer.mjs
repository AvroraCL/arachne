import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {projectDir} from './store.mjs';
import {publishProjectPreparedAssets} from './project-transaction.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {textureLayout,tileSize} from './public/texture-layout.mjs';
import {tilePaintBindings,tilePaintWarning} from './public/uv-tile-paint.mjs';

export function tileTransferPlan(doc,op){
  if(op?.type!=='uvAtlas'||op.transferTile!==true)return;
  const {tile:number,size,material}=op;
  const layout=textureLayout(doc,material),side=tileSize(layout,number);
  if(!Array.isArray(size)||size[0]!==side||size[1]!==side)throw Error('瓦片尺寸已改变，请重新预览');
  const tile=layout.tiles.find(t=>t.number===number);
  const warning=tilePaintWarning(tile,op);
  if(warning)throw Error(warning);
  const assets=[...new Set(tilePaintBindings(tile).map(([obj,key])=>obj[key]))];
  if(!assets.length)throw Error('当前瓦片没有独立贴图');
  for(const id of assets){
    const item=doc.paint.assets[id];
    if(!/^[a-f0-9]{64}$/.test(id)||item?.file!=='paint-'+id+'.png'||item?.id!==id)
      throw Error('瓦片贴图登记无效');
    if(item.width!==side||item.height!==side)throw Error('独立贴图与瓦片分辨率不同，请先统一尺寸');
  }
  return {side,assets,tile:number,margin:op.margin};
}

// Prepare content-addressed copies first. Install them inside the same
// revision-checked callback that commits the new GLB and paint references.
export async function withTileTransfer(doc,material,plan,correspondence,signal,commit){
  const folder=projectDir(doc.id),stage=await fs.mkdtemp(path.join(folder,'.mesh-bake-'));
  try{
    const input=path.join(stage,'transfer.json');
    await fs.writeFile(input,JSON.stringify({...plan,...correspondence,root:path.join(folder,'assets')}),{flag:'wx'});
    const job=promisify(execFile)(paintToolsExecutable(),['prepare-uv-tile',input,'--owned'],{signal,windowsHide:true});
    const closed=new Promise(resolve=>job.child.once('close',resolve));
    const [result]=await Promise.allSettled([job,closed]);
    signal.throwIfAborted();
    if(result.status==='rejected'){
      const reason=result.reason.stderr?.trim().split(/\r?\n/).at(-1);
      throw Error(reason&&/^[\u4e00-\u9fff]/.test(reason)?reason:'无法转移瓦片贴图，原工程未更改',{cause:result.reason});
    }
    const output=JSON.parse(result.value.stdout);
    if(!Array.isArray(output)||output.length!==plan.assets.length)throw Error('瓦片转移结果不完整');
    const files=new Map(),replacement=new Map();
    for(const [i,{id,width,height}] of output.entries()){
      if(!/^[a-f0-9]{64}$/.test(id)||width!==plan.side||height!==plan.side)throw Error('瓦片贴图校验失败');
      const source=plan.assets[i];
      replacement.set(source,id);
      files.set(id,{id,width,height,file:'paint-'+id+'.png',sha256:id,name:doc.paint.assets[source].name});
    }
    return await commit(next=>{
      const tile=textureLayout(next,material).tiles.find(t=>t.number===plan.tile);
      for(const [target,key] of tilePaintBindings(tile)){
        const id=replacement.get(target[key]);
        if(!id)throw Error('瓦片贴图已改变，请重新预览');
        target[key]=id;
      }
      const install=[...files].map(([id,entry])=>[id,entry.file,Object.hasOwn(next.paint.assets,id)]);
      if(!publishProjectPreparedAssets(folder,path.basename(stage),install))throw Error('无法安装重映射后的瓦片贴图');
      for(const [id,entry] of files)next.paint.assets[id]??=entry;
    });
  }finally{await fs.rm(stage,{recursive:true,force:true});}
}
