import {uvDrawingName,drawingBoardPlan} from './uv-drawing-board.mjs';
import {drawingDocumentLimit,transformUVSelection} from './uv-selection-geometry.mjs';
import {documentClip,editingSide} from './image-document-size.mjs';
import {tileOrigin} from './uv-page-navigation.mjs';
import {encodePins,decodePins} from './uv-pins.mjs';

export const confirmUVMask=()=>confirm('所选 UV 超出单个矢量选区的容量。改为保存灰度选区？8K 画板将保留原尺寸蒙版，画笔选区使用 4096 编辑网格。');

// A face can span multiple UV charts. Remember the selected triangles, not
// volatile island numbers. A chart edit must never pull in the rest of a face.
const maxRecord=32768;
export function captureUVFaces(mesh,{mode,ids,slot,set}){
  if(!mesh.pinTopology||!ids.size||![2,3].includes(mode))return;
  const triangles=new Set();
  const count=mesh.triangles.length;
  if(ids.size===mesh.groups[mode].length)return {slot,set,all:mesh.pinTopology,count};
  for(let i=0;i<count;i++){
    const t=mesh.triangles[i];
    if(!ids.has(mode===2?t.face:t.island))continue;
    triangles.add(i);
    // Bound scratch space for a very dense partial pick. The ordinary
    // selection still works when local face recall is unavailable.
    if(count>maxRecord*6&&triangles.size>maxRecord/2)return;
  }
  const packed=encodePins(mesh.pinTopology,count,triangles);
  if(packed&&packed.length<=maxRecord)return {slot,set,packed};
}

function* selectedTriangles(mesh,{mode,ids}){
  if(!ids?.size||![2,3].includes(mode))throw Error('请先选择 UV 面或岛');
  for(const t of mesh.triangles){
    if(ids.has(mode===2?t.face:t.island))yield t.ids.map(i=>mesh.points[i]);
  }
}

// A fresh read has ordered corners. Reuse these directly without building a
// second topology or retaining a copy of the mesh in the drawing workspace.
function* recalledTriangles(layout,ids){
  let index=0;
  for(const {vertices,corners} of layout)for(let i=0;i<corners.length;i+=3,index++){
    if(!ids||ids.has(index))yield [vertices[corners[i]],vertices[corners[i+1]],vertices[corners[i+2]]];
  }
}

export function recallUVSelection(stored,result,scope,documentId,board,allowMask){
  const {pinTopology,layout}=result;
  const count=layout.reduce((n,part)=>n+part.corners.length/3,0);
  const invalid='网格或接缝已变化，请到 UV 编辑器重新选面';
  if(!pinTopology||scope.slot!==stored.slot||scope.set!==stored.set||result.set!==stored.set)throw Error(invalid);
  let ids;
  if(stored.all){
    if(stored.all!==pinTopology||stored.count!==count)throw Error(invalid);
  }else{
    if(typeof stored.packed!=='string'||stored.packed.length>maxRecord)throw Error(invalid);
    try{ids=decodePins(stored.packed,pinTopology,count);}
    catch{throw Error(invalid);}
    if(!ids?.size)throw Error(invalid);
  }
  return saveRegion(recalledTriangles(layout,ids),scope,documentId,board,allowMask);
}

