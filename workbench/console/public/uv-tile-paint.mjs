// A UDIM tile can share the same image with a different tile or a material
// layer. Rewrite only these bindings, never the registered asset globally.
export function tilePaintBindings(tile){
  const references=[];
  function add(target,key){
    if(target?.[key])references.push([target,key]);
  }
  add(tile,'asset');
  for(const map of Object.keys(tile?.maps??{}).sort().map(k=>tile.maps[k]))add(map,'asset');
  for(const layer of tile?.layers??[])for(const key of ['asset','source','mask'])add(layer,key);
  return references;
}

export function tilePaintWarning(tile,{method,rotate,correct}){
  if(tile?.maps?.normal?.asset&&(method==='unwrap'||rotate||correct)){
    return '独立法线贴图需要保持切线方向。请使用打包并关闭旋转和比例校正。';
  }
}

// Keep legacy keepPaint:true scoped to 1001. A different tile requires
// explicit consent to leave the material's shared paint stack in place.
export function manualMapTile({type,transferTile=false,keepPaint,set=0,tile,size,destinationTile}){
  const cross=destinationTile!==undefined;
  if(cross&&(type!=='uvEdit'||transferTile!==true||!Number.isInteger(destinationTile)||
      destinationTile<1001||destinationTile>1999||destinationTile===tile))throw Error('请指定另一个有效的目标瓦片');
  if(transferTile===false)return;
  if(transferTile!==true||set!==0||!Number.isInteger(tile)||tile<(cross?1001:1002)||tile>1999||
      keepPaint!==false||!Array.isArray(size)||size.length!==2||size[0]!==size[1]||
      ![512,1024,2048,4096,8192].includes(size[0])){
    throw Error('请指定 UV 1 的原瓦片 tile、像素尺寸 size、transferTile:true 和 keepPaint:false。共享涂装不会随动。');
  }
  return tile;
}

export function insideTile(tile,u,v,epsilon=0){
  const x=(tile-1001)%10,y=-Math.floor((tile-1001)/10);
  return u>=x-epsilon&&u<=x+1+epsilon&&v>=y-epsilon&&v<=y+1+epsilon;
}
