import {planMeshFaces,planTriangleQuads} from './public/uv-selection-geometry.mjs';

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

export function quadPairs(mesh,ids,copy=false){
  const {pairs,separate,next}=(!copy&&planTriangleQuads(mesh,ids))||
    plan(mesh,ids,copy?'autoPairs':'quads',[],copy?{nextVertex:mesh.nextVertex}:undefined);
  const rows=[...mesh.faces],out=[];
  if(separate){
    // Keep split UVs, normals and edge marks on each independent shell.
    const original=new Map(),changed=new Set();
    for(const [i,j,id] of separate){
      const row=rows[i];
      if(!changed.has(i)){
        const face=row[1].slice();face.sourceTriangles=row[1].sourceTriangles;
        mesh.faces.set(row[0],face);row[1]=face;changed.add(i);
      }
      const c=row[1][j];original.set(id,c.id);row[1][j]={...c,id};
    }
    mesh.nextVertex=next;
    for(const k of ['seams','sharpEdges'])if(mesh[k]?.length){
      const key=(a,b)=>a<b?a+':'+b:b+':'+a;
      const marked=new Set(mesh[k].map(([a,b])=>key(a,b))),result=new Map();
      for(const [,face] of rows)face.forEach(({id:a},i)=>{
        const b=face[(i+1)%face.length].id;
        if(marked.has(key(original.get(a)??a,original.get(b)??b)))result.set(key(a,b),[a,b]);
      });
      mesh[k]=[...result.values()];
    }
  }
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
