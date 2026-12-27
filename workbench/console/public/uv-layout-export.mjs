import {downloadTexture} from './texture-output.mjs';
import {layoutEdges,pageDimensions} from './uv-page-navigation.mjs';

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

export async function exportLayouts({mesh,name,layout,base,page,single,check,progress}){
  const groups=single?new Map([[1001,mesh.edges]]):layoutEdges(mesh,page);
  const pages=page?[page]:[...groups.keys()].sort((a,b)=>a-b);
  if(!pages.length)throw Error('没有可导出的 UV 线');
  const stem=name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'-')+'-UV';
  const files=Object.create(null);
  let total=0;
  for(const [i,n] of pages.entries()){
    check();
    progress(n,i+1,pages.length);
    const file=await layoutPng(mesh.points,groups.get(n),n,pageDimensions(layout,n,base));
    check();
    const path=single?stem+'.png':stem+'.'+n+'.png';
    if(page){downloadTexture(file,path);return;}
    if((total+=file.size)>512*1024**2)throw Error('瓦片压缩包超过 512 MiB，请分别导出');
    files[path]=new Uint8Array(await file.arrayBuffer());
  }
  const {zipSync}=await import('three/addons/libs/fflate.module.js');
  check();
  downloadTexture(new Blob([zipSync(files,{level:0})],{type:'application/zip'}),stem+'.zip');
}
