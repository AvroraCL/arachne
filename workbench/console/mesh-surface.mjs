import {capacity} from './public/uv-selection-geometry.mjs';
// Face loops remain the source of truth for UVs, split normals and selections.
// The Rust planner decides orientation per shell and pairs adjacent triangles.
import {edgeKey,polygonNormal,triangles} from './mesh-glb.mjs';
import {chartFaces} from './mesh-operators.mjs';
import {planMeshFaces} from './public/uv-selection-geometry.mjs';

export const seamTypes=new Set(['markSeam','clearSeam']);
export const edgeSurfaceTypes=new Set([...seamTypes,'fillEdges','bridgeEdges']);
export const surfaceTypes=new Set([...edgeSurfaceTypes,'fillVertices','flipNormals','normalsOutside','normalsInside','triangulateFaces','joinTriangles']);
const stale=()=>Error('网格选区已改变，请重新选择');

function chosen(mesh,selected){
  const picked=new Set(selected.map(i=>mesh.triFaces[i]));
  if(picked.has(undefined)||!picked.size)throw stale();
  return picked;
}
function mark(mesh,picked,marking){
  const valid=new Set(),edges=new Map(),marks=new Map();
  for(const [a,b] of mesh.seams??[])marks.set(edgeKey(a,b),[a,b]);
  for(const face of mesh.faces.values()){
    for(let i=0;i<face.length;i++)valid.add(edgeKey(face[i].id,face[(i+1)%face.length].id));
  }
  for(let i=0;i<picked.length;i+=2){
    const a=mesh.renderIds[picked[i]],b=mesh.renderIds[picked[i+1]],key=edgeKey(a,b);
    if(!valid.has(key))throw stale();
    const pair=[Math.min(a,b),Math.max(a,b)];
    edges.set(key,pair);
    if(marking)marks.set(key,pair);else marks.delete(key);
  }
  mesh.seams=[...marks.values()];
  return [...edges.values()];
}
function plan(mesh,ids,mode,picked){
  const rows=[...mesh.faces],selected=[];
  const faces=rows.map(([id,face],i)=>{
    if(ids.has(id))selected.push(i);
    return face.map(c=>[c.id,c.p.toArray(),c.uv.toArray()]);
  });
  const protectedEdges=[...mesh.sharpEdges??[],...mesh.seams??[]];
  return planMeshFaces({mode,faces,selected,protected:protectedEdges,picked});
}
function normals(type,mesh,ids){
  const rows=[...mesh.faces.keys()];
  const reverse=type==='flipNormals'?ids:new Set(plan(mesh,ids,type==='normalsInside'?'inside':'outside').reverse.map(i=>rows[i]));
  // A corner may also be used by an unselected face; never mutate it in place.
  for(const id of ids){
    const old=mesh.faces.get(id),flip=reverse.has(id);
    const face=old.map(c=>({...c}));
    if(flip)face.reverse();
    if(old.sourceTriangles)face.sourceTriangles=flip?old.sourceTriangles.map(t=>t.map(i=>face.length-1-i).reverse()):old.sourceTriangles;
    const direction=polygonNormal(face);
    for(const c of face){
      if(!c.n||c.n.lengthSq()<1e-12)c.n=direction;
      else if(c.n.dot(direction)<0)c.n=c.n.clone().negate();
    }
    mesh.faces.set(id,face);
  }
}
function triangulate(mesh,ids){
  let changed=0;
  const next=new Map();
  for(const [id,face] of mesh.faces){
    if(!ids.has(id)||face.length===3){next.set(id,face);continue;}
    changed++;
    for(const [k,tri] of triangles(face).entries()){
      const key=k===0?id:mesh.nextFace++;
      ids.add(key);next.set(key,tri.map(i=>face[i]));
    }
  }
  if(next.size>capacity.faces)throw Error('三角化后超过 本机 '+capacity.faces+' 面预算');
  mesh.faces=next;
  return changed;
}
function quads(mesh,ids){
  const {pairs}=plan(mesh,ids,'quads'),rows=[...mesh.faces];
  for(const [a,i,b,j] of pairs){
    const [id,f]=rows[a],[drop,g]=rows[b];
    const quad=[f[(i+1)%3],f[(i+2)%3],f[i],g[(j+2)%3]];
    quad.sourceTriangles=[[2,0,1],[0,2,3]];
    mesh.faces.set(id,quad);mesh.faces.delete(drop);ids.delete(drop);
  }
  return pairs.length;
}

function closeOpening({type,node,parts},{indexSelection,part,reserveAtlas}){
  if(parts.length!==1)throw Error('请在同一个网格材质分区内选择开口');
  const [{primitive,selected}]=parts,mesh=part(node,primitive);
  const picked=selected.map(i=>mesh.renderIds[i]);
  if(picked.includes(undefined))throw stale();
  const {faces,rings}=plan(mesh,new Set(),type,picked);
  const points=new Map();
  for(const face of mesh.faces.values())for(const c of face)points.set(c.id,c);
  const added=faces.map(ids=>ids.map(id=>({...points.get(id),n:null})));
  reserveAtlas(node,primitive,mesh);
  chartFaces(mesh,added,{flipV:true});
  for(const face of added){
    triangles(face);
    mesh.faces.set(mesh.nextFace++,face);
  }
  indexSelection(mesh);
  const ids=new Map();
  for(const [i,id] of mesh.renderIds.entries())if(!ids.has(id))ids.set(id,i);
  const entry=type==='fillVertices'?{vertices:rings[0].map(id=>ids.get(id))}:
    {edges:rings.flatMap(r=>r.flatMap((id,j)=>[ids.get(id),ids.get(r[(j+1)%r.length])]))};
  return {selection:{node,primitive,...entry},facesAdded:faces.length};
}

export function editSurface(op,context){
  const {indexSelection,part}=context;
  const {node,type}=op,parts=[];
  if(['fillEdges','fillVertices','bridgeEdges'].includes(type))return closeOpening(op,context);
  let count=0;
  for(const {primitive,selected} of op.parts){
    const mesh=part(node,primitive);
    if(seamTypes.has(type)){
      const picked=mark(mesh,selected,type==='markSeam');
      indexSelection(mesh);
      const first=new Map(),edges=[];
      for(const [i,id] of mesh.renderIds.entries())if(!first.has(id))first.set(id,i);
      for(const [a,b] of picked)edges.push(first.get(a),first.get(b));
      parts.push({primitive,edges});
      continue;
    }
    const ids=chosen(mesh,selected);
    if(type==='triangulateFaces')count+=triangulate(mesh,ids);
    else if(type==='joinTriangles')count+=quads(mesh,ids);
    else normals(type,mesh,ids);
    indexSelection(mesh);
    parts.push({primitive,triangles:mesh.triFaces.flatMap((id,row)=>ids.has(id)?[row]:[])});
  }
  if(type==='joinTriangles'&&!count)throw Error('未找到能合并的相邻三角面，请检查接缝、夹角和 UV');
  if(type==='triangulateFaces'&&!count)throw Error('所选面已经是三角面');
  return {selection:{node,parts,...parts[0]}};
}
