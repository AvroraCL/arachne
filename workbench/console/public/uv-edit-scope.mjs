import {tileSize} from './texture-layout.mjs';
import {tilePaintBindings,insideTile} from './uv-tile-paint.mjs';
import {chartTile} from './uv-stitch.mjs';

// Positions alone cannot distinguish the right edge of 1012 from the
// left edge of 1013. Resolve only boundary-only selections against the
// originating charts. Never transfer one page when two share the vertex.
const boundaryCache=new WeakMap();
function boundaryOwners(mesh){
  const cached=boundaryCache.get(mesh);
  if(cached&&cached.version===mesh.positionVersion)return cached.owners;
  const owners=new Uint16Array(mesh.points.length);
  for(const group of mesh.groups[3]){
    const tile=chartTile(mesh,group)??1;
    for(const id of group)owners[id]=owners[id]&&owners[id]!==tile?1:tile;
  }
  boundaryCache.set(mesh,{version:mesh.positionVersion,owners});
  return owners;
}

function onGridLine(mesh,ids){
  const [x,y]=mesh.points[ids.values().next().value];
  let u=Number.isInteger(x),v=Number.isInteger(y);
  for(const id of ids){
    u&&=mesh.points[id][0]===x;
    v&&=mesh.points[id][1]===y;
    if(!u&&!v)return false;
  }
  return true;
}

export function selectionPage(mesh,ids){
  const any=ids.size??ids.length;
  if(any&&mesh.groups?.[3]&&onGridLine(mesh,ids)){
    const owners=boundaryOwners(mesh);
    let page;
    for(const id of ids){
      const owner=owners[id];
      if(owner===1||page&&owner&&page!==owner)return;
      if(owner)page=owner;
    }
    if(page)return page;
  }
  const tile=chartTile(mesh,any?ids:mesh.points.keys());
  if(tile!==1001){
    for(const id of any?ids:mesh.points.keys())if(!insideTile(1001,...mesh.points[id]))return tile;
  }
  return 1001;
}

export function editScope(layout,page,base,keepPaint){
  if(keepPaint&&!page)throw Error('保持涂装时请只选择同一瓦片内的 UV');
  const tile=page>1001&&layout.tiles.find(t=>t.number===page);
  const side=tile&&tileSize(layout,page);
  const size=side?[side,side]:base;
  if(keepPaint&&page>1001){
    if(!tilePaintBindings(tile).length)
      throw Error('瓦片 '+page+' 没有独立贴图。若仅调整 UV，请先关闭“移动 UV 时保持涂装”');
    return {size,operation:{tile:page,size,transferTile:true,keepPaint:false,udim:true}};
  }
  return {size,operation:{keepPaint,udim:!keepPaint}};
}
