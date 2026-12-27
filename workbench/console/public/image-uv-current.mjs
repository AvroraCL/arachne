// The same page partition, clipping and Rust path writer as UV > Export.
// Only a wire overlay is kept, never a second editable mesh or an 8K canvas.
import {decodeMesh,meshMime} from './mesh-wire.mjs';
import {uvWireTopology} from './uv-topology.mjs';
import {navigationPages,layoutEdges} from './uv-page-navigation.mjs';
import {wireSignature} from './uv-drawing-reference.mjs';
import {layoutSvg,packedGuide,packedGuideSVG} from './uv-layout-export.mjs';

export async function readGuideMesh({id,name,revision,set},signal){
  const response=await fetch('/api/projects/'+id+'/paint/mesh-edit',{
    method:'POST',signal,headers:{'Content-Type':'application/json'},
    body:JSON.stringify({revision,preview:true,uvMaterial:name,uvSet:set,
      previewEncoding:'binary32',uvEncoding:'uvGuide32'})
  });
  const result=response.ok&&response.headers.get('content-type')===meshMime?
    decodeMesh(await response.arrayBuffer()):await response.json();
  if(!response.ok)throw Error(result.error||'无法读取当前 UV');
  signal.throwIfAborted();
  return result;
}

function wireSVG(points,lines,page,size,signal,outline,packed){
  if(packed)return packedGuideSVG(packed,outline,()=>signal.throwIfAborted());
  const edges=outline?lines.filter(e=>e.boundary):lines;
  if(!edges.length)throw Error('当前瓦片没有岛边界，请切换到线稿');
  return layoutSvg(points,edges,page,size,()=>signal.throwIfAborted(),true);
}

export async function currentGuide(source,signal,choices,opening,previous){
  if(previous?.packed&&!opening)return packedGuideSVG(previous.packed,source.outline,()=>signal.throwIfAborted());
  if(opening&&opening.mesh.positionVersion===opening.version){
    const {mesh,lines,page,sets,set,pages,wire}=opening;
    const packed=packedGuide(mesh.points,lines,page,source.size);
    const svg=await wireSVG(mesh.points,lines,page,source.size,signal,source.outline,packed);
    signal.throwIfAborted();
    // Large pages yield while encoding. Drop a wire changed mid-export.
    if(mesh.positionVersion===opening.version){
      choices({sets,set,pages,page,wire,packed});
      return svg;
    }
  }
  const result=await readGuideMesh(source,signal);
  return currentGuideLines(result,source.layout,source.size,source.page,signal,choices,source.outline,true);
}

export function currentGuideLines(result,layout,size,page,signal,choices,outline=false,checkReference=false){
  const mesh=uvWireTopology(result.layout);
  const pages=navigationPages(mesh,layout);
  const occupied=new Set();
  const groups=pages.length===1?new Map([[1001,mesh.edges]]):layoutEdges(mesh,page,mesh.edges,occupied);
  const available=pages.filter(n=>occupied.has(n)||groups.get(n)?.length);
  const selected=page??available[0];
  const selection={sets:result.sets??[0],set:result.set??0,pages:available,page:selected};
  choices(selection);
  if(!available.length)throw Error('没有可显示的 UV 线');
  if(!groups.has(selected))throw Error('当前瓦片为空，请切换到其他瓦片');
  const lines=groups.get(selected);
  const packed=checkReference?packedGuide(mesh.points,lines,selected,size):undefined;
  const svg=wireSVG(mesh.points,lines,selected,size,signal,outline,packed);
  if(!checkReference)return svg;
  return Promise.all([svg,wireSignature(mesh,lines,signal)]).then(([blob,wire])=>{
    signal.throwIfAborted();
    choices({...selection,wire,packed});
    return blob;
  });
}
