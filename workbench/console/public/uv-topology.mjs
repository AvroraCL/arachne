import {insideTile} from './uv-tile-paint.mjs';
import {validUVVertex} from './texture-layout.mjs';
import {transformUVPairs,uvSelectionLink} from './uv-selection-geometry.mjs';

export function uvTopology(layout){return topology(layout,false);}

// Read-only overlays use the same edge order and island IDs but never edit
// vertices, resolve 3D aliases or select individual faces and triangles.
export function uvWireTopology(layout){return topology(layout,true);}

// A chart can cross a UDIM boundary while a particular edge lies exactly
// on it. Retain which side the incident triangles occupy (1 below the
// coordinate, 2 above it), including in the lighter wire-only topology.
export function uvBorderSide(a,b,other){
  let axis;
  if(a[0]===b[0]&&a[0]>0&&Number.isInteger(a[0]))axis=0;
  else if(a[1]===b[1]&&a[1]<=0&&Number.isInteger(a[1]))axis=1;
  else return 0;
  return other[axis]<a[axis]?1:other[axis]>a[axis]?2:0;
}

function topology(layout,wireOnly){
  const points=[],edges=[],faces=[],islands=[],triangles=[],nodes=[],links=new Map();
  for(const part of layout){
    const base=points.length,edgeBase=edges.length,faceIds=[],byEdge=new Map(),byFace=new Map(),byIsland=new Map();
    for(const pair of part.vertices){points.push(pair);nodes.push(part.node);}
    function group(map,items,id){
      if(!map.has(id)){map.set(id,items.length);items.push(new Set());}
      return map.get(id);
    }
    for(let i=0;i<part.corners.length;i+=3){
      const ids=[part.corners[i]+base,part.corners[i+1]+base,part.corners[i+2]+base];
      const faceId=part.faces?.[i/3]??i/3;
      const face=wireOnly?faceId:group(byFace,faces,faceId);
      const island=group(byIsland,islands,part.islands[i/3]);
      if(!wireOnly){triangles.push({ids,face,island});faceIds.push(face);}
      for(let j=0;j<3;j++){
        const a=ids[j],b=ids[(j+1)%3];
        if(!wireOnly)faces[face].add(a);
        islands[island].add(a);
        if(a===b)continue;
        const key=Math.min(a,b)*part.vertices.length+Math.max(a,b);
        let edge=byEdge.get(key);
        if(edge){edge.boundary=false;if(edge.face===face)edge.internal=true;}
        else{edge={ids:[a,b],face,island,boundary:true};byEdge.set(key,edge);}
        const side=uvBorderSide(points[a],points[b],points[ids[(j+2)%3]]);
        if(side)edge.tileSides=(edge.tileSides??0)|side;
      }
    }
    for(const edge of byEdge.values())if(!edge.internal)edges.push(edge);
    if(!wireOnly&&part.indices&&part.aliases){
      if(!links.has(part.node))links.set(part.node,[]);
      links.get(part.node).push({primitive:part.primitive,indices:part.indices,aliases:part.aliases,corners:part.corners,
        vertexBase:base,edgeBase,edges:edges.slice(edgeBase).map(edge=>edge.ids.map(i=>i-base)),faces:faceIds});
    }
  }
  if(wireOnly)return {points,nodes,edges,groups:[[],[],[],islands]};
  const groups=[points.map((_,i)=>[i]),edges.map(e=>e.ids),faces.map(set=>[...set]),islands.map(set=>[...set])];
  return {points,nodes,edges,triangles,groups,layout,links};
}

