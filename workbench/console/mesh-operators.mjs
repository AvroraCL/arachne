import {splitMarkers} from './mesh-topology-edit.mjs';
import {normalOffsets,vertexBevel,gridFill} from './mesh-patch.mjs';
import {quadPairs} from './mesh-quad-plan.mjs';
import {blendData,tangentTransform,reversedShellFaces,copiedRigRow} from './mesh-corner-data.mjs';
import {capacity,planMeshFaces,reserveEditUV,allocateEditUV,projectEditFaces} from './public/uv-selection-geometry.mjs';
import {Matrix4,Vector2,Vector3} from 'three';
import {bevelEdges} from './mesh-bevel.mjs';
import {boundary,edgeKey,survivingMarks,polygonNormal,triangles} from './mesh-glb.mjs';

function distance(value){
  if(!Number.isFinite(value)||Math.abs(value)<0.000001||Math.abs(value)>1e7)throw Error('请输入有效的非零距离（毫米）');
  return value/1000;
}
const flat=c=>({...c,n:null});
const addFace=(mesh,face)=>mesh.faces.set(mesh.nextFace++,face.map(flat));
const offset=(c,delta,id)=>({...c,id,p:c.p.clone().add(delta),n:null});
const lerp=(a,b,t,id)=>({id,extra:a.extra&&blendData([a.extra,b.extra],[1-t,t]),p:a.p.clone().lerp(b.p,t),uv:a.uv.clone().lerp(b.uv,t),n:null});

// Reserve empty atlas cells conservatively. Existing UV islands, including their interiors, stay intact.
export function chartFaces(mesh,faces,{flipV=false,layout=null}={}){
  if(!faces.length)return;
  chartChannel(mesh,faces,flipV,layout);
  for(const name of Object.keys(mesh.extraCharts??{}))chartChannel(mesh,faces,flipV,layout,name);
}
function chartChannel(mesh,faces,flipV,layout,name,retry){
  const {cells,footprints}=retry??(name?mesh.extraCharts[name]:{cells:mesh.reservedCells,footprints:mesh.reservedUv});
  const point=c=>name?new Vector2(...c.extra[name]):c.uv;
  const size=retry?512:128,used=cells?.slice()??new Uint8Array(size*size),fresh=new Set(faces);
  // Batch the editable cage as well as the other material users. Older
  // recipes reserved entire bounding boxes and must keep that convention.
  if(!mesh.legacyAtlas){
    const buf=new Float64Array(6*2048);
    let usedValues=0;
    const flush=()=>{if(usedValues)reserveEditUV(used,buf.subarray(0,usedValues));usedValues=0;};
    function write(a,b,c){
      if(usedValues===buf.length)flush();
      buf[usedValues++]=a.x;buf[usedValues++]=a.y;
      buf[usedValues++]=b.x;buf[usedValues++]=b.y;
      buf[usedValues++]=c.x;buf[usedValues++]=c.y;
    }
    for(const tri of footprints??[])write(...tri);
    for(const f of mesh.faces.values()){
      if(fresh.has(f)||name&&!f[0].extra?.[name])continue;
      if(f.length===3)write(point(f[0]),point(f[1]),point(f[2]));
      else for(const [a,b,c] of triangles(f))write(point(f[a]),point(f[b]),point(f[c]));
    }
    flush();
  }else{
    const cell=x=>Math.max(0,Math.min(size-1,Math.floor(x*size)));
    function reserve(points){
      const ys=points.map(p=>cell(p.y)),xs=points.map(p=>cell(p.x));
      const min=Math.min(...xs),max=Math.max(...xs),last=Math.max(...ys);
      for(let y=Math.min(...ys);y<=last;y++)used.fill(1,y*size+min,y*size+max+1);
    }
    for(const f of footprints??[])reserve(f);
    for(const f of mesh.faces.values())if(!fresh.has(f)&&(!name||f[0].extra?.[name]))reserve(f.map(point));
  }
  const {tiles,temporary}=allocateEditUV(used,layout?.count??faces.length);
  if(temporary&&mesh.atlasPlan&&!retry)
    return chartChannel(mesh,faces,flipV,layout,name,mesh.atlasPlan.fine(name));
  if(temporary&&!mesh.atlasPlan)mesh.temporaryUV=true;
  function assign(face,j,uv){
    const c=face[j];
    if(temporary&&mesh.atlasPlan)mesh.atlasPlan.isolate.add(name?c.uv:uv);
    face[j]=name?{...c,extra:{...c.extra,[name]:uv.toArray()}}:{...c,uv};
  }
  projectEditFaces(faces,tiles,layout,size,flipV,(face,i,projected,atUV)=>{
    if(projected){
      for(let j=0;j<face.length;j++,atUV+=2)assign(face,j,new Vector2(projected[atUV],projected[atUV+1]));
      return;
    }
    const mapped=layout?.faces.get(face);
    let coords,min,max;
    if(mapped?.coords){
      coords=mapped.coords;
      min=new Vector2(0,0);max=new Vector2(1,1);
    }else{
      const n=polygonNormal(face),u=face[1].p.clone().sub(face[0].p).normalize(),v=n.clone().cross(u);
      if(flipV)v.negate();
      coords=face.map(({p})=>new Vector2(p.dot(u),p.dot(v)));
      min=coords[0].clone();max=min.clone();for(const q of coords){min.min(q);max.max(q);}
    }
    const at=3*(mapped?.slot??i),x=tiles[at],y=tiles[at+1],w=tiles[at+2],gap=Math.min(.125,w*.25),scale=(w-2*gap)/size/Math.max(max.x-min.x,max.y-min.y,1e-15);
    face.forEach((c,j)=>{
      const uv=coords[j].clone().sub(min).multiplyScalar(scale).add(new Vector2((x+gap)/size,(y+gap)/size));
      assign(face,j,uv);
    });
  });
}

