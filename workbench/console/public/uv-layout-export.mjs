import {downloadTexture} from './texture-output.mjs';
import {layoutEdges,pageDimensions} from './uv-page-navigation.mjs';

// Work on the UV editor's existing topology only on explicit export. Reuse
// its visible edges to omit triangulation diagonals inside a single polygon.
export function selectionEdges(mesh,{mode,ids,outline}){
  const {edges}=mesh;
  if(mode===3)return edges.filter(e=>ids.has(e.island)&&(!outline||e.boundary));
  if(mode===1)return edges.filter((_,i)=>ids.has(i));
  if(mode===0)return edges.filter(({ids:[a,b]})=>ids.has(a)&&ids.has(b));
  // An edge belongs to both incident faces even though the mesh retains
  // just the first incident face. Counting selected triangles also keeps a
  // hole boundary while dropping the line between two selected faces.
  const selected=new Map(),n=mesh.points.length;
  const key=(a,b)=>Math.min(a,b)*n+Math.max(a,b);
  for(const t of mesh.triangles)if(ids.has(t.face)){
    const v=t.ids;
    for(let i=0;i<3;i++){
      const k=key(v[i],v[(i+1)%3]);
      selected.set(k,(selected.get(k)??0)+1);
    }
  }
  return edges.filter(({ids:[a,b]})=>{
    const count=selected.get(key(a,b));
    return outline?count===1:!!count;
  });
}

// Draw only this page's edges, in its own pixel grid. Canvas clips the
// visible portion of a crossing segment at the page boundary.
export async function layoutPng(points,edges,page,[width,height]){
  if(!edges?.length)throw Error('瓦片 '+page+' 内没有可导出的 UV 线');
  const canvas=document.createElement('canvas');
  canvas.width=width;canvas.height=height;
  try{
    const g=canvas.getContext('2d');
    if(!g)throw Error('无法创建 UV 布局画布');
    const x=(page-1001)%10,y=-Math.floor((page-1001)/10);
    g.strokeStyle='#191919';g.lineWidth=1.5;
    g.beginPath();
    for(const {ids:[a,b]} of edges){
      const [u,v]=points[a],[s,t]=points[b];
      g.moveTo((u-x)*width,(v-y)*height);
      g.lineTo((s-x)*width,(t-y)*height);
    }
    g.stroke();
    return await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?
      resolve(blob):reject(Error('无法写入瓦片 '+page+' 的 UV 布局 PNG')),'image/png'));
  }finally{canvas.width=canvas.height=1;}
}

export async function exportLayouts({mesh,name,layout,base,page,single,scope,check,progress}){
  check();
  const edges=scope?selectionEdges(mesh,scope):mesh.edges;
  if(!edges.length)throw Error(scope?.mode===0?'请选择一条边的两个端点':'没有可导出的 UV 线');
  const groups=single?new Map([[1001,edges]]):layoutEdges(mesh,page,edges);
  const pages=page?[page]:[...groups.keys()].sort((a,b)=>a-b);
  if(!pages.length)throw Error('没有可导出的 UV 线');
  const stem=name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'-')+'-UV'+(scope?scope.outline?'-outline':'-selection':'');
  const files=Object.create(null);
  let total=0;
  for(const [i,n] of pages.entries()){
    check();
    progress(n,i+1,pages.length);
    const file=await layoutPng(mesh.points,groups.get(n),n,pageDimensions(layout,n,base));
    check();
    const path=single?stem+'.png':stem+'.'+n+'.png';
    if(page||scope&&pages.length===1){downloadTexture(file,path);return;}
    if((total+=file.size)>512*1024**2)throw Error('瓦片压缩包超过 512 MiB，请分别导出');
    files[path]=new Uint8Array(await file.arrayBuffer());
  }
  const {zipSync}=await import('three/addons/libs/fflate.module.js');
  check();
  downloadTexture(new Blob([zipSync(files,{level:0})],{type:'application/zip'}),stem+'.zip');
}
