// The path tracer reads texture matrices, not raster onBeforeCompile hooks.
// Reuse the pager's decoded overview and retain only active material variants.
import {tracePageMap} from './trace-page-table.mjs';
import {traceMaterialRevisions} from './trace-material-state.mjs';

const pages=new WeakMap();
export function tracePages(material,page,displayOpacity=1,opaqueFallback=false){
  if(page?.tiles.length)pages.set(material,{page,displayOpacity,opaqueFallback});
  else pages.delete(material);
}
const maps={color:'map',metallic:'metalnessMap',roughness:'roughnessMap',emission:'emissiveMap',normal:'normalMap',alpha:'alphaMap',ao:'aoMap'};

function variant(source,page,displayOpacity,opaqueFallback){
  const material=source.clone(),textures=[];
  // Height and normal pages both drive one tangent-space normal proxy.
  for(const channel of new Set(page.pages.map(p=>p.channel==='height'?'normal':p.channel))){
    if(!Object.hasOwn(maps,channel))continue;
    const key=maps[channel],factor=[1,1,1,1];
    if(channel==='color'||channel==='emission'){
      const value=channel==='color'?material.color:material.emissive;
      if(!value)continue;
      value.toArray(factor);
      value.setRGB(1,1,1);
      // A color tile leaves the source texture's coverage intact.
      if(channel==='color'&&source.map&&!opaqueFallback&&(source.transparent||source.alphaTest>0))factor[3]=-4;
      if(channel==='emission'){
        for(let i=0;i<3;i++)factor[i]*=material.emissiveIntensity;
        material.emissiveIntensity=1;
      }
    }else if(channel==='roughness'||channel==='metallic'){
      const scalar=channel==='roughness'?'roughness':'metalness';
      if(material[scalar]==null)continue;
      factor.fill(material[scalar],0,3);
      material[scalar]=1;
    }else if(channel==='normal'){
      if(!material.normalScale)continue;
      factor[0]=source.normalMap?material.normalScale.x:0;
      factor[1]=source.normalMap?material.normalScale.y:0;
      factor[3]=-2; // Only the fallback uses the authored normal scale.
      material.normalScale.set(1,1);
    }else if(channel==='ao'){
      if(material.aoMapIntensity==null)continue;
      factor[0]=material.aoMapIntensity;
      factor[3]=-1; // Apply strength to fallback only in udim_sampling.glsl.
      material.aoMapIntensity=1;
    }else if(channel==='alpha'){
      factor[0]=displayOpacity;
      factor[1]=opaqueFallback?0:1;
      factor[3]=-3; // Local coverage replaces the source alpha, not vertex alpha.
      if(!material.alphaTest)material.transparent=true;
    }
    material[key]=tracePageMap(source[key],page,channel,factor);
    textures.push(material[key]);
  }
  return {material,dispose(){for(const t of textures)t.dispose();material.dispose();}};
}

export function traceTileCache(){
  const variants=new Map(),revision=traceMaterialRevisions();
  function resolve(source,geometry){
    const binding=pages.get(source);
    if(!binding?.page.atlas||!geometry.attributes.uv)return source;
    const {page,displayOpacity,opaqueFallback}=binding;
    const stamp=[page.atlas.id,page.atlas.version,displayOpacity,opaqueFallback,revision(source)].join('/');
    let item=variants.get(source);
    if(item?.page!==page||item.stamp!==stamp){
      item?.dispose();
      item={...variant(source,page,displayOpacity,opaqueFallback),stamp,page};
      variants.set(source,item);
    }
    item.used=true;
    return item.material;
  }
  return {resolve,prune(all=false){
    for(const [key,v] of variants){
      if(all||!v.used){v.dispose();variants.delete(key);}
      else v.used=false;
    }
  }};
}
