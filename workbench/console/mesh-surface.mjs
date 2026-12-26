import {blendData,flipTangent} from './mesh-corner-data.mjs';
import {combinePrimitives} from './mesh-boolean.mjs';
import {capacity} from './public/uv-selection-geometry.mjs';
// Face loops remain the source of truth for UVs, split normals and selections.
// The Rust planner decides orientation per shell and pairs adjacent triangles.
import {Vector2,Vector3} from 'three';
import {edgeKey,polygonNormal,triangles,worldMatrix} from './mesh-glb.mjs';
import {planMeshFaces} from './public/uv-selection-geometry.mjs';
import {chartFaces,chartWalls,edgeRows} from './mesh-operators.mjs';
import {plan,quadPairs} from './mesh-quad-plan.mjs';

export const seamTypes=new Set(['markSeam','clearSeam']);
export const edgeSurfaceTypes=new Set([...seamTypes,'fillEdges','bridgeEdges','extrudeEdges']);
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
function normals({type,copyTriangles},mesh,ids){
  const rows=[...mesh.faces.keys()];
  const reverse=type==='flipNormals'?ids:new Set(plan(mesh,ids,type==='normalsInside'?'inside':'outside').reverse.map(i=>rows[i]));
  // A corner may also be used by an unselected face; never mutate it in place.
  for(const id of ids){
    const old=mesh.faces.get(id),flip=reverse.has(id);
    const face=old.map(c=>({...c}));
    if(flip)face.reverse();
    const original=old.sourceTriangles??(copyTriangles&&flip&&old.length>3?triangles(old):null);
    if(original)face.sourceTriangles=flip?original.map(t=>t.map(i=>face.length-1-i).reverse()):original;
    const direction=polygonNormal(face);
    for(const c of face){
      const missing=!c.n||c.n.lengthSq()<1e-12;
      const invert=missing?flip:c.n.dot(direction)<0;
      if(missing)c.n=direction;
      else if(invert)c.n=c.n.clone().negate();
      if(invert&&c.extra?.TANGENT)c.extra=flipTangent(c.extra);
    }
    mesh.faces.set(id,face);
  }
  return Uint8Array.from(mesh.triFaces,id=>ids.has(id)&&reverse.has(id));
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
  const pairs=quadPairs(mesh,ids);
  for(const {id,drop,quad} of pairs){
    mesh.faces.set(id,quad);mesh.faces.delete(drop);ids.delete(drop);
  }
  return pairs.length;
}

