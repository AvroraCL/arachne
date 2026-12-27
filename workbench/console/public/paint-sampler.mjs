// A baked UV0 texture replaces pixels, not their sampler. Do not copy the
// source UV matrix: KHR_texture_transform has already been rasterized.
import {ClampToEdgeWrapping,LinearFilter,LinearMipmapLinearFilter,RepeatWrapping} from 'three';

const primary=t=>t&&!t.channel?t:null;
const packed=m=>primary(m.metalnessMap)||primary(m.roughnessMap);
const empty=[ClampToEdgeWrapping,ClampToEdgeWrapping,LinearFilter,LinearMipmapLinearFilter];

const repeat=[RepeatWrapping,RepeatWrapping,LinearFilter,LinearMipmapLinearFilter];
export function paintSampler(material,channel,tiled=false){
  if(!material||tiled)return empty;
  const base=primary(material.map);
  let source;
  switch(channel){
    case 'normal':source=primary(material.normalMap);break;
    case 'emission':source=primary(material.emissiveMap);break;
    case 'metallic':case 'roughness':source=packed(material);break;
    case 'ao':source=primary(material.aoMap);break;
    // Live preview packs metalness/roughness and AO in a single texture.
    case 'scalar':source=packed(material)||primary(material.aoMap);break;
    default:source=base; // colour and alpha share the glTF base colour texture
  }
  if(source)return [source.wrapS,source.wrapT,source.magFilter,source.minFilter];
  // Registration stores the user's repeat choice only for a surface
  // without a base map. Never override a glTF sampler or a UDIM binding.
  if(!material.map&&material.userData?.arachneRepeatUV===true)return repeat;
  return base?[base.wrapS,base.wrapT,empty[2],empty[3]]:empty;
}

export function bindPaintSampler(texture,[wrapS,wrapT,magFilter,minFilter],wrapOnly=false){
  if(wrapOnly){magFilter=texture.magFilter;minFilter=texture.minFilter;}
  if(texture.wrapS===wrapS&&texture.wrapT===wrapT&&texture.magFilter===magFilter&&texture.minFilter===minFilter)return;
  Object.assign(texture,{wrapS,wrapT,magFilter,minFilter});
  texture.needsUpdate=true;
}

// Flat-slot promotion shares all live buffers, so equal colours alone are
// insufficient if, for example, the original normal maps tile differently.
export function paintSamplerKey(material){
  return ['color','scalar','normal','emission'].map(channel=>paintSampler(material,channel));
}

// Render inputs are content-addressed. Keep one decoded image per URL but
// separate texture parameters when the same bytes serve multiple bindings.
export function createPaintTextureBindings(){
  const variants=new WeakMap();
  return (maps,material)=>{
    const result={};
    for(const [channel,texture] of Object.entries(maps)){
      const sampler=paintSampler(material,channel);
      let entries=variants.get(texture);
      if(!entries)variants.set(texture,entries=new Map());
      const key=sampler.join(':');
      if(!entries.has(key)){
        const view=entries.size?texture.clone():texture;
        bindPaintSampler(view,sampler);
        entries.set(key,view);
      }
      result[channel]=entries.get(key);
    }
    return result;
  };
}
