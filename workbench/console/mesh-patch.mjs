import {Vector2,Vector3} from 'three';
import {blendData} from './mesh-corner-data.mjs';
import {boundary,edgeKey,triangles,polygonNormal} from './mesh-glb.mjs';
import {modelTools,capacity,planMeshFaces} from './public/uv-selection-geometry.mjs';

export function normalOffsets(faces,amount){
  const ids=new Map(),points=[],rows=[];
  for(const face of faces){
    const local=face.map(c=>{
      if(!ids.has(c.id))ids.set(c.id,points.push(c.p.toArray())-1);
      return ids.get(c.id);
    });
    for(const tri of triangles(face))rows.push(tri.map(i=>local[i]));
  }
  const normals=modelTools({mode:'normals',points,triangles:rows});
  return new Map(Array.from(ids,([id,i])=>[id,new Vector3(...normals[i]).multiplyScalar(amount)]));
}

function cycle(sides){
  const next=new Map(sides.map(([a,b])=>[a.id,b]));
  if(!next.size||next.size!==sides.length)throw Error('边界存在分叉');
  const first=sides[0][0],row=[first];
  let v=first;
  while(next.has(v.id)){
    const w=next.get(v.id);next.delete(v.id);
    if(w.id===first.id&&!next.size)return row;
    row.push(w);v=w;
  }
  throw Error('需要单个封闭边环');
}

// A round cap shares its boundary samples with the adjacent faces. Interior
// rings taper towards the pole. Keep the original side UVs on the outside.
function roundCap(mesh,ring,arcs,ends,segments,create){
  const border=[];
  for(const id of ring){
    border.push(ends.get(id));
    const arc=arcs.get(id);
    if(arc)border.push(...arc.points);
  }
  const tip=arcs.get(ring[0]).tip;
  const average=border.reduce((sum,c)=>sum.add(c.p),new Vector3()).divideScalar(border.length);
  const pole={...tip,id:mesh.nextVertex++,n:null,p:average.clone().lerp(tip.p,.35)};
  // Narrow wedges in triangulated imports leave less room at the pole.
  // Reduce interior rings only, retaining every requested perimeter sample.
  let layers=Math.ceil(Math.sqrt(segments));
  for(const [i,a] of border.entries()){
    const b=border[(i+1)%border.length];
    const area=b.p.clone().sub(a.p).cross(pole.p.clone().sub(a.p)).length();
    layers=Math.min(layers,Math.max(1,Math.floor(Math.sqrt(area/5e-13))));
  }
  if(mesh.faces.size+layers*border.length>capacity.faces)throw Error('顶点倒角超过当前面数预算');
  let outer=border;
  for(let k=1;k<layers;k++){
    const t=k/layers;
    const inner=border.map(c=>({...c,id:mesh.nextVertex++,
      p:c.p.clone().lerp(pole.p,t).addScaledVector(tip.p.clone().sub(average),.35*t*(1-t)),
      extra:blendData([c.extra,tip.extra],[1-t,t])}));
    for(const [i,a] of outer.entries()){
      const j=(i+1)%outer.length;
      create([a,outer[j],inner[j],inner[i]]);
    }
    outer=inner;
  }
  for(const [i,a] of outer.entries())create([a,outer[(i+1)%outer.length],pole]);
}

// Ear clipping along a tightly sampled arc can produce microscopic slivers.
// Split the triangle backing each chord from its opposite vertex instead.
function roundFace(row,inserts){
  const result=[],offsets=[];
  for(const c of row){
    offsets.push(result.length);result.push(c);
    if(inserts.has(c))result.push(...inserts.get(c));
  }
  const tris=triangles(row).map(tri=>tri.map(i=>offsets[i]));
  for(const [i,c] of row.entries()){
    if(!inserts.has(c))continue;
    const a=offsets[i],b=offsets[(i+1)%row.length];
    const index=tris.findIndex(tri=>tri.includes(a)&&tri.includes(b));
    if(index<0)return result;
    const pivot=tris[index].find(k=>k!==a&&k!==b);
    const fan=inserts.get(c).map((_,j)=>[pivot,a+j,a+j+1]);
    fan.push([pivot,a+fan.length,b]);
    tris.splice(index,1,...fan);
  }
  const n=polygonNormal(row);
  if(tris.every(([a,b,c])=>result[b].p.clone().sub(result[a].p)
    .cross(result[c].p.clone().sub(result[a].p)).dot(n)>1e-13))result.sourceTriangles=tris;
  return result;
}

