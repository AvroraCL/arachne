import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {isDeepStrictEqual,promisify} from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import {projectDir} from './store.mjs';
import {publishProjectPreparedAssets} from './project-transaction.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {textureLayout,tileSize} from './public/texture-layout.mjs';
import {tilePaintBindings,tilePaintWarning,manualMapTile} from './public/uv-tile-paint.mjs';

// Shared UV history tracks material layers. Independent UDIM origins are
// deliberately keyed by tileMaterial so older shared-stack readers skip them.
// Images authored on the same UVs share one corner stream and no PNG copies.
function checksum({tileMaterial,tile,side,from,at,assets,current}){
  return createHash('sha256').update(JSON.stringify([tileMaterial,tile,side,from,at,assets,current])).digest('hex');
}
// The slot name participates in the checksum. Re-key valid records only.
// The native tile worker still verifies corner offsets and UVs before reuse.
export function copyTileOrigins(paint,source,name){
  for(const row of (paint.uvTransfers??[]).filter(t=>t.tileMaterial===source)){
    const copy={...structuredClone(row),tileMaterial:name};
    if(row.checksum===checksum(row))copy.checksum=checksum(copy);
    else delete copy.checksum; // resume() warns and samples the current image.
    paint.uvTransfers.push(copy);
  }
}
const digest=id=>typeof id==='string'&&/^[a-f0-9]{64}$/.test(id);
function registered(doc,id){
  const item=doc.paint.assets[id];
  return digest(id)&&item?.file==='paint-'+id+'.png'&&item.id===id?item:null;
}
function validScope(scope){
  return scope&&digest(scope.id)&&Array.isArray(scope.runs)&&scope.runs.length<=4096&&
    scope.runs.every(r=>Array.isArray(r)&&r.length===2&&r.every(n=>Number.isSafeInteger(n)&&n>=0));
}
// Optional full-sheet quality history. Bind it to these exact current
// inputs independently of the legacy checksum or the material slot name.
function sheetChecksum({tile,side,at,current,sheet}){
  return createHash('sha256').update(JSON.stringify([tile,side,at,current,
    sheet.assets,sheet.from,sheet.scope.id,sheet.scope.runs])).digest('hex');
}
function validSheet(sheet,count){
  return sheet&&validScope(sheet.scope)&&typeof sheet.from==='string'&&sheet.from.length>0&&
    sheet.from.length<=2**21&&Array.isArray(sheet.assets)&&sheet.assets.length===count;
}
const authorized=(group,id,j,source)=>id===source||id===group.origin?.assets[j]||id===group.origin?.sheet?.assets[j];
function resume(doc,material,plan){
  const pending=new Map(plan.assets.map((id,i)=>[id,i]));
  const groups=[];
  // A stroke on a color layer must not rebase the untouched roughness map
  // or a sharp-edged mask. Group only bindings with the same authored UVs.
  for(const row of doc.paint.uvTransfers??[]){
    if(row.tileMaterial!==material||row.tile!==plan.tile||row.side!==plan.side)continue;
    const {from,at,assets,current}=row;
    if(typeof from!=='string'||!from||!digest(at)||!Array.isArray(current)||!Array.isArray(assets)||
        assets.length!==current.length||row.checksum!==checksum(row)){
      plan.warning='上次转移记录不完整，受影响的贴图将从当前版本重新取样。';
      continue;
    }
    const indices=[],original=[],older=[];
    const sheet=validSheet(row.sheet,current.length)&&row.sheet.checksum===sheetChecksum(row)?row.sheet:null;
    for(const [i,id] of current.entries()){
      if(!pending.has(id))continue;
      const item=registered(doc,assets[i]);
      if(!item||item.width!==plan.side||item.height!==plan.side){
        plan.warning='上次转移记录不完整，受影响的贴图将从当前版本重新取样。';
        continue;
      }
      indices.push(pending.get(id));original.push(assets[i]);pending.delete(id);
      if(sheet){
        const first=registered(doc,sheet.assets[i]);
        if(first?.width===plan.side&&first.height===plan.side)older.push(first.id);
      }
    }
    if(indices.length){
      const origin={from,at,assets:original},scope=row.scope;
      if(validScope(scope))origin.scope=scope;
      if(sheet&&older.length===indices.length)origin.sheet={from:sheet.from,scope:sheet.scope,assets:older};
      else if(row.sheet)plan.warning='部分瓦片原图记录不完整，整张打包时将从最近一次有效的贴图取样。';
      groups.push({indices,origin});
    }
  }
  if(pending.size)groups.push({indices:[...pending.values()]});
  plan.groups=groups;
}
function remember(paint,material,plan,origins,output){
  if(!Array.isArray(origins)||origins.length!==plan.groups.length)throw Error('瓦片原图记录无效');
  const records=(paint.uvTransfers??[]).filter(r=>r.tileMaterial!==material||r.tile!==plan.tile);
  // Distinct sources can collapse to one identical low-resolution image.
  // Only those ambiguous bindings lose their history, not the whole tile.
  const seen=new Set(),ambiguous=new Set(),restored=new Set(),merged=new Map();
  for(const {id} of output){
    if(seen.has(id))ambiguous.add(id);
    seen.add(id);
  }
  for(const [i,origin] of origins.entries()){
    const group=plan.groups[i];
    const current=group.indices.map(k=>output[k].id);
    if(!origin||origin.restored===true){
      if(current.some((id,j)=>!authorized(group,id,j)))throw Error('瓦片原图未能恢复');
      for(const id of current)restored.add(id);
      if(!origin)continue;
    }
    const {from,at,assets}=origin;
    if(typeof from!=='string'||!from||!digest(at)||!Array.isArray(assets)||assets.length!==current.length||
        assets.some((id,j)=>!authorized(group,id,j,plan.assets[group.indices[j]])))throw Error('瓦片原图记录无效');
    const {sheet}=origin;
    if(sheet&&(!validSheet(sheet,current.length)||sheet.assets.some((id,j)=>
        !authorized(group,id,j,plan.assets[group.indices[j]]))))throw Error('瓦片合并原图记录无效');
    const key=sheet?sheet.scope.id+':'+sheet.from+':'+from:from;
    const row=merged.get(key)??{tileMaterial:material,tile:plan.tile,side:plan.side,from,at,current:[],assets:[]};
    if(sheet)row.sheet??={scope:sheet.scope,from:sheet.from,assets:[]};
    // The optional selection proof has its own native digest. If two
    // identical histories merge, both must qualify before broadening them.
    if(!merged.has(key)&&origin.scope)row.scope=origin.scope;
    else if(!origin.scope)delete row.scope;
    for(const [j,id] of current.entries())if(!ambiguous.has(id)){
      row.current.push(id);row.assets.push(assets[j]);
      if(sheet)row.sheet.assets.push(sheet.assets[j]);
    }
    if(row.current.length)merged.set(key,row);
  }
  // Limit supplemental UV coordinates across the whole project. Older
  // pages retain their prior records. Never budget or remove the PNGs here.
  let remaining=8*1024*1024-records.reduce((sum,row)=>sum+(row.sheet?.from?.length??0),0);
  for(const row of merged.values()){
    if(row.sheet&&row.sheet.from.length>remaining)delete row.sheet;
    if(row.sheet)remaining-=row.sheet.from.length;
    row.checksum=checksum(row);
    if(row.sheet)row.sheet.checksum=sheetChecksum(row);
    records.push(row);
  }
  if(records.length)paint.uvTransfers=records;
  else delete paint.uvTransfers;
  return restored;
}