// Keep the selected cap in place and borrow width from its neighbours.
// Moving the cap outwards instead would leave overlapping coplanar faces.
function outsetBoundary(mesh,selected,faces,rim,amount){
  const ids=new Set(rim.flatMap(([a,b])=>[a.id,b.id])),patch=[];
  for(const [id,f] of mesh.faces)if(!selected.has(id)&&f.some(c=>ids.has(c.id)))patch.push([id,f]);
  const isolated=!patch.length;
  const {offsets}=planMeshFaces({mode:'inset',selected:[],
    picked:isolated?[]:rim.flatMap(([a,b])=>[a.id,b.id]),
    faces:(isolated?faces:patch.map(([,f])=>f)).map(f=>f.map(c=>[c.id,c.p.toArray(),c.uv.toArray()]))});
  const shift=new Map(offsets.map(([id,v])=>[id,new Vector3(...v).multiplyScalar(isolated?-amount:amount)]));
  const outer=c=>shift.has(c.id)?offset(c,shift.get(c.id),c.id):c;
  for(const [id,f] of patch){
    const moved=f.map(outer),normal=polygonNormal(f);
    for(const [i,j,k] of triangles(f)){
      const a=moved[i].p,b=moved[j].p,c=moved[k].p;
      if(b.clone().sub(a).cross(c.clone().sub(a)).dot(normal)<=1e-15)
        throw Error('向外内插超过相邻面尺寸，请减小宽度');
    }
    mesh.faces.set(id,moved);
  }
  return outer;
}

// Atlas allocation stays in one place. Rust groups only the new side
// faces, so authored UVs, isolated caps and unrelated islands stay separate.
export function chartWalls(mesh,walls,continuous,caps=[],flipV=false){
  const all=caps.length?[...walls,...caps]:walls;
  if(!continuous||!walls.length)return chartFaces(mesh,all,{flipV});
  const charts=planMeshFaces({mode:'wallLayout',selected:[],
    faces:walls.map(f=>f.map(c=>[c.id,c.p.toArray(),[0,0]]))});
  const faces=new Map();
  for(const [slot,[path,quads]] of charts.entries()){
    path.forEach((i,j)=>faces.set(walls[i],{slot,
      coords:quads[j].map(([u,v])=>new Vector2(u,flipV?1-v:v))}));
  }
  let count=charts.length;
  for(const face of caps)faces.set(face,{slot:count++});
  chartFaces(mesh,all,{layout:{count,faces}});
}

function region(mesh,op,pending,origins){
  const rows=[...new Set(op.triangles?.map(i=>mesh.triFaces[i])??[])];
  if(!rows.length||rows.includes(undefined))throw Error('请先选择有效的面');
  const faces=rows.map(i=>mesh.faces.get(i)),rim=boundary(faces),amount=distance(op.mm);
  const along=!op.axis&&op.type==='extrude'&&op.method==='normals';
  if(op.type==='extrude'&&op.method==='individual'&&faces.length>1){
    if(mesh.faces.size+faces.reduce((n,f)=>n+f.length,0)>capacity.faces)throw Error('挤出超出面数预算');
    const batch={walls:[],caps:[]},indices=new Map(mesh.triFaces.map((id,i)=>[id,i]));
    const shared=new Map();
    for(const f of mesh.faces.values())f.forEach((c,i)=>{
      const k=edgeKey(c.id,f[(i+1)%f.length].id);
      if(shared.has(k))shared.set(k,true);else shared.set(k,false);
    });
    for(const id of rows)region(mesh,{...op,method:'region',shared,triangles:[indices.get(id)]},batch,origins);
    chartWalls(mesh,batch.walls,op.wallUV,batch.caps);return;
  }
  let folded=false;
  if(op.type==='inset'&&faces.length>1){
    const first=polygonNormal(faces[0]);
    folded=faces.some(f=>polygonNormal(f).dot(first)<.99999);
    if(op.individual||folded&&!op.regionInset&&!op.outset){
      if(mesh.faces.size+faces.reduce((n,f)=>n+f.length,0)>capacity.faces)throw Error('内插结果超过 本机 '+capacity.faces+' 面预算');
      const batch={walls:[],caps:[]},indices=new Map(mesh.triFaces.map((id,i)=>[id,i]));
      for(const id of rows)region(mesh,{...op,triangles:[indices.get(id)]},batch,origins);
      chartWalls(mesh,batch.walls,op.wallUV);
      return;
    }
  }
  if(!rim.length&&!along)throw Error('选区需要开放的外轮廓');
  const n=faces.reduce((sum,f)=>sum.add(polygonNormal(f)),new Vector3()).normalize();
  if(!along&&!folded&&n.lengthSq()<.5)throw Error('选区的平均法线不唯一');
  const inset=op.type==='inset',deltas=new Map(),replacement=new Map();
  const selectedIds=new Set(rows),neighbors=new Set();
  if(!inset&&!op.shared&&rim.length)for(const [id,face] of mesh.faces)if(!selectedIds.has(id))
    face.forEach((a,i)=>neighbors.add(edgeKey(a.id,face[(i+1)%face.length].id)));
  const isolated=!inset&&rim.length&&rim.every(([a,b])=>op.shared?!op.shared.get(edgeKey(a.id,b.id)):!neighbors.has(edgeKey(a.id,b.id)));
  const lifts=along?normalOffsets(faces,amount):null;
  // A single warped quad must translate rigidly. Per-triangle normals
  // would otherwise distort the cap along its hidden diagonal.
  const depth=inset&&op.depth?op.depth/1000:0;
  const depthOffsets=depth&&faces.length>1?normalOffsets(faces,depth):null;
  let outer=flat;
  if(inset&&op.outset){
    if(amount<=0)throw Error('内插需要正宽度');
    outer=outsetBoundary(mesh,selectedIds,faces,rim,amount);
  }else if(folded){
    if(amount<=0)throw Error('内插需要正宽度');
    const {offsets}=planMeshFaces({mode:'inset',selected:[],
      faces:faces.map(f=>f.map(c=>[c.id,c.p.toArray(),c.uv.toArray()]))});
    for(const [id,v] of offsets)deltas.set(id,new Vector3(...v).multiplyScalar(amount));
  }else if(inset){
    if(amount<=0||faces.some(f=>polygonNormal(f).dot(n)<.99999))throw Error('内插需要共面选区和正宽度');
    const incoming=new Map(),outgoing=new Map();
    for(const [a,b] of rim){
      if(incoming.has(b.id)||outgoing.has(a.id))throw Error('内插边界相交');
      const side=n.clone().cross(b.p.clone().sub(a.p)).normalize();
      incoming.set(b.id,side);outgoing.set(a.id,side);
    }
    for(const [id,left] of incoming){
      const right=outgoing.get(id),den=right&&1+left.dot(right);
      if(!(den>1e-7))throw Error('内插边界夹角无效');
      deltas.set(id,left.clone().add(right).multiplyScalar(amount/den));
    }
  }
  const zero=new Vector3(),lift=(op.axis&&!inset?new Vector3(...{X:[1,0,0],Y:[0,0,-1],Z:[0,1,0]}[op.axis]):n.clone()).multiplyScalar(amount);
  if(op.axis&&!inset&&rim.some(([a,b])=>b.p.clone().sub(a.p).normalize().cross(lift).lengthSq()<amount*amount*1e-16))
    throw Error('挤出轴与边平行，会产生零面积面，请换轴或再次按轴键恢复法线');
  // Winding on a stand-alone sheet depends on the direction relative to
  // its normal, not the sign entered on the global axis.
  const reverse=isolated&&(op.axis?n.dot(lift):amount)<0;
  function top(c){
    if(!replacement.has(c.id)){
      origins?.set(mesh.nextVertex,c.id);
      replacement.set(c.id,mesh.nextVertex++);
    }
    let delta=inset?(deltas.get(c.id)??zero):(lifts?.get(c.id)??lift);
    if(depth)delta=depthOffsets?delta.clone().add(depthOffsets.get(c.id)):delta.clone().addScaledVector(n,depth);
    return offset(c,delta,replacement.get(c.id));
  }
  for(const id of rows){
    const face=mesh.faces.get(id),cap=face.map(top);
    if(inset&&face.some((a,i)=>{
      const j=(i+1)%face.length;
      return cap[j].p.clone().sub(cap[i].p).dot(face[j].p.clone().sub(a.p))<=1e-15;
    }))throw Error('内插宽度超过选区尺寸');
    if((folded||depth)&&polygonNormal(cap).dot(polygonNormal(face))<=0)throw Error('内插宽度导致面翻转');
    if(!inset&&!isolated)cap.sourceTriangles=face.sourceTriangles;
    mesh.faces.set(id,reverse?cap.reverse():cap);
    if(isolated){
      addFace(mesh,reverse?face:[...face].reverse());
      op[reversedShellFaces]?.add(cap).add(mesh.faces.get(mesh.nextFace-1));
    }
  }
  const walls=rim.map(([a,b])=>[outer(a),outer(b),top(b),top(a)]);
  if(op.outset||depth)for(const wall of walls){
    const [a,b,c,d]=wall.map(c=>c.p);
    const n=b.clone().sub(a).cross(c.clone().sub(a)),m=c.clone().sub(a).cross(d.clone().sub(a));
    if(n.dot(m)<=0)throw Error('内插侧面折叠或退化，请调整宽度或深度');
  }
  const slots=folded&&mesh.slots&&new Map(rows.flatMap((id,i)=>faces[i].map((c,j)=>
    [edgeKey(c.id,faces[i][(j+1)%faces[i].length].id),mesh.slots.get(id)])));
  for(const wall of walls){
    if(slots)mesh.slots.set(mesh.nextFace,slots.get(edgeKey(wall[0].id,wall[1].id)));
    if(isolated)op[reversedShellFaces]?.add(wall);
    mesh.faces.set(mesh.nextFace++,reverse?wall.reverse():wall);
  }
  const caps=isolated?rows.map(id=>mesh.faces.get(id)):[];
  if(pending){
    pending.walls.push(...walls);
    (op.wallUV?pending.caps:pending.walls).push(...caps);
    return;
  }
  chartWalls(mesh,walls,op.wallUV,caps);
}

