import {buildMaterialMapGraph} from './material-graph.mjs';
import {materialGraphSchema,processMaterialGraph} from './uv-selection-geometry.mjs';

export const packedMaterialLayouts=materialGraphSchema().packedLayouts;
export const planMaterialMapSelection=request=>processMaterialGraph({action:'edit',domain:'f_16xl',
  operation:{kind:'materialMapSelection',request}});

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
  return buildMaterialMapGraph({maps,alphaOutput,packed,normalFormat},assets);
}
