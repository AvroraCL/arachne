import {chartTile} from './uv-stitch.mjs';
import {validUVVertex} from './texture-layout.mjs';

// Classify whole islands before the dialog opens. Keep primitive-local
// identifiers, just like uvAtlas.selection and the pinned-island filter.
export function atlasTiles(mesh){
  if(mesh.points.every(([u,v])=>validUVVertex(u,v,false)))return;
  const tiles=mesh.groups[3].map(ids=>chartTile(mesh,ids));
  let row=0;
  const mapping=mesh.layout.map(p=>{
    const lookup=new Map();
    for(const id of p.islands)lookup.set(id,tiles[mesh.triangles[row++].island]);
    return lookup;
  });
  const all=mapping.map(ids=>[...ids.keys()]);
  return (selection=all)=>{
    const available=new Set();
    let outside=0;
    for(const [i,ids] of selection.entries())for(const id of ids){
      const tile=mapping[i].get(id);
      if(tile)available.add(tile);
      else outside++;
    }
    const options=[...available].sort((a,b)=>a-b);
    return {options,outside,select:tile=>selection.map((ids,i)=>ids.filter(id=>mapping[i].get(id)===tile))};
  };
}
