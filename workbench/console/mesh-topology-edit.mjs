// GLB adapter for the Rust polygon planner. Operation inputs use render rows;
// the planner joins by vertex identity and returns references to face corners.
import {blendData} from './mesh-corner-data.mjs';
import {edgeKey,triangles} from './mesh-glb.mjs';
import {planMeshFaces} from './public/uv-selection-geometry.mjs';
import {deletionStep} from './mesh-delete.mjs';

export const topologyTypes=new Set(['knife','subdivideEdges','dissolveVertices','dissolveEdges']);
const index=value=>Number.isSafeInteger(value)&&value>=0;
const anchor=v=>Array.isArray(v)&&v.length===3&&index(v[0])&&index(v[1])&&v[0]!==v[1]&&
  Number.isFinite(v[2])&&v[2]>=0&&v[2]<=1;

export function topologyParts(operation,count){
  if(operation.type!=='knife'){
    const mode=operation.type==='dissolveVertices'?'vertex':'edge';
    return deletionStep({operation:{...operation,type:'deleteElements',mode}},count).parts;
  }
  const {parts}=operation;
  if(!Array.isArray(parts)||!parts.length||parts.length>4096)throw Error('请选择切割分区');
  const seen=new Set();let total=0;
  return parts.map(part=>{
    const {primitive,cuts}=part??{};
    if(!index(primitive)||seen.has(primitive))throw Error('切割分区重复或失效');
    seen.add(primitive);
    if(!Array.isArray(cuts)||!cuts.length||(total+=cuts.length)>4096||!cuts.every(segment=>
      Array.isArray(segment)&&segment.length===3&&index(segment[0])&&anchor(segment[1])&&anchor(segment[2])))
      throw Error('切线端点无效，请在网格的边上落刀');
    return {primitive,cuts};
  });
}
function interpolate(face,[id,i,t],positions,weights){
  if(i>=face.length){
    const w=weights[i-face.length];
    const avg=field=>face.reduce((sum,c,k)=>sum.addScaledVector(c[field],w[k]),face[0][field].clone().setScalar(0));
    return {id,p:avg('p'),uv:avg('uv'),n:face.every(c=>c.n)?avg('n').normalize():null,
      extra:blendData(face.map(c=>c.extra),w)};
  }
  const a=face[i],b=face[(i+1)%face.length];
  if(!t)return a;
  // Opposite half-edges can round in opposite directions (especially near
  // zero). A welded group must share one exact position across UV seams.
  if(!positions.has(id))positions.set(id,a.p.clone().lerp(b.p,t));
  return {id,extra:a.extra&&blendData([a.extra,b.extra],[1-t,t]),p:positions.get(id),uv:a.uv.clone().lerp(b.uv,t),
    n:a.n&&b.n?a.n.clone().lerp(b.n,t).normalize():null};
}
export function splitMarkers(marked,chains){
  if(!marked)return;
  const edges=new Map(chains.map(c=>[edgeKey(c[0],c.at(-1)),c]));
  return marked.flatMap(([a,b])=>{
    const chain=edges.get(edgeKey(a,b));
    return chain?chain.slice(1).map((value,i)=>[chain[i],value]):[[a,b]];
  });
}
function split(mesh,rows,plan){
  const touched=new Set(),positions=new Map(),fans=new Map(plan.fans);
  for(const [row,polygons] of plan.edits){
    const [id,old]=rows[row];
    for(const [j,poly] of polygons.entries()){
      const face=poly.map(ref=>interpolate(old,ref,positions,plan.weights)),key=j?mesh.nextFace++:id;
      const pivot=fans.get(row);
      if(pivot!=null)face.sourceTriangles=Array.from({length:face.length-2},(_,k)=>
        [pivot,(pivot+k+1)%face.length,(pivot+k+2)%face.length]);
      else triangles(face);
      mesh.faces.set(key,face);
      if(polygons.length>1)touched.add(key);
    }
  }
  mesh.seams=splitMarkers(mesh.seams,plan.chains);
  mesh.sharpEdges=splitMarkers(mesh.sharpEdges,plan.chains);
  mesh.nextVertex=plan.nextVertex;
  return touched;
}
// Join consecutive pieces of an inherited seam or sharp edge without
// extending a partial mark over the unmarked half of an edge.
function joinMarkers(markers,collapsed){
  if(!markers?.length)return markers;
  const adj=new Map();
  for(const [a,b] of markers){
    if(!adj.has(a))adj.set(a,new Set());
    if(!adj.has(b))adj.set(b,new Set());
    adj.get(a).add(b);adj.get(b).add(a);
  }
  for(const v of collapsed){
    const pair=adj.get(v);
    if(!pair)continue;
    if(pair.size!==2)throw Error('融并会截断接缝或锐边，请保留顶点');
    const [a,b]=pair;
    adj.get(a).delete(v);adj.get(b).delete(v);
    adj.get(a).add(b);adj.get(b).add(a);adj.delete(v);
  }
  return Array.from(adj,([a,links])=>Array.from(links).filter(b=>a<b).map(b=>[a,b])).flat();
}
function dissolve(mesh,rows,plan,keepTriangles){
  if(plan.collapsed?.length){
    mesh.seams=joinMarkers(mesh.seams,plan.collapsed);
    mesh.sharpEdges=joinMarkers(mesh.sharpEdges,plan.collapsed);
  }
  const touched=new Set();
  for(const group of plan.groups){
    const key=rows[group.rows[0]][0],face=group.ring.map(([row,i])=>rows[row][1][i]);
    if(keepTriangles&&!group.simplified){
      // A dissolved edge disappears from edit topology, but its original
      // tessellation preserves the authored image on a slightly curved patch.
      const positions=new Map(face.map((corner,i)=>[corner.id,i]));
      face.sourceTriangles=group.rows.flatMap(row=>{
        const old=rows[row][1];
        return triangles(old).map(tri=>tri.map(i=>positions.get(old[i].id)));
      });
    }
    triangles(face);
    for(const row of group.rows.slice(1))mesh.faces.delete(rows[row][0]);
    mesh.faces.set(key,face);touched.add(key);
  }
  return touched;
}
export function editTopology({node,type,parts,useVerts=false,count=1,uvMode,subdivisionV2},{part,indexSelection,reserveAtlas,chartFaces}){
  const selection=[];
  for(const {primitive,cuts,selected} of parts){
    const mesh=part(node,primitive),rows=[...mesh.faces],faces=rows.map(([,face])=>face.map(c=>[c.id,c.p.toArray(),c.uv.toArray()]));
    const id=i=>{if(mesh.renderIds[i]==null)throw Error('顶点选区已变化');return mesh.renderIds[i];};
    const point=([a,b,t])=>[id(a),id(b),t];
    const rowFor=new Map(rows.map(([key],i)=>[key,i]));
    const plan=planMeshFaces({mode:type,faces,subdivisionV2,useVerts,interpolateUv:uvMode==='interpolate',segments:count,selected:[],picked:selected?.map(id),nextVertex:mesh.nextVertex,
      protected:[...mesh.seams??[],...mesh.sharpEdges??[]],
      cuts:cuts?.map(([triangle,a,b])=>{
        const row=rowFor.get(mesh.triFaces[triangle]);
        if(row==null)throw Error('切割面已变化');
        return [row,point(a),point(b)];
      })});
    const touched=plan.edits?split(mesh,rows,plan):dissolve(mesh,rows,plan,type==='dissolveEdges');
    // Only discontinuous groups need a replacement UV chart. Allocate
    // outside every surviving island, including shared material users.
    const changed=plan.groups?.filter(g=>g.reproject);
    if(changed?.length){
      reserveAtlas(node,primitive,mesh);
      chartFaces(mesh,changed.map(g=>mesh.faces.get(rows[g.rows[0]][0])));
    }
    indexSelection(mesh);
    const result={primitive,triangles:mesh.triFaces.flatMap((id,i)=>touched.has(id)?[i]:[])};
    if(plan.edits){
      const first=new Map();
      mesh.renderIds.forEach((id,i)=>{if(!first.has(id))first.set(id,i);});
      result.edges=plan.edges.flatMap(pair=>pair.map(id=>first.get(id)));
      result.vertices=[...new Set(result.edges)];
    }
    selection.push(result);
  }
  return {selection:{node,parts:selection,...selection[0]}};
}