function selectedEdge(mesh,op){
  const edge=op.edge?.map(i=>mesh.renderIds[i]);
  if(edge?.length!==2||edge.includes(undefined)||edge[0]===edge[1])throw Error('请选择一条有效边');
  return edge;
}
function oriented(face,a,b){
  const i=face.findIndex((c,i)=>c.id===a&&face[(i+1)%face.length].id===b);
  return i<0?null:[...face.slice(i),...face.slice(0,i)];
}
function ring(mesh,op){
  const edge=selectedEdge(mesh,op),factor=op.factor,count=op.count??1;
  if(!Number.isInteger(count)||count<1||count>64)throw Error('环切数量须为 1 到 64');
  if(!Number.isFinite(factor)||factor<=0||factor>=1)throw Error('滑移比例须在 0 和 1 之间');
  // Freeze the ID range before walk inserts vertices. Keep sparse/out-of-range
  // IDs as strings when the ordered pair cannot be packed exactly.
  const sides=new Map(),stride=Number.isSafeInteger(mesh.nextVertex**2)?mesh.nextVertex:0;
  const directed=(a,b)=>a>=0&&b>=0&&a<stride&&b<stride?a*stride+b:a+','+b;
  for(const [id,f] of mesh.faces)f.forEach((c,i)=>{
    const key=directed(c.id,f[(i+1)%f.length].id);
    // Only the two sides of edges crossed by this strip must be unique.
    sides.set(key,sides.has(key)?null:id);
  });
  function side(a,b){
    const row=sides.get(directed(a,b));
    if(row===null||sides.get(directed(b,a))===null)throw Error('环切路径遇到非流形边，请换边或先修复此处');
    return row;
  }
  // Infer virtual quads only when neither adjacent face is already a quad.
  // Eliminate a diagonal only if the cut actually crosses that pair.
  const inferred=new Map();
  const adjacent=[side(...edge),side(edge[1],edge[0])];
  if(adjacent.some(id=>mesh.faces.get(id)?.length===3)&&!adjacent.some(id=>mesh.faces.get(id)?.length===4)){
    for(const pair of quadPairs(mesh,new Set(mesh.faces.keys()))){
      inferred.set(pair.id,pair);inferred.set(pair.drop,pair);
    }
    if(inferred.has(adjacent[0])&&inferred.get(adjacent[0])===inferred.get(adjacent[1]))
      throw Error('此边是四边面的对角线，请移到外侧边环切');
  }
  let [a,b]=edge;
  const start=edgeKey(a,b),seen=new Set(),cuts=new Map(),chains=[];
  function cut(u,v){
    const key=edgeKey(u.id,v.id);
    if(!cuts.has(key)){
      cuts.set(key,mesh.nextVertex);
      if(mesh.seams?.length||mesh.sharpEdges?.length)
        chains.push([u.id,...Array.from({length:count},(_,i)=>mesh.nextVertex+i),v.id]);
      mesh.nextVertex+=count;
    }
    // Keep cut IDs continuous around the ring, but interpolate UVs on each side of seams.
    return Array.from({length:count},(_,i)=>lerp(u,v,(i+2*factor)/(count+1),cuts.get(key)+i));
  }
  const inserted=new Map(),caps=new Set();
  function walk(reverse){
    [a,b]=reverse?[edge[1],edge[0]]:edge;
    const split=(left,right)=>reverse?cut(right,left).reverse():cut(left,right);
    do{
      const row=side(a,b);
      if(row==null)return false;
      const pair=inferred.get(row),id=pair?.id??row;
      if(seen.has(id))throw Error('面带存在分叉或重复面');
      const f=oriented(pair?.quad??mesh.faces.get(id),a,b);
      if(!f)throw Error('无法确定环切方向，请换一条边');
      if(pair)mesh.faces.delete(pair.drop);
      if(f.length!==4||caps.has(id)){
        // Both walks may end on different sides of the same triangle.
        // Its first split adds a fourth corner, not another traversable quad.
        const end=[f[0],...split(f[0],f[1]),...f.slice(1)];
        if(f.length===3||caps.has(id)){
          const previous=mesh.faces.get(id),at=new Map(end.map((c,i)=>[c.id,i]));
          end.sourceTriangles=triangles(previous).flatMap(tri=>{
            const ids=tri.map(i=>at.get(previous[i].id)),start=ids.indexOf(0);
            if(start<0||ids[(start+1)%3]!==count+1)return [ids];
            // Fan only the incident triangle from its opposite corner.
            const tip=ids[(start+2)%3];
            return Array.from({length:count+1},(_,i)=>[i,i+1,tip]);
          });
          caps.add(id);
        }
        mesh.faces.set(id,end);
        return false;
      }
      seen.add(id);
      if(mesh.faces.size+count>capacity.faces)throw Error('环切结果超过 本机 '+capacity.faces+' 面预算');
      const [u,v,w,x]=f,p=[u,...split(u,v),v],q=[x,...split(x,w),w];
      mesh.faces.set(id,[u,p[1],q[1],x]);
      const slot=mesh.slots?.get(id)??0;
      if(!inserted.has(slot))inserted.set(slot,[]);
      for(let i=1;i<=count;i++){
        inserted.get(slot).push([p[i].id,q[i].id]);
        mesh.slots?.set(mesh.nextFace,slot);
        addFace(mesh,[p[i],p[i+1],q[i+1],q[i]]);
      }
      a=x.id;b=w.id;
    }while(edgeKey(a,b)!==start);
    if(a!==(reverse?edge[1]:edge[0]))throw Error('面环方向不一致');
    return true;
  }
  if(!walk(false))walk(true);
  if(!inserted.size)throw Error('选边两侧没有可环切的四边面');
  if(chains.length){
    mesh.seams=splitMarkers(mesh.seams,chains);
    mesh.sharpEdges=splitMarkers(mesh.sharpEdges,chains);
  }
  return inserted;
}

