import {uvDrawingName,drawingBoardPlan} from './uv-drawing-board.mjs';
import {drawingDocumentLimit,transformUVSelection} from './uv-selection-geometry.mjs';
import {documentClip} from './image-document-size.mjs';
import {tileOrigin} from './uv-page-navigation.mjs';

// Feed each triangle as an outer ring to the same Rust nonzero overlay that
// edits drawing selections. This unions overlaps (including mirrored faces),
// keeps holes, and clips at the tile, without joining disconnected islands.
function regionOnBoard(mesh,{mode,ids,page},board,allowMask){
  if(!ids?.size||![2,3].includes(mode))throw Error('请先选择 UV 面或岛');
  const [u,v]=tileOrigin(page),regions=[];
  let x0=u,y0=v,x1=u+1,y1=v+1;
  for(const t of mesh.triangles){
    if(!ids.has(mode===2?t.face:t.island))continue;
    const a=mesh.points[t.ids[0]],b=mesh.points[t.ids[1]],c=mesh.points[t.ids[2]];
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
  const project=list=>transformUVSelection({rect:[0,0,1,1],regions:list},transform,frame);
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
  const region=regionOnBoard(mesh,scope,board,allowMask);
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