function closeOpening({type,node,parts,segments,twist,ease,bridgeUV},{indexSelection,part,reserveAtlas}){
  const [{primitive}]=parts,mesh=part(node,primitive);
  // Only weld endpoint IDs for the Rust boundary planner. Existing corners,
  // materials and markings must stay in their original slots.
  const inputs=parts.map(p=>part(node,p.primitive));
  const cage=parts.length===1?mesh:combinePrimitives(inputs);
  const picked=parts.flatMap(({selected},i)=>selected.map(row=>{
    const id=inputs[i].renderIds[row];
    return cage===mesh?id:cage.bindings[i].local.get(id);
  }));
  if(picked.includes(undefined))throw stale();
  const {faces,rings,open,inserted,caps,uv}=plan(cage,new Set(),type,picked,{segments,twist,ease,bridgeUV,nextVertex:cage.nextVertex});
  const points=new Map(),local=new Map();
  for(const face of cage.faces.values())for(const c of face)if(!points.has(c.id))points.set(c.id,c);
  const schema=c=>JSON.stringify(Object.entries(c.extra??{}).map(([k,v])=>[k,v.length]).sort());
  for(const [id,a,b,t] of inserted){
    const u=points.get(a),v=points.get(b);
    if(schema(u)!==schema(v))throw Error('边界顶点属性不同，请统一 UV 和颜色通道后重试');
    points.set(id,{id,p:u.p.clone().lerp(v.p,t),uv:u.uv.clone().lerp(v.uv,t),extra:blendData([u.extra,v.extra],[1-t,t])});
  }
  if(cage===mesh)mesh.nextVertex+=inserted.length;
  if(cage!==mesh)for(const [from,to] of cage.bindings[0].local)local.set(to,from);
  const rowId=id=>{
    if(cage===mesh)return id;
    if(!local.has(id))local.set(id,mesh.nextVertex++);
    return local.get(id);
  };
  const added=faces.map(ids=>ids.map(id=>({...points.get(id),id:rowId(id),n:null})));
  caps.forEach((tris,i)=>{if(tris.length)added[i].sourceTriangles=tris;});
  if(mesh.faces.size+added.length>capacity.faces)throw Error('补面超过当前面数预算');
  if(cage!==mesh){
    const expected=schema(mesh.faces.values().next().value[0]);
    if(added.some(f=>f.some(c=>schema(c)!==expected)))throw Error('边界顶点属性不同，请统一 UV 和颜色通道后重试');
  }
  reserveAtlas(node,primitive,mesh);
  if(bridgeUV){
    const points=new Map(uv);
    const charts=new Map(added.map((face,i)=>[face,{slot:0,
      coords:faces[i].map(id=>new Vector2(...points.get(id)))}]));
    chartFaces(mesh,added,{layout:{count:1,faces:charts}});
  }else chartFaces(mesh,added,{flipV:true});
  for(const face of added){
    triangles(face);
    mesh.faces.set(mesh.nextFace++,face);
  }
  indexSelection(mesh);
  const ids=new Map();
  for(const [i,id] of mesh.renderIds.entries())if(!ids.has(id))ids.set(id,i);
  for(const ring of rings)for(let j=0;j<ring.length;j++)ring[j]=rowId(ring[j]);
  const entry=type==='fillVertices'?{vertices:rings.flatMap(r=>r.map(id=>ids.get(id)))}:
    {edges:rings.flatMap(r=>(open?r.slice(0,-1):r).flatMap((id,j)=>[ids.get(id),ids.get(r[(j+1)%r.length])]))};
  entry.triangles=mesh.triFaces.flatMap((id,i)=>id>=mesh.nextFace-added.length?[i]:[]);
  return {selection:{node,primitive,...entry},facesAdded:faces.length};
}

function extrudeEdges({node,parts,wallUV,offset:[x,y,z]},{doc,indexSelection,part,reserveAtlas}){
  // The transform gesture supplies a world-space translation in Z-up metres.
  const delta=new Vector3(x,z,-y).applyMatrix4(worldMatrix(doc,node).setPosition(0,0,0).invert());
  const output=[];
  for(const {primitive,selected} of parts){
    const mesh=part(node,primitive),rows=[...mesh.faces.values()];
    const picked=selected.map(i=>mesh.renderIds[i]);
    if(picked.includes(undefined))throw stale();
    const {walls,nextVertex}=planMeshFaces({mode:'extrudeEdges',selected:[],picked,delta:delta.toArray(),
      nextVertex:mesh.nextVertex,faces:rows.map(f=>f.map(c=>[c.id,c.p.toArray(),c.uv.toArray()]))});
    const moved=(c,id)=>({...c,id,p:c.p.clone().add(delta),n:null});
    const added=walls.map(([row,i,na,nb])=>{
      const f=rows[row],a=f[i],b=f[(i+1)%f.length];
      return [{...b,n:null},{...a,n:null},moved(a,na),moved(b,nb)];
    });
    reserveAtlas(node,primitive,mesh);
    chartWalls(mesh,added,wallUV,[],true);
    for(const face of added)mesh.faces.set(mesh.nextFace++,face);
    mesh.nextVertex=nextVertex;
    indexSelection(mesh);
    output.push({primitive,edges:edgeRows(mesh,walls.map(([, ,a,b])=>[a,b]))});
  }
  return {selection:{node,parts:output,...output[0]}};
}

export function editSurface(op,context){
  if(op.type==='extrudeEdges')return extrudeEdges(op,context);
  const {indexSelection,part}=context;
  const {node,type}=op,parts=[],reversed=new Map();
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
    else reversed.set(primitive,normals(op,mesh,ids));
    indexSelection(mesh);
    parts.push({primitive,triangles:mesh.triFaces.flatMap((id,row)=>ids.has(id)?[row]:[])});
  }
  if(type==='joinTriangles'&&!count)throw Error('未找到能合并的相邻三角面，请检查接缝、夹角和 UV');
  if(type==='triangulateFaces'&&!count)throw Error('所选面已经是三角面');
  return {selection:{node,parts,...parts[0]},bindingFrames:reversed.size?{reversed}:undefined};
}
