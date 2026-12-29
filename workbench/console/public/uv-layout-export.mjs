import {downloadTexture} from './texture-output.mjs';
import {uvBorderSide} from './uv-topology.mjs';
import {uvSVGPaths} from './uv-selection-geometry.mjs';
import {layoutEdges,pageDimensions,tileOrigin} from './uv-page-navigation.mjs';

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
  const selected=new Map(),sides=new Map(),n=mesh.points.length;
  const key=(a,b)=>Math.min(a,b)*n+Math.max(a,b);
  for(const t of mesh.triangles)if(ids.has(t.face)){
    const v=t.ids;
    for(let i=0;i<3;i++){
      const k=key(v[i],v[(i+1)%3]);
      selected.set(k,(selected.get(k)??0)+1);
      const side=uvBorderSide(mesh.points[v[i]],mesh.points[v[(i+1)%3]],mesh.points[v[(i+2)%3]]);
      if(side)sides.set(k,(sides.get(k)??0)|side);
    }
  }
  const result=[];
  for(const edge of edges){
    const k=key(...edge.ids),count=selected.get(k);
    if(!count||outline&&count!==1)continue;
    // Selected faces can own just one side of a two-tile border.
    const side=edge.tileSides&&sides.get(k);
    result.push(side&&side!==edge.tileSides?{...edge,tileSides:side}:edge);
  }
  return result;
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

// Keep exports editable: the Rust kernel walks the edge graph and
// returns compact SVG paths rather than a layer per triangle edge.
const limit=32768,stride=28;
function packLines(data,points,edges,start,count,[x,y],[w,h],boundary){
  for(let j=0;j<count;j++){
    const edge=edges[start+j],{island,ids:[a,b]}=edge,i=j*stride;
    data.setUint32(i,island,true);
    data.setUint32(i+4,a,true);data.setUint32(i+8,b,true);
    data.setFloat32(i+12,(points[a][0]-x)*w,true);
    data.setFloat32(i+16,(points[a][1]-y)*h,true);
    data.setFloat32(i+20,(points[b][0]-x)*w,true);
    data.setFloat32(i+24,(points[b][1]-y)*h,true);
    if(boundary&&edge.boundary)boundary.ids[boundary.count++]=start+j;
  }
}

async function writeSVG(page,size,length,check,guide,read){
  const [w,h]=size;
  const chunks=[`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" stroke="${guide?'#a7dbfd':'#191919'}" stroke-width="1.5" stroke-linejoin="round">
`];
  for(let start=0;start<length;start+=limit){
    if(start)await new Promise(resolve=>setTimeout(resolve,0));
    check();
    const result=uvSVGPaths(size,start,read(start,Math.min(limit,length-start)));
    if(result.length)chunks.push(result);
  }
  if(chunks.length===1)throw Error('瓦片 '+page+' 内没有可导出的 UV 线');
  chunks.push('</svg>');
  return new Blob(chunks,{type:'image/svg+xml'});
}

export async function layoutSvg(points,edges,page,size,check=()=>{},guide=false){
  if(!edges?.length)throw Error('瓦片 '+page+' 内没有可导出的 UV 线');
  const origin=tileOrigin(page);
  const bytes=new Uint8Array(Math.min(limit,edges.length)*stride);
  const data=new DataView(bytes.buffer);
  return writeSVG(page,size,edges.length,check,guide,(start,count)=>{
    packLines(data,points,edges,start,count,origin,size);
    return bytes.subarray(0,count*stride);
  });
}

// One visible sheet only. Keep the kernel input, not JS mesh objects or
// both SVG/bitmap variants. Bigger sheets stay on the streaming path above.
export function packedGuide(points,lines,page,size){
  if(!lines.length||lines.length*(stride+4)>4*1024*1024)return;
  const bytes=new Uint8Array(lines.length*stride);
  const boundary={ids:new Uint32Array(lines.length),count:0};
  packLines(new DataView(bytes.buffer),points,lines,0,lines.length,tileOrigin(page),size,boundary);
  return {bytes,indices:boundary.ids.subarray(0,boundary.count),page,size};
}

export function packedGuideSVG({bytes,indices,page,size},outline,check){
  if(!outline)return writeSVG(page,size,bytes.length/stride,check,true,
    (start,count)=>bytes.subarray(start*stride,(start+count)*stride));
  if(!indices.length)throw Error('当前瓦片没有岛边界，请切换到线稿');
  const block=new Uint8Array(Math.min(limit,indices.length)*stride);
  return writeSVG(page,size,indices.length,check,true,(start,count)=>{
    for(let j=0;j<count;j++){
      const offset=indices[start+j]*stride;
      block.set(bytes.subarray(offset,offset+stride),j*stride);
    }
    return block.subarray(0,count*stride);
  });
}

export async function exportLayouts({mesh,name,layout,base,page,single,scope,format='png',check,progress}){
  check();
  const encode=format==='svg'?layoutSvg:layoutPng;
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
    const file=await encode(mesh.points,groups.get(n),n,pageDimensions(layout,n,base),check);
    check();
    const path=stem+(single?'':'.'+n)+'.'+format;
    if(page||scope&&pages.length===1){downloadTexture(file,path);return;}
    if((total+=file.size)>512*1024**2)throw Error('瓦片压缩包超过 512 MiB，请分别导出');
    files[path]=new Uint8Array(await file.arrayBuffer());
  }
  const {zipSync}=await import('three/addons/libs/fflate.module.js');
  check();
  downloadTexture(new Blob([zipSync(files,{level:0})],{type:'application/zip'}),stem+'.zip');
}
