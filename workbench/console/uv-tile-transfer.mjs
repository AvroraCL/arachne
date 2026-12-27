import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {projectDir} from './store.mjs';
import {publishProjectPreparedAssets} from './project-transaction.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {textureLayout,tileSize} from './public/texture-layout.mjs';
import {tilePaintBindings,tilePaintWarning} from './public/uv-tile-paint.mjs';

// Shared UV history tracks material layers. Independent UDIM origins are
// deliberately keyed by tileMaterial so older shared-stack readers skip them.
// Each live tile keeps only one corner stream, never a copy of a source PNG.
function checksum({tileMaterial,tile,side,from,at,assets,current}){
  return createHash('sha256').update(JSON.stringify([tileMaterial,tile,side,from,at,assets,current])).digest('hex');
}
const digest=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
function registered(doc,id){
  const item=doc.paint.assets[id];
  return digest(id)&&item?.file==='paint-'+id+'.png'&&item.id===id?item:null;
}
function resume(doc,material,plan){
  const row=doc.paint.uvTransfers?.findLast(r=>r.tileMaterial===material&&r.tile===plan.tile);
  // A new stroke, replaced channel or resized tile starts a new origin. Do
  // not let an older source overwrite an intervening manual paint edit.
  if(!row||row.side!==plan.side||!Array.isArray(row.current)||row.current.length!==plan.assets.length||
      row.current.some((id,i)=>id!==plan.assets[i]))return;
  const {from,at,assets}=row;
  if(typeof from!=='string'||!from||!digest(at)||!Array.isArray(assets)||assets.length!==plan.assets.length||
      assets.some(id=>{
        const item=registered(doc,id);
        return !item||item.width!==plan.side||item.height!==plan.side;
      })||row.checksum!==checksum(row)){
    plan.warning='上次转移记录不完整，将从当前瓦片贴图重新取样。';
    return;
  }
  plan.origin={from,at,assets};
}
function remember(paint,material,plan,origin,output){
  const records=paint.uvTransfers??=[];
  const index=records.findIndex(r=>r.tileMaterial===material&&r.tile===plan.tile);
  const current=output.map(({id})=>id);
  // Distinct sources can collapse to one identical low-resolution image.
  // Its next edit cannot be unambiguously associated with either original.
  if(!origin||new Set(current).size!==current.length){
    if(index!==-1)records.splice(index,1);
    if(!records.length)delete paint.uvTransfers;
    return;
  }
  const {from,at,assets}=origin;
  if(typeof from!=='string'||!from||!digest(at)||!Array.isArray(assets)||assets.length!==current.length||
      assets.some((id,i)=>id!==plan.assets[i]&&id!==plan.origin?.assets[i]))throw Error('瓦片原图记录无效');
  const sources=new Map(current.map((id,i)=>[id,assets[i]]));
  current.sort();
  const row={tileMaterial:material,tile:plan.tile,side:plan.side,from,at,current,assets:current.map(id=>sources.get(id))};
  row.checksum=checksum(row);
  records[index<0?records.length:index]=row;
}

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
    const item=registered(doc,id);
    if(!item)
      throw Error('瓦片贴图登记无效');
    if(item.width!==side||item.height!==side)throw Error('独立贴图与瓦片分辨率不同，请先统一尺寸');
  }
  const plan={side,assets:assets.sort(),tile:number,margin:op.margin,remember:true};
  resume(doc,material,plan);
  return plan;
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
    const origin=JSON.parse(await fs.readFile(path.join(stage,'origin.json'),'utf8'));
    if(!origin&&output.some(({id},i)=>id!==plan.origin?.assets[i]))throw Error('瓦片原图未能恢复');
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
      remember(next.paint,material,plan,origin,output);
      if(!origin)return; // Exact return to the source UV uses the verified originals.
      const install=[...files].map(([id,entry])=>[id,entry.file,Object.hasOwn(next.paint.assets,id)]);
      if(!publishProjectPreparedAssets(folder,path.basename(stage),install))throw Error('无法安装重映射后的瓦片贴图');
      for(const [id,entry] of files)next.paint.assets[id]??=entry;
    });
  }finally{await fs.rm(stage,{recursive:true,force:true});}
}
