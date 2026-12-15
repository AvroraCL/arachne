// Read only the requested tile of the selected texture set.
export async function run(api){
  const tile=api.params.tile??1001;
  if(tile!==1001&&!api.layout.tiles.some(item=>item.number===tile))
    throw Error('当前纹理集中没有瓦片 '+tile);
  const blob=await api.png(tile,'color');
  return {message:'已导出瓦片 '+tile,file:{name:'color.'+tile+'.png',blob}};
}