// A UV write preserves triangle corner order. Unwrap can split one vertex,
// edge or island into several, even when a simultaneous merge hides the
// change in the total point count. Match each occurrence, never just the last.
export function restoreUVSelection(before,after,mode,ids){
  if(!ids.length||before.layout.length!==after.layout.length)return [];
  if(before.pinTopology&&before.pinTopology===after.pinTopology&&
    before.groups[mode].length===after.groups[mode].length)return ids;
  for(let i=0;i<before.layout.length;i++){
    const p=before.layout[i],q=after.layout[i];
    if(p.node!==q.node||p.primitive!==q.primitive||p.corners.length!==q.corners.length)return [];
    if(p.indices||q.indices){
      if(!p.indices||!q.indices||!p.aliases||!q.aliases)return [];
      for(let j=0;j<p.corners.length;j++)if(p.aliases[p.indices[j]]!==q.aliases[q.indices[j]])return [];
    }
  }
  // All editor picks are unique. A full selection follows every descendant
  // without building per-edge lookup tables on dense models.
  if(ids.length===before.groups[mode].length)return after.groups[mode].map((_,id)=>id);
  const edge=(a,b)=>a<b?a+','+b:b+','+a;
  const wanted=new Set();
  for(const id of ids)wanted.add(mode===1?edge(...before.groups[1][id]):id);
  const mapped=new Set();
  for(let i=0;i<before.triangles.length;i++){
    const a=before.triangles[i],b=after.triangles[i];
    if(mode===3){
      if(wanted.has(a.island))mapped.add(b.island);
    }else if(mode===2){
      if(wanted.has(a.face))mapped.add(b.face);
    }else for(let k=0;k<3;k++){
      if(mode===0){
        if(wanted.has(a.ids[k]))mapped.add(b.ids[k]);
      }else{
        const j=(k+1)%3;
        if(wanted.has(edge(a.ids[k],a.ids[j])))mapped.add(edge(b.ids[k],b.ids[j]));
      }
    }
  }
  if(mode!==1)return [...mapped];
  const edges=[];
  after.groups[1].forEach(([a,b],i)=>{if(mapped.has(edge(a,b)))edges.push(i);});
  return edges;
}

const elements=['vertex','edge','face'];
export function readLinkedUV(mesh,{node,mode,parts}){
  const kind=elements.indexOf(mode);
  if(!parts?.length||kind<0)return [];
  // Mesh-local primitive IDs and welded vertex IDs can coincide on peers.
  // Keep the native selection pass isolated to each object's topology.
  const ids=[];
  for(const [id,entries] of Map.groupBy(parts,part=>part.node??node)){
    const links=mesh.links.get(id);
    if(!links)continue;
    const rows=new Map(entries.map(({primitive,selected})=>[primitive,Array.from(selected)]));
    const linked=uvSelectionLink({mode:kind,parts:links.filter(p=>rows.has(p.primitive))
      .map(p=>({...p,selected:rows.get(p.primitive)}))});
    for(const index of linked.ids)ids.push(index);
  }
  return ids;
}
// Aliases are local to each mesh primitive. Compute links only on demand,
// keep them through display-only changes and discard them with the mesh.
const seams=new WeakMap();
export function uvSeamPartners(mesh){
  if(!seams.has(mesh)){
    const pairs=new Map();
    for(const parts of mesh.links.values()){
      for(const [a,b] of uvSelectionLink({mode:1,seams:true,parts}).pairs){
        pairs.set(a,b);pairs.set(b,a);
      }
    }
    seams.set(mesh,pairs);
  }
  return seams.get(mesh);
}

export function pairedUVSelection(mesh,selected,action){
  const links=uvSeamPartners(mesh);
  if(action==='all')return [...links.keys()];
  if(action==='unpaired'){
    const ids=[];
    mesh.edges.forEach(({boundary},id)=>{if(boundary&&!links.has(id))ids.push(id);});
    return ids;
  }
  const peers=[];
  for(const id of selected)if(links.has(id))peers.push(links.get(id));
  if(!peers.length)return [];
  if(action==='extend')return [...new Set([...selected,...peers])];
  // Repeating the command returns to the original side. Unpaired members
  // of a mixed selection remain selected throughout the round trip.
  return [...selected].map(id=>links.get(id)??id);
}

