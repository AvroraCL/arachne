// Uploaded indices belong to this single, revision-checked multipart request.
// Never allow the client to attach arbitrary project asset IDs to a layer.
import {maxTileEdits,patchTiles,tileMap,tileSize} from './public/texture-layout.mjs';
import {paintChannels} from './public/paint-channels.mjs';

export function commitTileEdits(layout,edits,uploaded,lookup){
  if(!Array.isArray(edits)||!edits.length||edits.length>maxTileEdits)throw Error('瓦片编辑数量无效');
  const seen=new Set();
  for(const {number,channel,output,overlay,source,mode,index,remove,visible,opacity,mask} of edits){
    const key=number+'/'+channel;
    if(seen.has(key)||!paintChannels.includes(channel)||!Number.isInteger(number)||number<1001||number>1999)
      throw Error('瓦片编辑目标无效');
    seen.add(key);
    const old=layout.tiles.find(t=>t.number===number),size=tileSize(layout,number);
    function image(i){
      const id=Number.isInteger(i)&&uploaded[i]?.id;
      const asset=id&&lookup(id);
      if(!asset||asset.width!==size||asset.height!==size)throw Error('瓦片编辑贴图缺失或尺寸不符');
      return id;
    }
    const layers=(old?.layers??[]).filter(l=>l.channel===channel);
    if(index===undefined){
      const base=layers[0]?.source??tileMap(old,channel)?.asset??image(source);
      layers.push({channel,mode,source:base,asset:image(overlay),opacity:100,visible:true});
    }else{
      if(!Number.isInteger(index)||!layers[index])throw Error('瓦片笔触不存在');
      const layer={...layers[index]};
      if(remove)layers.splice(index,1);
      else{
        if(visible!==undefined)layer.visible=visible;
        if(opacity!==undefined)layer.opacity=opacity;
        if(mask===null)delete layer.mask;
        else if(mask!==undefined)layer.mask=image(mask);
        layers[index]=layer;
      }
    }
    layout=patchTiles(layout,channel,[{number,asset:image(output)}]);
    const tile=layout.tiles.find(t=>t.number===number);
    if(layers.length)tile.layers=[...tile.layers??[],...layers];
  }
  return layout;
}
