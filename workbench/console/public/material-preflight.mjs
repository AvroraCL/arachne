import {readMaterialBands} from './material-frame.mjs';
import {requestMaterial} from './material-preview-requests.mjs';
import {materialPreflight} from './uv-selection-geometry.mjs';
import {projectionIsCurrent} from './paint-surface-state.mjs';

// Frame sampling and export density are different quantities. Preserve the
// source aspect even when a texture set overrides only the longest side.
export function preflightPlan(doc,layer){
  const {assets,layers,textureLayout}=doc.paint,slot=doc.source.material;
  const maps=layers[0]?.maps;
  const image=assets[maps?.color]??assets[layer.mask]??assets[layer.maps?.color];
  const size=textureLayout?.[slot]?.size;
  const width=image?.width||4096,height=image?.height||4096;
  const scale=size?size/Math.max(width,height):1;
  const output=[width,height].map(v=>Math.max(1,Math.round(v*scale)));
  // Only an unmodified trailing multiply can guarantee exclusion. A later
  // paint operation or mask remap may deliberately restore the component.
  const guards=[];
  if(layer.maskEnabled!==false&&layer.maskStrokeOrder!=='after'&&!layer.surfaceBinding&&!doc.paint.uvTransfers?.some(change=>change.material===slot)){
    for(const fx of [...(layer.maskEffects??[])].reverse()){
      if(!fx.enabled)continue;
      if(fx.blend!=='multiply')break;
      if(fx.kind==='texture'&&fx.pattern==='image'&&fx.projection==='uv'&&fx.scale===1&&fx.rotation===0&&
        fx.offsetX===0&&fx.offsetY===0&&fx.opacity===1&&assets[fx.asset]?.name?.startsWith('连通块保护 · '))guards.push(fx.asset);
    }
  }
  const base={id:doc.id,revision:doc.revision,textureSet:doc.textureSetName,output,guards};
  if(!layer.projector)return {...base,inspectMask:layer.id,normal:[0,0,0],source:0};
  if(!projectionIsCurrent(doc,layer))throw Error('请先将贴花重新绑定到当前模型');
  const p=layer.projector,asset=assets[layer.image];
  if(!asset?.width||!asset.height)throw Error('无法读取贴花原稿尺寸');
  const [x,y,z]=p.normal,len=Math.hypot(x,y,z);
  return {...base,isolatedLayer:layer.id,normal:[x/len,z/len,-y/len],source:Math.max(asset.width,asset.height)/p.size};
}

// Frame eligibility is for projection, not for reading a fill mask. A fill
// can reach every copy of a shared UV. A blocked decal cannot.
export function coverageSample(flag,maskValue,inspectMask){
  const status=flag&3;
  if(flag&4)return inspectMask?Number(maskValue>0):Number(status===3);
  if(status===2&&inspectMask&&maskValue>0)return 3;
  return status===1||status===2?2:0;
}

export async function layerFootprint({id,revision,textureSet,inspectMask,isolatedLayer},resolution,signal,origin=''){
  const res=await requestMaterial(origin+'/api/projects/'+encodeURIComponent(id)+'/paint/live',{
    method:'POST',signal,headers:{'Content-Type':'application/json'},
    body:JSON.stringify({revision,textureSet,resolution,inspectMask,isolatedLayer,uvGuide:true,format:'legacy'})
  });
  if(!res.ok||res.status===204)throw Error('无法读取图层覆盖，请核对当前工程修订和图层');
  const pixels=new Uint8Array(resolution*resolution);
  // Legacy frame rows are in GLB texture order. Bit 2 is eligibility;
  // status 3 is an actual write, not merely inside the decal rectangle.
  await readMaterialBands(res.body,resolution,6,(bytes,top)=>{
    for(let i=0,k=top*resolution;i<bytes.length;i+=6,k++){
      pixels[k]=coverageSample(bytes[i+5],bytes[i],inspectMask);
    }
  });
  return pixels;
}

export function analyzeFootprint(rows,pixels,side,{output,normal,source}){
  return materialPreflight(rows,pixels,side,output,normal,source);
}

// Compute bounds only when running diagnostics. Component ids are local to
// this exact surface and never saved as model ids or persistent selections.
export function componentStats({rows,labels,parts},metrics,shared){
  const xyz=new Float32Array(rows.buffer,rows.byteOffset,rows.length);
  const stats=new Map();
  for(const [key,part] of parts)stats.set(key,{...part,hit:0,total:0,min:[Infinity,Infinity,Infinity],max:[-Infinity,-Infinity,-Infinity]});
  for(let i=0;i<labels.length;i++){
    const part=stats.get(labels[i]);
    part.hit+=metrics[i*4+2];part.total+=metrics[i*4+3];
    if(shared?.[i])part.shared=true;
    for(let j=i*16+1;j<i*16+16;j+=5)for(let k=0;k<3;k++){
      part.min[k]=Math.min(part.min[k],xyz[j+k]);part.max[k]=Math.max(part.max[k],xyz[j+k]);
    }
  }
  for(const p of stats.values())p.size=p.max.map((v,i)=>v-p.min[i]).sort((a,b)=>b-a);
  return stats;
}

export function riskParts(stats,span,specialize){
  const flags=new Map();
  for(const p of stats.values()){
    if(!p.hit)continue;
    const label=specialize?.(p);
    if(label)flags.set(p.k,label);
    else if(p.size[0]<span*.018&&p.count>=4)flags.set(p.k,'小型独立件');
  }
  return flags;
}

export function qualityRisk(density,ratio,lineMm){
  return density*lineMm<2000||ratio>=2;
}