export function modelSelectionFromUV(mesh,mode,selected,active){
  // An island selects complete faces. Split them by owner before resolving
  // aliases so same-numbered primitives never borrow another object's rows.
  const kind=Math.min(mode,2);
  const ids=mode===3?new Set(mesh.triangles.filter(t=>selected.has(t.island)).map(t=>t.face)):selected;
  const owners=Map.groupBy(ids,id=>mesh.nodes[mesh.groups[kind][id][0]]);
  const node=owners.has(active)?active:[...owners.keys()].at(-1)??active;
  const multiple=owners.size>1,parts=[];
  for(const [owner,uv] of owners){
    const linked=uvSelectionLink({mode:kind,parts:mesh.links.get(owner)??[],uv});
    for(const part of linked.parts)parts.push(multiple?{...part,node:owner}:part);
  }
  return {node,mode:elements[kind],multiple,parts};
}

function side(p,q,x,y){return (q[0]-p[0])*(y-p[1])-(q[1]-p[1])*(x-p[0]);}

// In paint order, last drawn wins. A stack deduplicates triangles on the
// diagonal of a polygon, and several overlapping faces of the same island.
function* surfacesAt({points,triangles},x,y){
  for(let i=triangles.length-1;i>=0;i--){
    const {ids}=triangles[i];
    const a=points[ids[0]],b=points[ids[1]],c=points[ids[2]];
    if(x<Math.min(a[0],b[0],c[0])||x>Math.max(a[0],b[0],c[0])||
       y<Math.min(a[1],b[1],c[1])||y>Math.max(a[1],b[1],c[1]))continue;
    const d=side(a,b,x,y),e=side(b,c,x,y),f=side(c,a,x,y);
    if(Math.abs(d+e+f)>1e-15&&(Math.min(d,e,f)>=0||Math.max(d,e,f)<=0)){
      yield triangles[i];
    }
  }
}

export function pickUVStack(mesh,mode,[x,y]){
  const hits=new Set();
  if(mode>=2)for(const t of surfacesAt(mesh,x,y))hits.add(mode===2?t.face:t.island);
  return [...hits];
}

// L expands the picked face to its own island, including a face underneath
// a mirrored stack. Test the hit triangle itself, since a face can span seams.
export function pickUVIsland(mesh,mode,selected,[x,y]){
  let first=-1;
  const edgeIslands=mode===1&&new Set(Array.from(selected,i=>mesh.edges[i].island));
  for(const t of surfacesAt(mesh,x,y)){
    if(!selected.size)return t.island;
    const hit=mode===0?mesh.groups[3][t.island].some(i=>selected.has(i)):
      mode===1?edgeIslands.has(t.island):selected.has(mode===2?t.face:t.island);
    if(hit)return t.island;
    if(first<0)first=t.island;
  }
  return first;
}

export function pickUV(mesh,mode,[x,y],radius,aspect=1){
  if(mode>=2){
    for(const t of surfacesAt(mesh,x,y))return mode===2?t.face:t.island;
    return -1;
  }
  const {points,groups}=mesh;
  let best=-1,dist=radius*radius;
  y*=aspect;
  groups[mode].forEach(([i,j],index)=>{
    let [u,v]=points[i];
    v*=aspect;
    if(j!==undefined){
      const dx=points[j][0]-u,dy=points[j][1]*aspect-v;
      const t=Math.max(0,Math.min(1,((x-u)*dx+(y-v)*dy)/(dx*dx+dy*dy||1)));
      u+=dx*t;v+=dy*t;
    }
    const d=(u-x)**2+(v-y)**2;
    if(d<=dist){best=index;dist=d;}
  });
  return best;
}

export function uvBounds(points,ids){
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for(const id of ids){
    const [x,y]=points[id];
    left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x);bottom=Math.max(bottom,y);
  }
  return {center:[(left+right)/2,(top+bottom)/2],width:right-left,height:bottom-top};
}

