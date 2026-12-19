import {planMeshFaces} from './public/uv-selection-geometry.mjs';

export function plan(mesh,ids,mode,picked,options){
  const rows=[...mesh.faces],selected=[];
  const faces=rows.map(([id,face],i)=>{
    if(ids.has(id))selected.push(i);
    return face.map(c=>[c.id,c.p.toArray(),c.uv.toArray()]);
  });
  const protectedEdges=[...mesh.sharpEdges??[],...mesh.seams??[]];
  return planMeshFaces({...options,mode,faces,selected,protected:protectedEdges,picked});
}

// Explicit joining and transient loop inference use the same Rust pairing.
// A split secondary UV, skin or color is a boundary even if UV0 is continuous.
function compatible(a,b){
  if(a.extra!==b.extra&&JSON.stringify(a.extra)!==JSON.stringify(b.extra))return false;
  return !a.n||!b.n||a.n.distanceToSquared(b.n)<1e-10;
}

export function quadPairs(mesh,ids){
  const {pairs}=plan(mesh,ids,'quads'),rows=[...mesh.faces],out=[];
  for(const [a,i,b,j] of pairs){
    const [id,f]=rows[a],[drop,g]=rows[b];
    if(mesh.slots&&mesh.slots.get(id)!==mesh.slots.get(drop))continue;
    if(!compatible(f[i],g[(j+1)%3])||!compatible(f[(i+1)%3],g[j]))continue;
    const quad=[f[(i+1)%3],f[(i+2)%3],f[i],g[(j+2)%3]];
    quad.sourceTriangles=[[2,0,1],[0,2,3]];
    out.push({id,drop,quad});
  }
  return out;
}