// Index the committed render rows, including split UV corners, after topology changes.
export function edgeRows(mesh,pairs){
  const first=new Map();
  mesh.renderIds.forEach((id,i)=>{if(!first.has(id))first.set(id,i);});
  return pairs.flatMap(pair=>pair.map(id=>{
    if(!first.has(id))throw Error('新边所在的材质分区已变化');
    return first.get(id);
  }));
}

// A high-valence triangle fan can meet the clipping plane again far from
// the selection. End the strip inside its two faces, keeping their outside
// edges (and all neighbouring vertex IDs and UV seams) intact.
function localBevel(mesh,rows,width,segments,profile,walls,joins,origins){
  const [[,[a,b]],[,[v,u]]]=rows;
  if(v.id!==b.id||u.id!==a.id)throw Error('相邻面绕序不一致');
  const cosine=polygonNormal(rows[0][1]).dot(polygonNormal(rows[1][1]));
  if(Math.abs(cosine)>1-1e-10)throw Error('所选边两侧没有有效的夹角');
  const inset=Math.min(.12,width/a.p.distanceTo(b.p));
  const trim=c=>joins?.has(c.id)?0:inset;
  const cuts=rows.map(([id,f,room])=>{
    const [x,y,z]=f,prev=f.at(-1);
    const r=width/room;
    if(!(r>0&&r+trim(x)+trim(y)<1))throw Error('倒角宽度超过相邻面尺寸');
    const inward=polygonNormal(f).cross(y.p.clone().sub(x.p)).normalize();
    const cut=(l,h,toward)=>{
      const end=joins?.get(l.id),existing=end?.cuts.get(toward.id);
      // Reuse the geometric cut across adjacent quads, interpolating the
      // current side's own UVs and skin data even when it is a seam.
      const ratio=existing?.ratio??width/inward.dot(toward.p.clone().sub(l.p));
      const point=lerp(lerp(l,h,trim(l)/(1-ratio),-1),toward,ratio,existing?.id??mesh.nextVertex++);
      origins?.set(point.id,l.id);
      if(end&&!existing)end.cuts.set(toward.id,{id:point.id,ratio});
      return point;
    };
    const p=cut(x,y,prev),q=cut(y,x,z),remainder=[p,q,...f.slice(2)];
    if(polygonNormal(remainder).dot(polygonNormal(f))<=0)throw Error('倒角宽度超过相邻面尺寸');
    mesh.faces.set(id,remainder);
    for(const [corner,face] of [[x,[x,p,prev]],[y,[q,y,z]]]){
      if(!trim(corner))continue;
      if(mesh.slots)mesh.slots.set(mesh.nextFace,mesh.slots.get(id));
      addFace(mesh,face);
    }
    return [p,q];
  });
  bridgeCuts(mesh,{a,b,cuts,cosine,segments,profile,walls,joins,trim});
}