// A contact at one point does not join two islands. For a whole-island
// transform keep a stationary copy of each shared point in the preview.
function islandContacts(mesh,vertices,selected){
  if(!selected?.size||selected.size===mesh.groups[3].length)return;
  const copies=new Map(),first=mesh.points.length;
  for(const [i,group] of mesh.groups[3].entries()){
    if(selected.has(i))continue;
    for(const id of group)if(vertices.has(id)&&!copies.has(id))copies.set(id,first+copies.size);
  }
  if(!copies.size)return;
  const {edges,triangles}=mesh;
  const detach=t=>selected.has(t.island)||!t.ids.some(i=>copies.has(i))?t:
    {...t,ids:t.ids.map(i=>copies.get(i)??i)};
  const fixedEdges=edges.map(detach),fixedTriangles=triangles.map(detach);
  const scopes=new Map();
  let offset=0;
  for(const part of mesh.layout){
    const ids=new Set();
    for(const island of part.islands)if(selected.has(triangles[offset++].island))ids.add(island);
    if(ids.size)scopes.set(part,[...ids]);
  }
  return {scopes,prepare(){
    if(mesh.edges===fixedEdges)return;
    for(const id of copies.keys())mesh.points.push(mesh.points[id]);
    mesh.edges=fixedEdges;mesh.triangles=fixedTriangles;
  },restore(){
    mesh.edges=edges;mesh.triangles=triangles;mesh.points.length=first;
  }};
}

export function uvTransform(mesh,selection,udim=false,aspect=1,islands,tile){
  const ids=[...selection],pairs=new Float64Array(ids.length*2);
  const contacts=islands&&islandContacts(mesh,selection instanceof Set?selection:new Set(ids),islands);
  const prepare=()=>contacts?.prepare();
  ids.forEach((id,i)=>pairs.set(mesh.points[id],i*2));
  const {center}=uvBounds(mesh.points,ids);
  function preview([dx,dy],angle=0,sx=1,sy=sx,pivot=center){
    prepare();
    const [x,y]=pivot,cos=Math.cos(angle),sin=Math.sin(angle);
    // Rotate in image pixels, then return to normalized UV coordinates.
    const a=sx*cos,b=sx*sin/aspect,c=-sy*sin*aspect,d=sy*cos;
    const result=transformUVPairs(pairs,[a,b,c,d,x+dx-a*x-c*y,y+dy-b*x-d*y]);
    return write(result);
  }
  function previewPixels(axis,pixels,grid){
    prepare();
    const result=pairs.slice();
    ids.forEach((id,i)=>{result[i*2+axis]+=pixels/grid[id];});
    return write(result);
  }
  function write(result){
    let valid=true;
    ids.forEach((id,i)=>{
      const u=result[i*2],v=result[i*2+1];
      if(!validUVVertex(u,v,udim,1e-8)||tile&&!insideTile(tile,u,v,1e-8))valid=false;
      mesh.points[id]=[u,v];
    });
    mesh.positionVersion=(mesh.positionVersion??0)+1;
    return valid;
  }
  // Remove transform roundoff at tile edges without folding a whole UDIM
  // coordinate back into the base tile.
  const edge=n=>Math.abs(n-Math.round(n))<=1e-8?Math.round(n):n;
  function changes(){
    const updates=[];
    let base=0;
    for(const part of mesh.layout){
      const {node,primitive,vertices}=part,scope=contacts?.scopes.get(part);
      const points=[];
      vertices.forEach(([x,y],i)=>{
        const [u,v]=mesh.points[base+i];
        if(Math.abs(u-x)>1e-8||Math.abs(v-y)>1e-8)
          points.push([i,edge(u),edge(v)]);
      });
      if(points.length)updates.push({node,primitive,points,...scope&&{islands:scope}});
      base+=vertices.length;
    }
    return updates;
  }
  function restore(){
    contacts?.restore();
    ids.forEach((id,i)=>{mesh.points[id]=[pairs[2*i],pairs[2*i+1]];});
    mesh.positionVersion=(mesh.positionVersion??0)+1;
  }
  return {prepare,preview,previewPixels,changes,center,restore};
}
