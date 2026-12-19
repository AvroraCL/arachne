import {Vector3} from 'three';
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

export function vertexBevel(mesh,op,chart){
  const ids=new Set(op.vertices?.map(i=>mesh.renderIds[i]));
  if(!ids.size||ids.has(undefined)||!Number.isFinite(op.mm)||op.mm<=0)throw Error('请选择顶点并输入正宽度');
  const cuts=new Map(),ends=new Map(),created=[],picked=[];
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
      result.push(a,b);
      ends.set(a.id,a);ends.set(b.id,b);
      picked.push(c.id,b.id,a.id);
    }
    triangles(result);mesh.faces.set(id,result);
  }
  const {caps}=planMeshFaces({mode:'vertexCaps',faces:[],selected:[],picked});
  if(mesh.faces.size+caps.length>capacity.faces)throw Error('顶点倒角超过当前面数预算');
  const merged=new Map(),outgoing=new Set();
  for(let i=1;i<picked.length;i+=3)outgoing.add(picked[i]);
  for(const ring of caps){
    // The two sides of a nearly coincident slit can end at the same
    // Float32 position after trimming. Join only new tips of this fan,
    // without merging the original vertices or their UV corners.
    const first=ends.get(ring[0]),last=ends.get(ring.at(-1));
    if(ring.length>3&&!outgoing.has(last.id)&&first.p.distanceTo(last.p)<1e-5*Math.min(op.mm/1000,
        first.p.distanceTo(ends.get(ring[1]).p)*4,last.p.distanceTo(ends.get(ring.at(-2)).p)*4)){
      merged.set(ring.pop(),first);
    }
    const cap=ring.map(id=>({...ends.get(id)}));
    triangles(cap);created.push(cap);mesh.faces.set(mesh.nextFace++,cap);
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
  return new Set(cuts.values());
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
  const w=op.count||Math.floor(n/4),h=n/2-w,shift=op.shift??0;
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
  chart(mesh,created);
}
