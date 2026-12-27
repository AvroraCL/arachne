import {tileSize} from './texture-layout.mjs';
import {tilePaintBindings,insideTile} from './uv-tile-paint.mjs';
import {chartTile} from './uv-stitch.mjs';

// A single selected vertex can lie exactly on a shared border. Preserve
// the old 1001 behavior in that case, without guessing between other tiles.
export function selectionPage(mesh,ids){
  const any=ids.size??ids.length;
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