function bridgeCuts(mesh,{a,b,cuts,cosine,segments,profile,walls,joins,trim,slot,band}){
  const weight=Math.sqrt((1+cosine)/2)*(profile/(1-profile));
  function arc(start,end,corner,other){
    const join=joins?.get(corner.id);
    if(join?.arc)return join.arc[0].id===start.id?join.arc:[...join.arc].reverse();
    let c=trim?lerp(corner,other,trim(corner,other),-1):corner;
    if(join?.arcs){
      // End the profile on the local edge, not the old pole. On flat
      // patches its control point must remain between the two rails.
      const axis=other.p.clone().sub(corner.p);
      const mid=start.p.clone().lerp(end.p,.5).sub(corner.p);
      const t=Math.max(0,Math.min(.49,mid.dot(axis)/axis.lengthSq()));
      c=lerp(corner,other,t,-1);
    }
    const row=[start];
    for(let j=1;j<segments;j++){
      const t=j/segments,l=(1-t)**2,m=2*t*(1-t)*weight,h=t*t;
      row.push(lerp(lerp(start,end,h/(l+h),-1),c,m/(l+m+h),mesh.nextVertex++));
    }
    row.push(end);
    if(join&&!join.arcs)join.arc=row;
    return row;
  }
  const left=arc(cuts[0][0],cuts[1][1],a,b);
  const right=arc(cuts[0][1],cuts[1][0],b,a);
  joins?.get(a.id)?.arcs?.push([...left].reverse());
  joins?.get(b.id)?.arcs?.push(right);
  const wall=face=>{
    const flatFace=face.map(flat);
    if(slot!=null)mesh.slots.set(mesh.nextFace,slot);
    mesh.faces.set(mesh.nextFace++,flatFace);walls.push(flatFace);return flatFace;
  };
  for(let j=0;j<segments;j++){
    const side=wall([right[j],left[j],left[j+1],right[j+1]]);
    band?.push(side);
    if(!joins?.has(a.id))wall([left[j],a,left[j+1]]);
    if(!joins?.has(b.id))wall([b,right[j],right[j+1]]);
  }
}

// A face may belong to several strips. Compute every corner before
// replacing any face, so cuts do not overwrite each other or tear seams.
function sharedFaceBevel(mesh,selected,ids,width,segments,profile,clamp,origins){
  if(mesh.faces.size+selected.size*3*segments>capacity.faces)throw Error('倒角结果超过本机面数预算');
  const keys=[...ids].sort((a,b)=>a-b),faces=keys.map(id=>mesh.faces.get(id));
  const {weights,strips,limit}=planMeshFaces({mode:'openBevel',selected:[],
    picked:Array.from(selected.values()).flatMap(([[,f]])=>[f[0].id,f[1].id]),
    faces:faces.map(f=>f.map(c=>[c.id,c.p.toArray(),c.uv.toArray()]))});
  if(width>limit&&!clamp)throw Error('倒角宽度超过共用面可用空间，请缩小宽度或开启限制重叠');
  width=Math.min(width,limit);
  const walls=[],corners=faces.map((face,row)=>face.map((c,i)=>{
    const [x,y]=weights[row][i];
    if(!x&&!y)return c;
    const prev=face[(i+face.length-1)%face.length],next=face[(i+1)%face.length];
    const u=x*width,v=y*width,w=1-u-v;
    origins?.set(mesh.nextVertex,c.id);
    return {id:mesh.nextVertex++,n:null,
      p:c.p.clone().multiplyScalar(w).addScaledVector(prev.p,u).addScaledVector(next.p,v),
      uv:c.uv.clone().multiplyScalar(w).addScaledVector(prev.uv,u).addScaledVector(next.uv,v),
      extra:blendData([c.extra,prev.extra,next.extra],[w,u,v])};
  }));
  for(const [row,face] of faces.entries()){
    const id=keys[row],inner=corners[row];
    if(polygonNormal(inner).dot(polygonNormal(face))<=0)throw Error('倒角翻转了共用面，请缩小宽度');
    mesh.faces.set(id,inner);
    // Keep unselected edges in place, including open boundaries. A single
    // skirt covers the interval even when both ends of this edge moved.
    for(const [i,c] of face.entries()){
      const j=(i+1)%face.length,d=face[j];
      if(selected.has(edgeKey(c.id,d.id)))continue;
      const side=[c,d];
      if(inner[j]!==d)side.push(inner[j]);
      if(inner[i]!==c)side.push(inner[i]);
      if(side.length===2)continue;
      if(mesh.slots)mesh.slots.set(mesh.nextFace,mesh.slots.get(id));
      addFace(mesh,side);
    }
  }
  const pair=(r,i)=>[corners[r][i],corners[r][(i+1)%corners[r].length]];
  for(const [r,i,s,j,cosine] of strips){
    const a=faces[r][i],b=faces[s][j];
    bridgeCuts(mesh,{a,b,cuts:[pair(r,i),pair(s,j)],cosine,segments,profile,walls,
      slot:mesh.slots?.get(keys[r])});
  }
  chartFaces(mesh,walls);
  return width;
}

// Open sheets have no closed volume to clip. At a free end let the arc
// reach the boundary. Consecutive strips share the same cross section.
// At irregular fans taper the strip locally without altering other faces.
function openStripJoins(mesh,selected,incident){
  const ends=new Map();
  for(const rows of selected.values()){
    const [[,f],[,g]]=rows;
    for(const [c,p,q] of [[f[0],f.at(-1),g[2]],[f[1],f[2],g.at(-1)]]){
      if(!ends.has(c.id))ends.set(c.id,[]);
      ends.get(c.id).push(edgeKey(p.id,q.id));
    }
  }
  const joins=new Map();
  for(const [id,neighbors] of ends){
    if(incident.get(id)!==neighbors.length*2)continue;
    if(neighbors.length===1||neighbors.length===2&&neighbors[0]===neighbors[1])
      joins.set(id,{cuts:new Map()});
  }
  return joins;
}

