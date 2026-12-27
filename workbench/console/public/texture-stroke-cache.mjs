// Keep only compressed rectangles already accepted by the current panel's
// server. Never cache a decoded texture, a flattened result or a revision.
import {tileSize} from './texture-layout.mjs';

export function strokeCache(limit=8*1024**2){
  const entries=new Map();
  let bytes=0,project;
  function clear(){
    bytes=0;entries.clear();
  }
  function remember(id,layout,edits,files,uploaded){
    if(project!==id){clear();project=id;}
    for(const {number,origin,overlay} of edits){
      const asset=uploaded?.[overlay]?.id;
      if(!origin||!asset||entries.has(asset))continue;
      const file=files[overlay];
      if(!file||file.size>limit)continue;
      while(bytes+file.size>limit||entries.size>=128){
        const oldest=entries.keys().next().value;
        bytes-=entries.get(oldest).file.size;
        entries.delete(oldest);
      }
      bytes+=file.size;
      entries.set(asset,{side:tileSize(layout,number),origin,file});
    }
  }
  function find(id,asset,side){
    if(project!==id)return;
    const patch=entries.get(asset);
    if(!patch||patch.side!==side)return;
    entries.delete(asset);entries.set(asset,patch);
    return patch;
  }
  return {clear,remember,find,get size(){return bytes;}};
}
