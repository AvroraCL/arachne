// ORM packs three channels into one CPU buffer. glTF can nevertheless
// assign a different sampler to the red channel. Give that rare case an
// independent GPU binding: Three tracks uploads per Source, so cloning the
// texture (shared Source) can leave one of two sampler variants out of date.
import {DataTexture} from 'three';
import {bindPaintSampler,paintSampler} from './paint-sampler.mjs';
import {updateTextureUsage} from './texture-resources.mjs';

const views=new WeakMap();
export function syncOcclusionView(packed){
  const entry=views.get(packed);
  if(!entry||entry.version===packed.version)return;
  const {view}=entry;
  view.clearUpdateRanges();
  // Only a known resident alias can be patched. A second stroke before
  // the first upload is drawn must not discard the earlier dirty range.
  if(entry.uploaded&&entry.version+1===packed.version&&view.image===packed.image){
    for(const {start,count} of packed.updateRanges)view.addUpdateRange(start,count);
  }
  entry.uploaded=false;entry.version=packed.version;
  view.image=packed.image;
  view.needsUpdate=true;
}

export function separateOcclusionSampler(source,tiled){
  if(tiled)return null;
  const ao=paintSampler(source,'ao'),scalar=paintSampler(source,'scalar');
  return ao.some((n,i)=>n!==scalar[i])?ao:null;
}

export function bindOcclusionView(packed,source,tiled,enabled){
  if(!packed)return null;
  let entry=views.get(packed);
  const sampler=enabled&&separateOcclusionSampler(source,tiled);
  if(!sampler){
    entry?.release();
    return enabled?packed:null;
  }
  if(!entry){
    const view=new DataTexture();
    view.image=packed.image;
    view.colorSpace=packed.colorSpace;
    view.anisotropy=packed.anisotropy;
    view.generateMipmaps=packed.generateMipmaps;
    const release=()=>{
      packed.removeEventListener('dispose',release);
      views.delete(packed);
      updateTextureUsage(view,null);
      view.dispose();
    };
    entry={view,release,version:-1,uploaded:false};
    view.onUpdate=()=>{entry.uploaded=true;};
    packed.addEventListener('dispose',release);
    views.set(packed,entry);
    updateTextureUsage(view,{textures:[view],sources:[]});
  }
  bindPaintSampler(entry.view,sampler);
  syncOcclusionView(packed);
  return entry.view;
}
