import {channelSpecs} from './paint-channels.mjs';
import {buildMaterialMapGraph} from './material-graph.mjs';
import {processMaterialGraph} from './uv-selection-geometry.mjs';

export const packedMaterialLayouts={
  unreal:{label:'Unreal · ORM',description:'R 环境遮蔽 · G 粗糙度 · B 金属度',
    channels:{ao:'red',roughness:'green',metallic:'blue'}},
  unity:{label:'Unity · HDRP',description:'R 金属度 · G 环境遮蔽 · A 反相为粗糙度',
    channels:{metallic:'red',ao:'green',roughness:'smoothness'}}
};

const compareNames=new Intl.Collator('zh-CN',{numeric:true}).compare;
const byCandidate=(a,b)=>compareNames(a.name,b.name)||a.id.localeCompare(b.id);
export function groupMaterialMaps(assets,aliases=[]){
  const metadata=Object.fromEntries(Object.entries(assets).map(([id,{name,width,height}])=>[id,{name,width,height}]));
  const groups=processMaterialGraph({action:'edit',domain:'f_16xl',
    operation:{kind:'groupMaterialMaps',assets:metadata,aliases}});
  // Use the host's locale collation for display, after Rust has resolved matches.
  for(const group of groups){
    for(const list of Object.values(group.candidates))list.sort(byCandidate);
    for(const list of Object.values(group.packedCandidates))list.sort(byCandidate);
  }
  return groups.sort((a,b)=>compareNames(a.name,b.name));
}

export function mappedLibraryMaterial(maps,assets,{alphaOutput='value',packed=null,normalFormat='opengl'}={}){
  return buildMaterialMapGraph({maps,alphaOutput,packed,normalFormat,channels:channelSpecs,layouts:packedMaterialLayouts},assets);
}