// The Rust path follows the edge chain, while bridgeCuts follows face
// winding. Reverse both coordinates when crossing onto the opposite side.
// One atlas reservation per ribbon, plus independent charts for end caps.
function stripCharts(paths,bands,walls,width){
  const faces=new Map();
  let count=0;
  for(const path of paths){
    const slot=count++,length=path.reduce((sum,[,,d])=>sum+d,0);
    const height=Math.min(1,Math.max(.125,2*width/length));
    let x=0;
    for(const [index,forward,d] of path){
      const next=x+d/length,band=bands[index];
      const [l,r]=forward?[x,next]:[next,x];
      const y=j=>height*(forward?1-j/band.length:j/band.length);
      for(const [j,face] of band.entries()){
        const coords=[new Vector2(r,y(j)),new Vector2(l,y(j)),new Vector2(l,y(j+1)),new Vector2(r,y(j+1))];
        faces.set(face,{slot,coords});
      }
      x=next;
    }
  }
  for(const face of walls)if(!faces.has(face))faces.set(face,{slot:count++});
  return {count,faces};
}

// Orient the open ends of the strips into a single border. The Rust
// template fills it with shrinking quad rings and one shared UV island.
function closeJunction(mesh,join,segments,walls,layout){
  const {arcs,template,slot}=join;
  const pending=new Map(arcs.map(row=>[row[0].id,row]));
  const border=[];
  let row=arcs[0];
  while(row&&pending.delete(row[0].id)){
    border.push(...row.slice(0,-1));
    row=pending.get(row.at(-1).id);
  }
  if(border.length!==arcs.length*segments||arcs.some(a=>!arcs.some(b=>a.at(-1).id===b[0].id)))
    throw Error('倒角交汇点不连续，请检查相邻面');
  const poles=border.filter((_,i)=>i%segments===0);
  const center={...poles[0],p:new Vector3(),n:null};
  for(const c of poles)center.p.addScaledVector(c.p,1/poles.length);
  if(center.extra)center.extra=blendData(poles.map(c=>c.extra),poles.map(()=>1/poles.length));
  const uv=(i,t,r)=>{
    const corner=k=>new Vector2(Math.cos(k*2*Math.PI/poles.length),Math.sin(k*2*Math.PI/poles.length));
    return corner(i).lerp(corner(i+1),t).multiplyScalar(r*.5).addScalar(.5);
  };
  const coords=border.map((_,j)=>uv(Math.floor(j/segments),j%segments/segments,1));
  for(const [i,t,r] of template.points){
    const edge=lerp(poles[i],poles[(i+1)%poles.length],t,-1);
    border.push(lerp(center,edge,r,mesh.nextVertex++));
    coords.push(uv(i,t,r));
  }
  const tile=layout.count++;
  for(const ids of template.faces){
    const face=ids.map(i=>flat(border[i]));
    if(slot!=null)mesh.slots.set(mesh.nextFace,slot);
    mesh.faces.set(mesh.nextFace++,face);walls.push(face);
    layout.faces.set(face,{slot:tile,coords:ids.map(i=>coords[i])});
  }
}

// Two sector points per selected vertex, one shared arc per fan. Keep every
// original quad and its own corner attributes, including across UV seams.
function loopBevel(mesh,edges,incident,width,segments,profile,clamp,origins,pathStrip,junctions){
  const patch=[];
  for(const [id,face] of mesh.faces){
    if(!face.some(c=>incident.has(c.id)))continue;
    if(face.length!==4)return null;
    patch.push([id,face]);
  }
  const plan=planMeshFaces({mode:'loopBevel',selected:[],picked:edges,segments:junctions?segments:undefined,
    faces:patch.map(([,f])=>f.map(c=>[c.id,c.p.toArray(),c.uv.toArray()]))});
  if(!plan)return null;
  const {moves,strips,limit}=plan;
  const ends=new Set(plan.ends),branches=new Map();
  let capFaces=0;
  for(const [id,sides] of Object.entries(plan.branches??{})){
    const template=plan.templates[sides];
    branches.set(Number(id),{arcs:[],template});
    capFaces+=template.faces.length;
  }
  if(!pathStrip&&ends.size)return null;
  if(mesh.faces.size+strips.length*segments+ends.size*(segments+2)+capFaces>capacity.faces)throw Error('倒角结果超过本机面数预算');
  if(width>limit&&!clamp)throw Error('倒角宽度超过边环可用空间');
  width=Math.min(width,limit);
  const corners=patch.map(([,face])=>face.slice()),joins=new Map(),walls=[];
  for(const [shift,sector] of moves){
    const id=mesh.nextVertex++,[r,i]=sector[0],origin=patch[r][1][i];
    const p=origin.p.clone().addScaledVector(new Vector3(...shift),width);
    origins?.set(id,origin.id);
    const branch=branches.get(origin.id);
    if(branch)branch.slot??=mesh.slots?.get(patch[r][0]);
    if(!ends.has(origin.id))joins.set(origin.id,branch??{});
    for(const [row,k,x,y] of sector){
      const f=patch[row][1],a=f[k],b=f[(k+3)%4],c=f[(k+1)%4];
      const u=x*width,v=y*width,w=1-u-v;
      corners[row][k]={id,p,n:null,uv:a.uv.clone().multiplyScalar(w).addScaledVector(b.uv,u).addScaledVector(c.uv,v),
        extra:blendData([a.extra,b.extra,c.extra],[w,u,v])};
    }
  }
  for(const [r,[id,face]] of patch.entries()){
    const next=corners[r];
    if(polygonNormal(next).dot(polygonNormal(face))<=0)throw Error('倒角导致面翻转，请缩小宽度');
    mesh.faces.set(id,next);
  }
  const pair=(r,i)=>[corners[r][i],corners[r][(i+1)%4]];
  const trim=(c,d)=>ends.has(c.id)?width/c.p.distanceTo(d.p):0;
  const bands=[];
  for(const [r,i,s,j,cosine] of strips){
    const band=[];bands.push(band);
    const a=patch[r][1][i],b=patch[s][1][j];
    for(const [row,k] of [[r,i],[s,j]]){
      const f=patch[row][1],inner=corners[row];
      for(const [idx,other,first] of [[k,(k+3)%4,true],[(k+1)%4,(k+2)%4,false]]){
        if(!ends.has(f[idx].id))continue;
        const side=[f[idx],inner[idx],inner[other]];
        // Three selected sides of a quad share a single end skirt.
        if(ends.has(f[other].id)&&inner[other]!==f[other]){
          if(!first)continue;
          side.push(f[other]);
        }
        if(mesh.slots)mesh.slots.set(mesh.nextFace,mesh.slots.get(patch[row][0]));
        addFace(mesh,first?side:side.reverse());
      }
    }
    bridgeCuts(mesh,{a,b,cuts:[pair(r,i),pair(s,j)],cosine,segments,profile,walls,joins,band,trim:ends.size?trim:null,
      slot:mesh.slots?.get(patch[r][0])});
  }
  const layout=pathStrip?stripCharts(plan.paths,bands,walls,width):null;
  for(const join of branches.values())closeJunction(mesh,join,segments,walls,layout);
  chartFaces(mesh,walls,{layout});
  return width;
}