// Pair bindings by channel and layer, never by hash alone. An identical
// mask can be used twice over two different destination images.
function crossing(doc,layout,source,destinationTile,side){
  const target=layout.tiles.find(t=>t.number===destinationTile);
  if(!target||tileSize(layout,destinationTile)!==side)
    throw Error('请先添加与原瓦片分辨率相同的目标瓦片');
  const normalize=tile=>{
    const {number,size,...body}=structuredClone(tile);
    for(const [obj,key] of tilePaintBindings(body))obj[key]=true;
    return body;
  };
  const body=normalize(target);
  const blank=!body.color&&!body.asset&&!Object.keys(body.maps??{}).length&&!body.layers?.length;
  if(!blank&&!isDeepStrictEqual(normalize(source),body))
    throw Error('目标瓦片的通道或图层结构不同，请选择空白瓦片');
  const backgrounds=tilePaintBindings(target).map(([o,k])=>o[k]);
  for(const id of backgrounds){
    const item=registered(doc,id);
    if(item?.width!==side||item.height!==side)throw Error('目标瓦片贴图登记或尺寸无效');
  }
  return {destinationTile,backgrounds,assets:tilePaintBindings(source).map(([o,k])=>o[k]),
    remember:false};
}

export function tileTransferPlan(doc,op){
  if(op?.destinationTile!==undefined&&op.type!=='uvEdit')throw Error('仅手动移动 UV 支持目标瓦片');
  const free=op?.type==='uvEdit'||op?.type==='uvRelax';
  const local=free?manualMapTile(op):undefined;
  const manual=!!local||free&&op.keepPaint===true&&(op.set??0)===0;
  if(!manual&&(op?.type!=='uvAtlas'||op.transferTile!==true))return;
  // Free edits validate their source and destination in the same tile.
  // They have no guaranteed gutter, so never bleed into adjacent charts.
  const {size,material}=op,number=manual?(local??1001):op.tile;
  const layout=textureLayout(doc,material),side=tileSize(layout,number);
  if((!manual||local)&&(!Array.isArray(size)||size[0]!==side||size[1]!==side))throw Error('瓦片尺寸已改变，请重新预览');
  const tile=layout.tiles.find(t=>t.number===number);
  const warning=!manual&&tilePaintWarning(tile,op);
  if(warning)throw Error(warning);
  const assets=[...new Set(tilePaintBindings(tile).map(([obj,key])=>obj[key]))];
  if(!assets.length&&manual&&!local)return;
  if(!assets.length)throw Error('当前瓦片没有独立贴图');
  for(const id of assets){
    const item=registered(doc,id);
    if(!item)
      throw Error('瓦片贴图登记无效');
    if(item.width!==side||item.height!==side)throw Error('独立贴图与瓦片分辨率不同，请先统一尺寸');
  }
  const plan={side,assets:assets.sort(),tile:number,margin:manual?1:op.margin,remember:true,manual,
    tangents:!!tile.maps?.normal?.asset};
  if(op.destinationTile!==undefined&&local)
    return {...plan,...crossing(doc,layout,tile,op.destinationTile,side)};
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
    const origins=plan.remember&&JSON.parse(await fs.readFile(path.join(stage,'origin.json'),'utf8'));
    const files=new Map(),replacement=new Map();
    for(const [i,{id,width,height}] of output.entries()){
      if(!/^[a-f0-9]{64}$/.test(id)||width!==plan.side||height!==plan.side)throw Error('瓦片贴图校验失败');
      const source=plan.assets[i];
      replacement.set(source,id);
      files.set(id,{id,width,height,file:'paint-'+id+'.png',sha256:id,name:doc.paint.assets[source].name});
    }
    return await commit(next=>{
      const tiles=textureLayout(next,material).tiles;
      const tile=tiles.find(t=>t.number===plan.tile);
      if(plan.destinationTile){
        const index=tiles.findIndex(t=>t.number===plan.destinationTile);
        const source=tilePaintBindings(tile),dest=tilePaintBindings(tiles[index]);
        if(!isDeepStrictEqual(source.map(([o,k])=>o[k]),plan.assets)||
           !isDeepStrictEqual(dest.map(([o,k])=>o[k]),plan.backgrounds))
          throw Error('瓦片贴图已改变，请重新预览');
        const copy=structuredClone(tile);
        copy.number=plan.destinationTile;
        copy.size=plan.side;
        tilePaintBindings(copy).forEach(([obj,key],i)=>{obj[key]=output[i].id;});
        tiles[index]=copy;
        // Both layouts changed. Never reuse a pre-move stencil on later edits.
        if(next.paint.uvTransfers)next.paint.uvTransfers=next.paint.uvTransfers.filter(t=>
          t.tileMaterial!==material||t.tile!==plan.tile&&t.tile!==plan.destinationTile);
      }else{
        for(const [target,key] of tilePaintBindings(tile)){
          const id=replacement.get(target[key]);
          if(!id)throw Error('瓦片贴图已改变，请重新预览');
          target[key]=id;
        }
        const restored=remember(next.paint,material,plan,origins,output);
        for(const id of restored)files.delete(id); // Already installed and verified.
      }
      const install=[...files].map(([id,entry])=>[id,entry.file,Object.hasOwn(next.paint.assets,id)]);
      if(!publishProjectPreparedAssets(folder,path.basename(stage),install))throw Error('无法安装重映射后的瓦片贴图');
      for(const [id,entry] of files)next.paint.assets[id]??=entry;
    });
  }finally{await fs.rm(stage,{recursive:true,force:true});}
}
