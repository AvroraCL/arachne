// Runs in a dedicated Worker. The host provides the focused texture set.
export async function run(api){
  const tile=api.layout.tiles[0]?.number??1001;
  const blob=await api.png(tile,'color');
  return {message:api.slot+' · '+tile+' 底色已导出',file:{name:'BaseColor.'+tile+'.png',blob}};
}