function bevel(mesh,op,origins){
  const edges=op.edge?.map(i=>mesh.renderIds[i]);
  if(!edges?.length||edges.length%2||edges.includes(undefined))throw Error('请选择有效的边');
  let width=distance(op.mm);
  if(width<=0)throw Error('倒角宽度必须为正');
  const segments=op.segments??1,profile=op.profile??.5;
  if(!Number.isInteger(segments)||segments<1||segments>32)throw Error('倒角段数须在 1 至 32 之间');
  if(!Number.isFinite(profile)||profile<.01||profile>.99)throw Error('倒角轮廓须在 0.01 至 0.99 之间');
  const [a,b]=edges,selected=new Map(),incident=new Map(edges.map(id=>[id,0]));
  let clearance=Infinity;
  for(let i=0;i<edges.length;i+=2)selected.set(edgeKey(edges[i],edges[i+1]),[]);
  for(const [id,face] of mesh.faces)for(let i=0;i<face.length;i++){
    const c=face[i],count=incident.get(c.id);
    if(count===undefined)continue;
    incident.set(c.id,count+1);
    const next=face[(i+1)%face.length],rows=selected.get(edgeKey(c.id,next.id));
    if(!rows)continue;
    const f=[...face.slice(i),...face.slice(0,i)];
    const dir=polygonNormal(f).cross(next.p.clone().sub(c.p)).normalize();
    const room=Math.min(dir.dot(f.at(-1).p.clone().sub(c.p)),dir.dot(f[2].p.clone().sub(next.p)));
    rows.push([id,f,room]);
    if(room>0)clearance=Math.min(clearance,room);
  }
  for(const rows of selected.values())if(rows.length!==2)throw Error('倒角边须由两个面共享');
  const pair=selected.values().next().value;
  const complex=edges.length>2||incident.get(a)!==3||incident.get(b)!==3;
  const local=complex&&op.localStrip&&edges.length===2&&pair.every(([,f])=>f.length===3);
  // Reserve up to 12% at each strip end. For multiple edges both sides
  // may advance into the same face, so each gets less than half.
  if(op.clampOverlap){
    const fraction=selected.size>1 ? .49 : local ? .75 : .999;
    width=Math.min(width,clearance*fraction);
  }
  if(complex){
    const rows=[...selected.values()].flat();
    const ids=new Set(rows.map(([id])=>id)),shared=ids.size!==rows.length;
    const independent=op.angleStrip&&!shared&&rows.every(([,f])=>f.length===3);
    // Keep the existing plane cut for isolated edges ending at a pole.
    const path=op.pathStrip&&(selected.size>1||incident.get(a)===4&&incident.get(b)===4);
    const loop=path||op.loopStrip&&selected.size===incident.size&&selected.size>=3?
      ()=>loopBevel(mesh,edges,incident,width,segments,profile,op.clampOverlap,origins,op.pathStrip,op.junctions):null;
    const clipped=local||independent?null:bevelEdges(mesh,edges,width,segments,profile,op.openStrip,loop,origins);
    if(clipped?.width!=null)return clipped.width*1000;
    if(clipped)chartFaces(mesh,clipped);
    else if(shared)width=sharedFaceBevel(mesh,selected,ids,width,segments,profile,op.clampOverlap,origins);
    else{
      const joins=local?null:openStripJoins(mesh,selected,incident),walls=[];
      if(op.clampOverlap)width=Math.min(width,clearance*.75);
      for(const rows of selected.values())localBevel(mesh,rows,width,segments,profile,walls,joins,origins);
      chartFaces(mesh,walls);
    }
    return width*1000;
  }
  selectedEdge(mesh,op);
  const ends=new Map([[a,[]],[b,[]]]),strip=[];
  for(const [id,face] of mesh.faces){
    const f=oriented(face,a,b)??oriented(face,b,a);
    if(!f)continue;
    const [u,v,w]=f,x=f.at(-1),edge=v.p.clone().sub(u.p).normalize();
    function trim(c,toward){
      const d=toward.p.clone().sub(c.p),length=d.clone().cross(edge).length(),ratio=width/length;
      if(!(ratio>0&&ratio<1))throw Error('倒角宽度超过相邻面尺寸');
      origins?.set(mesh.nextVertex,c.id);
      const point=lerp(c,toward,ratio,mesh.nextVertex++);ends.get(c.id).push([toward.id,point,ratio]);return point;
    }
    const p=trim(u,x),q=trim(v,w);mesh.faces.set(id,[p,q,...f.slice(2)]);
    strip.push(q,p);
  }
  if(strip.length!==4)throw Error('倒角边须由两个面共享');
  const arcs=new Map();
  for(const [end,points] of ends){
    let count=0;
    for(const [id,face] of mesh.faces){
      const i=face.findIndex(c=>c.id===end);if(i<0)continue;
      const c=face[i],prev=face[(i+face.length-1)%face.length],next=face[(i+1)%face.length];
      function match(v){const entry=points.find(([target])=>target===v.id);
        if(!entry)throw Error('当前倒角支持两端各连接三条边的边');return lerp(c,v,entry[2],entry[1].id);}
      const first=match(prev),last=match(next),arc=[first];
      const d1=first.p.clone().sub(c.p).normalize(),d2=last.p.clone().sub(c.p).normalize();
      const weight=Math.sqrt(Math.max(0,(1-d1.dot(d2))/2))*(profile/(1-profile));
      for(let j=1;j<segments;j++){
        const t=j/segments,u=(1-t)**2,v=2*t*(1-t)*weight,w=t*t,total=u+v+w;
        arc.push({id:mesh.nextVertex++,extra:c.extra&&blendData([first.extra,c.extra,last.extra],[u/total,v/total,w/total]),p:first.p.clone().multiplyScalar(u).addScaledVector(c.p,v).addScaledVector(last.p,w).divideScalar(total),
          uv:first.uv.clone().multiplyScalar(u).addScaledVector(c.uv,v).addScaledVector(last.uv,w).divideScalar(total),n:null});
      }
      arc.push(last);arcs.set(end,arc);
      mesh.faces.set(id,[...face.slice(0,i),...arc,...face.slice(i+1)]);count++;
    }
    if(count!==1)throw Error('当前倒角需要封闭的三价端点');
  }
  const along=start=>{
    const arc=[...arcs.values()].find(row=>row[0].id===start.id||row.at(-1).id===start.id);
    return arc[0].id===start.id?arc:[...arc].reverse();
  };
  const left=along(strip[0]),right=along(strip[1]),walls=[];
  for(let j=0;j<segments;j++){
    const face=[left[j],right[j],right[j+1],left[j+1]].map(flat);walls.push(face);mesh.faces.set(mesh.nextFace++,face);
  }
  chartFaces(mesh,walls);
  return width*1000;
}

