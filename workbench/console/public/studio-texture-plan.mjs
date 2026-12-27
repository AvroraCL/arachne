// Photo studio uses a separate WebGL context. Budget the live maps and page
// sheets together before the first high-resolution paint request. The workbench
// setting is a soft cache target, so a busy viewport can still open small jobs.
export function studioTexturePlan(requested,count,pages,budget,used,fixed=false){
  const allowance=Math.max(Math.min(budget,32*1024**2),budget-used);
  for(const size of [4096,2048,1024,512,256]){
    if(size>requested)continue;
    const cells=pages.map(({plan,images})=>images?Math.min(size,Math.floor(4096/plan.cols)):2);
    // Primary RGBA textures carry mip chains. Tile sheets use linear filtering.
    const bytes=Math.ceil(size**2*count*4*4/3)+
      cells.reduce((n,cell,i)=>n+4*(cell*pages[i].plan.cols)**2,0);
    if(fixed||bytes<=allowance||size===256&&bytes<=budget)return {size,cells,bytes};
  }
  throw Error('摄影棚贴图超出显存预算，请隐藏部分物体或提高显存预算');
}