// Feed each triangle as an outer ring to the same Rust nonzero overlay that
// edits drawing selections. This unions overlaps (including mirrored faces),
// keeps holes, and clips at the tile, without joining disconnected islands.
function regionOnBoard(triangles,page,board,allowMask){
  const [u,v]=tileOrigin(page),regions=[];
  let x0=u,y0=v,x1=u+1,y1=v+1;
  for(const [a,b,c] of triangles){
    const left=Math.min(a[0],b[0],c[0]),right=Math.max(a[0],b[0],c[0]);
    if(right<=u||left>=u+1)continue;
    const top=Math.min(a[1],b[1],c[1]),bottom=Math.max(a[1],b[1],c[1]);
    if(bottom<=v||top>=v+1)continue;
    x0=Math.min(x0,left);x1=Math.max(x1,right);
    y0=Math.min(y0,top);y1=Math.max(y1,bottom);
    regions.push([[a,b,c]]);
  }
  if(!regions.length)return null;
  // Selection inputs occupy [0,1]. Include off-page vertices in the source
  // frame, then let the overlay intersect actual edges, never clamp vertices.
  const w=x1-x0,h=y1-y0;
  if(x0||y0||w!==1||h!==1){
    for(const r of regions)r[0]=r[0].map(([x,y])=>[(x-x0)/w,(y-y0)/h]);
  }
  const frame=documentClip(board),[l,t,r,b]=frame;
  const transform={pivot:[0,0],angle:0,scale:[w*(r-l),h*(b-t)],
    offset:[l+(x0-u)*(r-l),t+(y0-v)*(b-t)]};
  const nativeUV=Math.max(board.width,board.height)>editingSide;
  const project=list=>transformUVSelection({rect:[0,0,1,1],regions:list},transform,frame,nativeUV);
  const complex=e=>/轮廓过于复杂/.test(e.message);
  const limit='所选 UV 轮廓过于复杂，请减少面或岛，分批保存选区';
  try{return project(regions);}
  catch(error){
    if(!complex(error))throw error;
    if(!allowMask)throw Error(limit);
    if(!allowMask())return false;
  }
  // Each part respects the ordinary drawing stroke limits. Combining these
  // opaque white strokes over black is a union even if a part cuts an island.
  const parts=[];
  function split(list){
    if(parts.length>=128||list.length<2)throw Error(limit);
    const mid=Math.floor(list.length/2);
    for(const half of [list.slice(0,mid),list.slice(mid)]){
      try{
        const part=project(half);
        if(!part||parts.length>=128)throw Error(limit);
        parts.push(part);
      }catch(error){
        if(!complex(error)||error.message===limit)throw error;
        split(half);
      }
    }
  }
  split(regions);
  return {parts};
}

export function uvSelectionCommand(mesh,scope,documentId,board,allowMask){
  return saveRegion(selectedTriangles(mesh,scope),scope,documentId,board,allowMask);
}

function saveRegion(triangles,scope,documentId,board,allowMask){
  const region=regionOnBoard(triangles,scope.page,board,allowMask);
  if(region===false)return null;
  if(!region)throw Error('所选 UV 在瓦片 '+scope.page+' 内没有可绘制区域');
  const {slot,page,set}=scope;
  const name=uvDrawingName(slot,set,page,new Set(board.selections?.map(s=>s.name)));
  if(region.parts)return {op:'image',action:'saveUVSelection',documentId,patch:{name},parts:region.parts};
  return {op:'image',action:'saveSelection',documentId,patch:{name,...region}};
}

// Plan every board first. An oversize contour or a rejected last tile must
// leave the original project untouched and must not persist any guide prefs.
export function drawingSelectionPlan(doc,mesh,scope,targets,edges,{selection,allowMask}){
  const documents={...doc.paint.imageDocuments};
  const free=drawingDocumentLimit()-Object.keys(documents).length;
  if(targets.length>free)throw Error('当前工程还可新建 '+free+' 张画板，请减少所选瓦片');
  const draft={paint:{imageDocuments:documents}},operations=[],boards=[];
  for(const {page,size} of targets){
    const local={...scope,page,size};
    const lines=edges.get(page);
    if(!selection&&!lines?.length)throw Error('该瓦片没有可参考的 UV 线');
    const {documentId,layerId,operations:edits}=drawingBoardPlan(draft,local);
    const board=edits[0].patch;
    let selectionName;
    if(selection){
      const op=uvSelectionCommand(mesh,local,documentId,board,targets.length===1?allowMask:()=>{
        throw Error('瓦片 '+page+' 需要灰度选区，请按瓦片分别新建。本次没有创建画板');
      });
      if(!op)return null;
      edits.push(op);
      selectionName=op.patch.name;
    }
    documents[documentId]=board;
    operations.push(...edits);
    const {slot,set}=scope;
    const prefs={material:slot,slot,set,page,current:true,outline:!!lines?.some(e=>e.boundary),enabled:!!lines?.length};
    boards.push({documentId,layerId,selectionName,prefs});
  }
  return {operations,boards};
}