// Map marks by source endpoints, never by spatial proximity. The two rails
// of a beveled seam inherit it, but intermediate rows of the strip do not.
function surfaceEdit(mesh,op){
  const cutting=op.type==='bevel',first=mesh.nextFace;
  const fields=['seams','sharpEdges'].filter(field=>mesh[field]?.length);
  const origins=fields.length?new Map():null;
  const result=cutting?bevel(mesh,op,origins):region(mesh,op,null,origins);
  if(origins){
    const marks=survivingMarks(mesh,origins,cutting?first:Infinity);
    for(const field of fields)mesh[field]=marks[field];
  }
  return result;
}

// Convert only faces created by this bevel to the final render-row selection.
export function bevelSelection(mesh,first){
  const edges=new Map(),faces=new Set(),triangles=[];
  for(const [id,face] of mesh.faces)if(id>=first){
    faces.add(id);
    face.forEach((c,i)=>{
      const b=face[(i+1)%face.length].id;
      edges.set(edgeKey(c.id,b),[c.id,b]);
    });
  }
  mesh.triFaces.forEach((id,i)=>{if(faces.has(id))triangles.push(i);});
  return {edges:edgeRows(mesh,[...edges.values()]),triangles};
}

// Snapshot the authored edges once: the source can also be the destination.
export function markerCopies(mesh){
  const fields=['seams','sharpEdges'].filter(k=>mesh[k]?.length).map(k=>[k,mesh[k].slice()]);
  return (ids,output=mesh)=>{
    for(const [field,marks] of fields){
      const target=output[field]??=[];
      for(const [a,b] of marks){
        const x=ids.get(a),y=ids.get(b);
        if(x==null||y==null||x===y||output===mesh&&x===a&&y===b)continue;
        target.push([x,y]);
      }
    }
  };
}

export function editMesh(mesh,op,copyPart){
  if(op.type==='vertexBevel')return vertexBevel(mesh,op,chartFaces);
  if(op.type==='gridFill')return gridFill(mesh,op,chartFaces);
  if(['extrude','inset','bevel'].includes(op.type))return surfaceEdit(mesh,op);
  if(op.type==='loop')return ring(mesh,op);
  const axis={X:'x',Y:'y',Z:'z'}[op.axis];
  if(!axis)throw Error('请选择局部坐标轴');
  const mirror=op.type==='mirror',copies=mirror?2:op.count;
  if(!mirror&&op.type!=='array')throw Error('未知的网格操作');
  const step=mirror?(op.mm===0?0:distance(op.mm)):distance(op.mm);
  if(!Number.isInteger(copies)||copies<2||copies>128||mesh.faces.size*copies>capacity.faces)throw Error('阵列数量或结果规模超出限制');
  const source=[...mesh.faces.values()],copyMarkers=markerCopies(mesh);
  const reflect=mirror&&tangentTransform(new Matrix4().makeScale(axis==='x'?-1:1,axis==='y'?-1:1,axis==='z'?-1:1));
  for(let i=1;i<copies;i++){
    const ids=new Map(),output=copyPart?.(i)??mesh;
    for(const face of source){
      const copy=face.map(c=>{
        if(!ids.has(c.id))ids.set(c.id,output===mesh&&op.plane?.has(c.id)?c.id:output.nextVertex++);
        const p=c.p.clone(),n=c.n?.clone();p[axis]=mirror?2*step-p[axis]:p[axis]+i*step;
        if(mirror&&n)n[axis]*=-1;
        const next={...c,p,n,id:ids.get(c.id)};
        if(mirror&&c.extra?.TANGENT)next.extra=reflect(c.extra);
        if(mirror&&c.extra){
          for(const key of Object.keys(c.extra))if(key.startsWith('$morph_')){
            if(next.extra===c.extra)next.extra={...c.extra};
            const delta=c.extra[key].slice();
            delta['xyz'.indexOf(axis)]*=-1;
            next.extra[key]=delta;
          }
        }
        if(op[copiedRigRow])next.rigRow=op[copiedRigRow](c.rigRow,i);
        // Record the source point and the path of copies only for a dependency replay.
        if(op.traceStep!=null&&!op.plane)next.lineage=(c.lineage??c.p.toArray().join(','))+'@'+op.traceStep+':'+i;
        return next;
      });
      if(op.copyTriangles&&face.length>3){
        const tris=face.sourceTriangles??triangles(face);
        copy.sourceTriangles=mirror?tris.map(t=>t.map(k=>face.length-1-k).reverse()):tris;
      }
      output.faces.set(output.nextFace++,mirror?copy.reverse():copy);
    }
    copyMarkers(ids,output);
  }
}
