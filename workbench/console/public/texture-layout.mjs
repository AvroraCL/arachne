export const sizes=[512,1024,2048,4096,8192];
// A single revision can carry up to three uploaded images per channel edit.
export const maxTileEdits=128;
// Cap the amount of transparent padding we generate from small uploads.
// Extra pages in a large gesture still travel as ordinary full-sized PNGs.
export const maxStrokePadding=2*8192**2;
export const sizeLabel=n=>n===512?'512':n/1024+'K';
export function textureLayout(doc,name){
  const layouts=doc?.paint?.textureLayout;
  return layouts&&Object.hasOwn(layouts,name)?layouts[name]:{size:4096,tiles:[]};
}
// Retain the original flat base-color fields for previously saved projects.
export function tileMap(tile,channel){
  if(channel!=='color')return tile?.maps?.[channel];
  return tile?.asset?{asset:tile.asset}:tile?.color?{color:tile.color}:undefined;
}
export function tileSize(layout,number){
  return layout.tiles.find(t=>t.number===number)?.size??layout.size;
}
// Channel-local, bottom to top. The browser composites this exact list and
// the service independently derives it from the revision it is committing.
export function editStrokeStack(layers,index,{remove,visible,opacity,mask,moveTo,duplicate}){
  if(!Number.isInteger(index)||!layers[index])throw Error('瓦片笔触不存在');
  if([remove,duplicate,visible].some(v=>v!==undefined&&typeof v!=='boolean')
    ||opacity!==undefined&&(!Number.isInteger(opacity)||opacity<0||opacity>100))
    throw Error('笔触参数无效');
  const operations=[remove,duplicate,moveTo!==undefined,visible!==undefined||opacity!==undefined||mask!==undefined];
  if(operations.filter(Boolean).length!==1)throw Error('请选择一项笔触操作');
  const stack=layers.slice(),layer={...stack[index]};
  if(remove)stack.splice(index,1);
  else if(duplicate)stack.splice(index+1,0,layer);
  else if(moveTo!==undefined){
    if(!Number.isInteger(moveTo)||moveTo<0||moveTo>=stack.length||moveTo===index)throw Error('笔触位置无效');
    stack.splice(index,1);
    stack.splice(moveTo,0,layer);
  }else{
    if(visible!==undefined)layer.visible=visible;
    if(opacity!==undefined)layer.opacity=opacity;
    if(mask===null)delete layer.mask;
    else if(mask!==undefined)layer.mask=mask;
    stack[index]=layer;
  }
  return stack;
}
export function resizeTile(layout,number,size){
  const rows=layout.tiles.filter(t=>t.number!==number);
  const tile={...layout.tiles.find(t=>t.number===number),number};
  if(size)tile.size=size;else delete tile.size;
  if(tile.size||tile.asset||tile.color||tile.maps)rows.push(tile);
  return {...layout,tiles:rows.sort((a,b)=>a.number-b.number)};
}
export function patchTiles(layout,channel,patches){
  const rows=new Map(layout.tiles.map(t=>[t.number,t]));
  for(const {number,...binding} of patches){
    const old=rows.get(number);
    const maps={...old?.maps};
    let base=tileMap(old,'color');
    const next=binding.asset||binding.color?binding:null;
    if(channel==='color')base=next;
    else if(next)maps[channel]=next;
    else delete maps[channel];
    const hasMaps=Object.keys(maps).length>0;
    const layers=old?.layers?.filter(l=>l.channel!==channel);
    if(!base&&!hasMaps&&!old?.size)rows.delete(number);
    else rows.set(number,{number,...base,...(old?.size?{size:old.size}:{}),
      ...(layers?.length?{layers}:{}),...(hasMaps?{maps}:{})});
  }
  return {...layout,tiles:[...rows.values()].sort((a,b)=>a.number-b.number)};
}
export function tileFiles(files){
  const seen=new Set();
  return files.map(file=>{
    const matches=[...file.name.matchAll(/(?:^|[^0-9])(1[0-9]{3})(?=[^0-9]|$)/g)];
    const n=+matches.at(-1)?.[1];
    if(!n||n<1001||n>1999)throw Error('文件名需含 UDIM 编号，例如 BaseColor.1001.png');
    if(seen.has(n))throw Error('重复的瓦片编号 · '+n);
    seen.add(n);return n;
  });
}
// Vertices can lie on the far edge of the last valid tile, unlike samples.
// glTF V runs downwards. The last row ends at tile 1999 (column 8).
export function validUVVertex(u,v,tiled,epsilon=0){
  if(!Number.isFinite(u)||!Number.isFinite(v)||u< -epsilon||v>1+epsilon)return false;
  if(!tiled)return u<=1+epsilon&&v>=-epsilon;
  return u<=10+epsilon&&v>=-99-epsilon&&(u<=9+epsilon||v>=-98-epsilon);
}
export function udimAt(u,v){
  // glTF texture coordinates start at the top left of the first tile.
  const x=Math.floor(u),y=Math.floor(1-v);
  return x<0||x>9||y<0||y*10+x>998?null:{number:1001+x+y*10,u:u-x,v:v+y};
}
export const assetPath=(id,asset)=>'/api/projects/'+id+'/paint/assets/'+asset;
export async function readTile(id,asset,signal,preview=false){
  const suffix=preview?.edge?'/preview?channels=color&edge='+preview.edge:
    preview==='rgb'?'/preview?channels=rgb':preview?'/preview':'';
  const r=await fetch(assetPath(id,asset)+suffix,{signal});
  if(!r.ok)throw Error('无法读取 UDIM 贴图');
  return r.blob();
}
export function proxySize(side,limit,projected){
  const cap=Math.min(side,limit);
  if(cap<=512)return cap;
  return Math.min(cap,projected>1800?2048:projected>680?1024:512);
}
