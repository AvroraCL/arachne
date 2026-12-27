// Uploaded indices belong to this single, revision-checked multipart request.
// Never allow the client to attach arbitrary project asset IDs to a layer.
import {editStrokeStack,maxTileEdits,patchTiles,tileMap,tileSize} from './public/texture-layout.mjs';
import {paintChannels} from './public/paint-channels.mjs';

export function commitTileEdits(layout,edits,uploaded,lookup){
  if(!Array.isArray(edits)||!edits.length||edits.length>maxTileEdits)throw Error('瓦片编辑数量无效');
  const seen=new Set();
  for(const {number,channel,output,overlay,source,mode,index,mask,...change} of edits){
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
    let layers=(old?.layers??[]).filter(l=>l.channel===channel);
    if(index===undefined){
      if(change.moveTo!==undefined||change.duplicate!==undefined)throw Error('瓦片笔触不存在');
      const base=layers[0]?.source??tileMap(old,channel)?.asset??image(source);
      layers.push({channel,mode,source:base,asset:image(overlay),opacity:100,visible:true});
    }else{
      layers=editStrokeStack(layers,index,{...change,mask:mask==null?mask:image(mask)});
    }
    layout=patchTiles(layout,channel,[{number,asset:image(output)}]);
    const tile=layout.tiles.find(t=>t.number===number);
    if(layers.length)tile.layers=[...tile.layers??[],...layers];
  }
  return layout;
}