export function vertexBevel(mesh,op,chart){
  const ids=new Set(op.vertices?.map(i=>mesh.renderIds[i]));
  if(!ids.size||ids.has(undefined)||!Number.isFinite(op.mm)||op.mm<=0)throw Error('请选择顶点并输入正宽度');
  const cuts=new Map(),ends=new Map(),created=[],picked=[];
  const segments=op.roundCorners?op.segments??1:1;
  const curves=[],arcs=new Map(),changed=new Map(),start=mesh.nextVertex;
  function trim(a,b){
    const key=a.id+':'+b.id;
    if(!cuts.has(key))cuts.set(key,mesh.nextVertex++);
    const t=Math.min(ids.has(b.id)?.49:.99,op.mm/1000/a.p.distanceTo(b.p));
    return {id:cuts.get(key),n:null,p:a.p.clone().lerp(b.p,t),uv:a.uv.clone().lerp(b.uv,t),
      extra:a.extra&&blendData([a.extra,b.extra],[1-t,t])};
  }
  for(const [id,f] of mesh.faces){
    if(!f.some(c=>ids.has(c.id)))continue;
    const result=[];
    for(const [j,c] of f.entries()){
      if(!ids.has(c.id)){result.push(c);continue;}
      const a=trim(c,f[(j+f.length-1)%f.length]),b=trim(c,f[(j+1)%f.length]);
      if(segments>1)curves.push([a,c,b]);
      result.push(a,b);
      ends.set(a.id,a);ends.set(b.id,b);
      picked.push(c.id,b.id,a.id);
    }
    changed.set(id,result);
  }
  const {caps,profiles}=planMeshFaces({mode:'vertexCaps',segments,selected:[],picked,
    faces:curves.map(f=>f.map(c=>[c.id,c.p.toArray(),c.uv.toArray()]))});
  const inserts=new Map();
  for(const [i,row] of curves.entries()){
    const [a,tip,b]=row;
    const points=profiles[i].map(weights=>{
      const avg=field=>row.reduce((sum,c,j)=>sum.addScaledVector(c[field],weights[j]),a[field].clone().setScalar(0));
      return {id:mesh.nextVertex++,n:null,p:avg('p'),uv:avg('uv'),extra:blendData(row.map(c=>c.extra),weights)};
    });
    inserts.set(a,points);
    arcs.set(b.id,{tip,points:points.slice().reverse()});
  }
  for(const [id,row] of changed){
    const result=segments===1?row:roundFace(row,inserts);
    triangles(result);mesh.faces.set(id,result);
  }
  if(mesh.faces.size+caps.length>capacity.faces)throw Error('顶点倒角超过当前面数预算');
  const merged=new Map(),outgoing=new Set();
  for(let i=1;i<picked.length;i+=3)outgoing.add(picked[i]);
  const create=row=>{
    const cap=row.map(c=>({...c}));
    triangles(cap);created.push(cap);mesh.faces.set(mesh.nextFace++,cap);
  };
  for(const ring of caps){
    // The two sides of a nearly coincident slit can end at the same
    // Float32 position after trimming. Join only new tips of this fan,
    // without merging the original vertices or their UV corners.
    const first=ends.get(ring[0]),last=ends.get(ring.at(-1));
    if(ring.length>3&&!outgoing.has(last.id)&&first.p.distanceTo(last.p)<1e-5*Math.min(op.mm/1000,
        first.p.distanceTo(ends.get(ring[1]).p)*4,last.p.distanceTo(ends.get(ring.at(-2)).p)*4)){
      merged.set(ring.pop(),first);
    }
    if(segments===1)create(ring.map(id=>ends.get(id)));
    else roundCap(mesh,ring,arcs,ends,segments,create);
  }
  if(merged.size){
    for(const face of mesh.faces.values())for(const c of face){
      const tip=merged.get(c.id);
      if(tip){c.id=tip.id;c.p=tip.p;}
    }
    for(const [key,id] of cuts)if(merged.has(id))cuts.set(key,merged.get(id).id);
  }
  chart(mesh,created);
  for(const field of ['seams','sharpEdges'])if(mesh[field])
    mesh[field]=mesh[field].map(([a,b])=>[cuts.get(a+':'+b)??a,cuts.get(b+':'+a)??b]);
  const selection=new Set();
  for(let i=start;i<mesh.nextVertex;i++)if(!merged.has(i))selection.add(i);
  return selection;
}

