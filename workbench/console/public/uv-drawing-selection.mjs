import {uvDrawingName} from './uv-drawing-board.mjs';
import {documentClip} from './image-document-size.mjs';
import {tileOrigin} from './uv-page-navigation.mjs';
import {transformUVSelection} from './uv-selection-geometry.mjs';

// Feed each triangle as an outer ring to the same Rust nonzero overlay that
// edits drawing selections. This unions overlaps (including mirrored faces),
// keeps holes, and clips at the tile, without joining disconnected islands.
function regionOnBoard(mesh,{mode,ids,page},board,allowMask){
  if(!ids?.size||![2,3].includes(mode))throw Error('请先选择 UV 面或岛');
  const [u,v]=tileOrigin(page),regions=[];
  let x0=u,y0=v,x1=u+1,y1=v+1;
  for(const t of mesh.triangles){
    if(!ids.has(mode===2?t.face:t.island))continue;
    const triangle=t.ids.map(i=>mesh.points[i]);
    if(triangle.every(([x])=>x<=u)||triangle.every(([x])=>x>=u+1)||
      triangle.every(([,y])=>y<=v)||triangle.every(([,y])=>y>=v+1))continue;
    for(const [x,y] of triangle){
      x0=Math.min(x0,x);x1=Math.max(x1,x);
      y0=Math.min(y0,y);y1=Math.max(y1,y);
    }
    regions.push([triangle]);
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
