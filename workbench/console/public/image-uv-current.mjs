// The same page partition, clipping and Rust path writer as UV > Export.
// Only a wire overlay is kept, never a second editable mesh or an 8K canvas.
import {uvTopology} from './uv-topology.mjs';
import {navigationPages,layoutEdges} from './uv-page-navigation.mjs';
import {wireSignature} from './uv-drawing-reference.mjs';
import {layoutSvg} from './uv-layout-export.mjs';

export async function readGuideMesh({id,name,revision,set},signal){
  const response=await fetch('/api/projects/'+id+'/paint/mesh-edit',{
    method:'POST',signal,headers:{'Content-Type':'application/json'},
    body:JSON.stringify({revision,preview:true,uvMaterial:name,uvSet:set})
  });
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'无法读取当前 UV');
  signal.throwIfAborted();
  return result;
}

export async function currentGuide(source,signal,choices){
  const result=await readGuideMesh(source,signal);
  return currentGuideLines(result,source.layout,source.size,source.page,signal,choices,source.outline,true);
}

export function currentGuideLines(result,layout,size,page,signal,choices,outline=false,checkReference=false){
  const mesh=uvTopology(result.layout);
  const pages=navigationPages(mesh,layout);
  const groups=pages.length===1?new Map([[1001,mesh.edges]]):layoutEdges(mesh);
  const available=pages.filter(n=>groups.get(n)?.length);
  const selected=page??available[0];
  const selection={sets:result.sets??[0],set:result.set??0,pages:available,page:selected};
  choices(selection);
  if(!available.length)throw Error('没有可显示的 UV 线');
  if(!groups.has(selected))throw Error('当前瓦片为空，请切换到其他瓦片');
  const lines=groups.get(selected);
  const edges=outline?lines.filter(e=>e.boundary):lines;
  if(!edges.length)throw Error('当前瓦片没有岛边界，请切换到线稿');
  const svg=layoutSvg(mesh.points,edges,selected,size,()=>signal.throwIfAborted(),true);
  if(!checkReference)return svg;
  return Promise.all([svg,wireSignature(mesh,lines,signal)]).then(([blob,wire])=>{
    signal.throwIfAborted();
    choices({...selection,wire});
    return blob;
  });
}
