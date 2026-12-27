import {drawingDocumentLimit} from './uv-selection-geometry.mjs';

// Determine occupied cells from triangle area, not edge counts. An entire
// tile may be inside a triangle. A shared border alone must not create one.
function trianglePages(a,b,c,pages){
  if((b[0]-a[0])*(c[1]-a[1])===(c[0]-a[0])*(b[1]-a[1]))return;
  const top=Math.min(a[1],b[1],c[1]),bottom=Math.max(a[1],b[1],c[1]);
  const left=Math.min(a[0],b[0],c[0]),right=Math.max(a[0],b[0],c[0]);
  if(top>=1||bottom<=-99||left>=10||right<=0)return;
  const x=Math.floor(left),y=Math.ceil(-top);
  if(x>=0&&y>=0&&right<=x+1&&bottom<=1-y){
    if(y*10+x<=998)pages.add(1001+y*10+x);
    return;
  }
  // Clip the triangle at each row boundary. Find the
  // horizontal span of the clipped triangle before advancing to the next row.
  const triangle=[a,b,c];
  for(let row=Math.max(0,Math.floor(-bottom)+1);row<=Math.min(99,y);row++){
    const lo=-row,hi=lo+1;
    let x0=10,x1=0;
    for(let i=0;i<3;i++){
      const [u,v]=triangle[i],[s,t]=triangle[(i+1)%3];
      if(v>=lo&&v<=hi){x0=Math.min(x0,u);x1=Math.max(x1,u);}
      for(const cut of [lo,hi]){
        if((v<cut&&t>cut)||(v>cut&&t<cut)){
          const at=u+(cut-v)*(s-u)/(t-v);
          x0=Math.min(x0,at);x1=Math.max(x1,at);
        }
      }
    }
    const end=Math.min(Math.ceil(x1),10,999-row*10);
    for(let col=Math.max(0,Math.floor(x0));col<end;col++)pages.add(1001+row*10+col);
  }
}

export function selectedDrawingPages(mesh,mode,ids){
  if(!mesh||!ids?.size||mode!==2&&mode!==3)return [];
  const pages=new Set(),points=mesh.points;
  for(const tri of mesh.triangles){
    if(!ids.has(mode===2?tri.face:tri.island))continue;
    const [a,b,c]=tri.ids;
    trianglePages(points[a],points[b],points[c],pages);
  }
  return [...pages].sort((a,b)=>a-b);
}

export function drawingSelectionMenu({mesh,mode,selected,tiles,dimensions,documents,enabled,createBoard}){
  const pages=enabled?selectedDrawingPages(mesh,mode,selected):[];
  const docs=Object.entries(documents??{});
  const count=drawingDocumentLimit()-docs.length;
  const destinations=page=>{
    const create={label:'按所选 UV 新建画板',run:()=>createBoard(page,true),shortcut:dimensions(page).join(' × '),
      enabled:count>0,icon:'image',title:'新建透明画板并载入所选 UV 面或岛的绘制选区'};
    if(!docs.length)return [create];
    return [create,{label:'存为已有画板选区',icon:'marquee',
      title:'按画板尺寸映射，只追加已存选区，不切换画板或替换当前选区',
      children:docs.map(([id,image])=>({label:image.name,run:()=>createBoard(page,true,id),
        shortcut:image.width+' × '+image.height}))}];
  };
  const batch={label:'按所选瓦片批量新建画板',icon:'image',enabled:pages.length<=count,
    shortcut:pages.length+' 张',run:()=>createBoard(pages,true),
    title:pages.length<=count?'每张瓦片创建一个画板并保存矢量选区，可一步撤销':'当前工程还可新建 '+count+' 张画板，请减少所选瓦片'};
  return {label:'所选 UV 转绘制选区',icon:'marquee',enabled:pages.length>0,
    shortcut:pages.length===1&&(tiles.length>1||pages[0]!==1001)?'UDIM '+pages[0]:'',
    title:'选择 UV 面或岛，按瓦片生成绘制选区',
    ...(pages.length>12&&{search:'搜索瓦片编号'}),
    children:!pages.length?undefined:pages.length===1?destinations(pages[0]):[batch,null,...pages.map(page=>({
      label:'UDIM '+page,children:destinations(page)
    }))]};
}