// Coons patch with an exact boundary and adjustable starting corner.
export function gridFill(mesh,op,chart){
  if(!op.edge?.length||op.edge.length%2)throw Error('请选择一圈开放边');
  const open=new Map(boundary([...mesh.faces.values()]).map(([a,b])=>[edgeKey(a.id,b.id),[b,a]]));
  const sides=[];
  for(let i=0;i<op.edge.length;i+=2){
    const pair=open.get(edgeKey(mesh.renderIds[op.edge[i]],mesh.renderIds[op.edge[i+1]]));
    if(!pair)throw Error('栅格填充仅用于开放边');
    sides.push(pair);
  }
  // GLB imports may split a corner into several rows at a UV seam. Join
  // only exact endpoint matches on the selected border, retaining each
  // corner's original attributes. Never weld unrelated parts of the cage.
  const byPosition=new Map(),aliases=new Map();
  for(const pair of sides)for(const c of pair){
    const key=c.p.toArray().join(',');
    if(!byPosition.has(key))byPosition.set(key,c.id);
    if(c.id!==byPosition.get(key))aliases.set(c.id,byPosition.get(key));
  }
  const join=c=>aliases.has(c.id)?{...c,id:aliases.get(c.id)}:c;
  const loop=cycle(sides.map(pair=>pair.map(join))),n=loop.length;
  if(aliases.size){
    for(const [id,face] of mesh.faces)if(face.some(c=>aliases.has(c.id))){
      const next=face.map(join);
      if(new Set(next.map(c=>c.id)).size!==next.length)throw Error('合并边界会造成退化面');
      if(face.sourceTriangles)next.sourceTriangles=face.sourceTriangles;
      mesh.faces.set(id,next);
    }
    for(const key of ['seams','sharpEdges'])if(mesh[key])mesh[key]=mesh[key].map(pair=>pair.map(i=>aliases.get(i)??i));
  }
  // Stored recipes retain their original indexing and atlas placement.
  const layout=op.fitGrid&&!op.count?planMeshFaces({mode:'gridLayout',selected:[],
    faces:[loop.map(c=>[c.id,c.p.toArray(),c.uv.toArray()])]}):null;
  const w=op.count||layout?.width||Math.floor(n/4),h=n/2-w,shift=(op.shift??0)+(layout?.shift??0);
  if(n%2||!Number.isInteger(w)||w<1||h<1||!Number.isSafeInteger(shift))throw Error('需要偶数条边，跨度小于边数的一半');
  if(w*h+mesh.faces.size>capacity.faces)throw Error('填充超过当前面数预算');
  const at=i=>loop[((i+shift)%n+n)%n],grid=[],created=[];
  for(let y=0;y<=h;y++){
    const row=[];grid.push(row);
    for(let x=0;x<=w;x++){
      if(!y||!x||y===h||x===w){
        row.push(at(!y?x:x===w?w+y:y===h?2*w+h-x:n-y));continue;
      }
      const u=x/w,v=y/h;
      const edges=[at(x),at(2*w+h-x),at(n-y),at(w+y)],weights=[1-v,v,1-u,u];
      const corners=[at(0),at(w),at(w+h),at(2*w+h)];
      const bilinear=[(1-u)*(1-v),u*(1-v),u*v,(1-u)*v];
      const p=new Vector3();
      edges.forEach((c,i)=>p.addScaledVector(c.p,weights[i]).addScaledVector(corners[i].p,-bilinear[i]));
      row.push({...edges[0],id:mesh.nextVertex++,p,extra:edges[0].extra&&blendData(edges.map(c=>c.extra),weights.map(k=>k/2))});
    }
  }
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const f=[grid[y][x],grid[y][x+1],grid[y+1][x+1],grid[y+1][x]].map(c=>({...c,n:null}));
    polygonNormal(f);triangles(f);mesh.faces.set(mesh.nextFace++,f);created.push(f);
  }
  boundary([...mesh.faces.values()]);
  if(!op.fitGrid)return chart(mesh,created);
  // Give the whole patch one atlas slot, shared across UV channels.
  const faces=new Map(),size=Math.max(w,h);
  const uv=(x,y)=>new Vector2(x/size,y/size);
  for(const [i,f] of created.entries()){
    const x=i%w,y=Math.floor(i/w);
    faces.set(f,{slot:0,coords:[uv(x,y),uv(x+1,y),uv(x+1,y+1),uv(x,y+1)]});
  }
  chart(mesh,created,{layout:{faces,count:1}});
}
