import {BufferAttribute,BufferGeometry,DoubleSide,Float32BufferAttribute,Mesh,MeshBasicMaterial} from 'three';

// The render copy can be non-indexed after auto smoothing. Capture its face order,
// not the editor's vertex IDs. Never transfer a live GPU buffer to the worker.
function visibleParts(root){
  const parts=[];
  let count=0;
  root.updateWorldMatrix(true,true);
  root.traverseVisible(mesh=>{
    if(!mesh.isMesh||mesh.isInstancedMesh||mesh.isSkinnedMesh||mesh.userData.meshPaintPreview||
       !(mesh.userData.original?.isMesh||mesh.userData.modelingPrimitive!=null))return;
    const g=mesh.geometry,p=g.attributes.position,index=g.index;
    if(!p||p.isGLBufferAttribute||p.itemSize!==3)return;
    const first=g.drawRange.start,end=Math.min(index?.count??p.count,first+g.drawRange.count);
    if(end<=first||first%3||(end-first)%3)return;
    parts.push({mesh,g,p,index,first,end,offset:count,multi:Array.isArray(mesh.material),version:p.data?.version??p.version,indexVersion:index?.version,
      matrix:mesh.matrixWorld.toArray()});
    count+=(end-first)/3;
  });
  return {parts,count};
}

function matches(a,b){
  return a&&a.parts.length===b.parts.length&&a.parts.every((p,i)=>{
    const q=b.parts[i];
    return p.mesh===q.mesh&&p.g===q.g&&p.multi===q.multi&&p.p===q.p&&p.version===q.version&&p.index===q.index&&
      p.indexVersion===q.indexVersion&&p.first===q.first&&p.end===q.end&&p.matrix.every((x,k)=>x===q.matrix[k]);
  });
}

function send(worker,{parts,count}){
  const transfer=[];
  const copies=parts.map(({p,index,first,end,matrix})=>{
    const position=p.isInterleavedBufferAttribute||p.normalized?Float32Array.from({length:p.count*3},
      (_,i)=>p.getComponent(Math.floor(i/3),i%3)):p.array.slice();
    const indices=index?.array.slice();
    transfer.push(position.buffer);
    if(indices)transfer.push(indices.buffer);
    return {position,index:indices,first,end,matrix};
  });
  worker.postMessage({parts:copies,count},transfer);
}

// Greedy coloring in source order gives the same priority at every camera angle.
// Opposite-facing surfaces can be the two sides of thin sheet metal. Mark only.
export function overlapPlan(hits){
  const polygons=[[],[]],neighbors=new Map();
  let same=0,opposite=0;
  for(let at=0;at<hits.length;){
    const a=hits[at++],b=hits[at++],gap=hits[at++],dot=hits[at++],n=hits[at++];
    if(dot>0){
      same++;
      const lo=Math.min(a,b),hi=Math.max(a,b);
      if(!neighbors.has(hi))neighbors.set(hi,[]);
      neighbors.get(hi).push(lo);
    }else opposite++;
    const out=polygons[gap<=1e-6?0:1];
    for(let i=2;i<n;i++){
      for(const j of [0,i-1,i])for(let k=0;k<3;k++)out.push(hits[at+j*3+k]);
    }
    at+=3*n;
  }
  const levels=new Map();
  for(const id of [...neighbors.keys()].sort((a,b)=>a-b)){
    const used=new Set(neighbors.get(id).map(i=>levels.get(i)??0));
    let depth=0;
    while(used.has(depth))depth++;
    if(depth)levels.set(id,Math.min(8,depth));
  }
  return {polygons,levels,same,opposite};
}

function highlight(points,color){
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(points,3));
  const material=new MeshBasicMaterial({color,side:DoubleSide,transparent:true,opacity:.85,toneMapped:false,
    depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,polygonOffsetUnits:-24});
  const mesh=new Mesh(geometry,material);
  mesh.renderOrder=2;
  mesh.raycast=()=>{};
  return mesh;
}

// Only re-index affected meshes. All attributes (including seam UVs and split
// normals) are borrowed. A separate index keeps picking and selection stable.
function split(part,levels){
  const {g,index,first,end,offset}=part;
  const proxy=new BufferGeometry();
  for(const [name,attribute] of Object.entries(g.attributes))proxy.setAttribute(name,attribute);
  proxy.boundingSphere=g.boundingSphere;proxy.boundingBox=g.boundingBox;
  // Three ignores geometry groups with a single material, including box faces
  // whose material indices would address nonexistent slots in an array.
  const groups=part.multi?g.groups:[{start:first,count:end-first,materialIndex:0}];
  const Index=part.p.count<=65535?Uint16Array:Uint32Array;
  const order=new Index(end-first);
  let cursor=0;
  for(const group of groups){
    const bins=new Map();
    const start=Math.max(first,group.start),stop=Math.min(end,group.start+group.count);
    const depth=i=>levels.get(offset+(i-first)/3)??0;
    for(let i=start;i+2<stop;i+=3){
      const level=depth(i);
      bins.set(level,(bins.get(level)??0)+3);
    }
    for(const [level,size] of bins){
      proxy.addGroup(cursor,size,group.materialIndex);
      proxy.groups.at(-1).overlapLevel=level;
      bins.set(level,cursor);
      cursor+=size;
    }
    for(let i=start;i+2<stop;i+=3){
      const level=depth(i),at=bins.get(level);
      for(let k=0;k<3;k++)order[at+k]=index?index.getX(i+k):i+k;
      bins.set(level,at+3);
    }
  }
  proxy.setIndex(new BufferAttribute(order.subarray(0,cursor),1));
  return proxy;
}

// Use the live material so textures, alpha tests and custom shaders stay intact.
// Apply polygon offset for one draw call only, even if the renderer throws.
function biasedDraw(mesh,proxy){
  const {geometry,material,onBeforeRender,onAfterRender}=mesh;
  let undo;
  mesh.geometry=proxy;
  if(!Array.isArray(material))mesh.material=[material];
  mesh.onBeforeRender=function(...args){
    onBeforeRender.apply(this,args);
    const m=args[4],level=args[5]?.overlapLevel;
    if(!level||!m.depthWrite||m.transparent||m.transmission>0)return;
    const {polygonOffset,polygonOffsetUnits,polygonOffsetFactor}=m;
    undo=()=>{Object.assign(m,{polygonOffset,polygonOffsetUnits,polygonOffsetFactor});undo=null;};
    m.polygonOffset=true;
    m.polygonOffsetUnits=(polygonOffset?polygonOffsetUnits:0)-2*level;
    m.polygonOffsetFactor=(polygonOffset?polygonOffsetFactor:0)-.25*level;
  };
  mesh.onAfterRender=function(...args){undo?.();onAfterRender.apply(this,args);};
  return ()=>{undo?.();Object.assign(mesh,{geometry,material,onBeforeRender,onAfterRender});};
}

export function createViewportOverlap(request,report,spawn=()=>new Worker(new URL('./viewport-overlap-worker.mjs',import.meta.url),{type:'module'})){
  let snapshot,worker,timer,plan,markers=[],proxies=[],mark=false,bias=false;
  function stop(){
    clearTimeout(timer);
    worker?.terminate();worker=null;
  }
  function clear(){
    stop();snapshot=null;plan=null;
    for(const marker of markers){marker.geometry.dispose();marker.material.dispose();}
    for(const [,proxy] of proxies){
      for(const key of Object.keys(proxy.attributes))proxy.deleteAttribute(key);
      proxy.dispose();
    }
    proxies=[];markers=[];
  }
  function scan(next){
    clear();snapshot=next;
    if(!next.count){report('没有可检测的可见网格');return;}
    if(next.count>1500000||next.parts.reduce((n,p)=>n+p.p.count,0)>5000000){
      report('网格过大，请隐藏部分物体后重试');return;
    }
    report('正在检查可见网格…');
    // Let transforms settle. A stale answer must never target a new draw range.
    timer=setTimeout(()=>{
      if(snapshot!==next)return;
      try{
        worker=spawn();
        worker.onerror=()=>{if(snapshot===next){stop();report('检测失败，请关闭后重试');}};
        worker.onmessage=({data:{hits,error}})=>{
          if(snapshot!==next)return;
          stop();
          if(error){report(error);return;}
          plan=overlapPlan(hits);
          const {same,opposite}=plan;
          report(same+opposite?'同向 '+same+' 对 · 反向 '+opposite+' 对':'未发现交叠面');
          request();
        };
        send(worker,next);
      }catch{stop();report('无法启动交叠检测');}
    },120);
  }
  function draw(root,scene,render){
    if(!root||(!mark&&!bias))return render();
    const next=visibleParts(root);
    if(!matches(snapshot,next))scan(next);
    if(!plan)return render();
    if(mark&&!markers.length){
      plan.polygons.forEach((p,i)=>{if(p.length)markers.push(highlight(p,i?0xffbd37:0xff394e));});
    }
    if(bias&&plan.levels.size&&!proxies.length){
      const ids=[...plan.levels.keys()].sort((a,b)=>a-b);
      let i=0;
      for(const part of snapshot.parts){
        const limit=part.offset+(part.end-part.first)/3;
        if(ids[i]<limit)proxies.push([part.mesh,split(part,plan.levels)]);
        while(ids[i]<limit)i++;
      }
    }
    const restore=[];
    try{
      if(bias)for(const [mesh,proxy] of proxies)restore.push(biasedDraw(mesh,proxy));
      if(mark)for(const marker of markers)scene.add(marker);
      return render();
    }finally{
      for(const marker of markers)marker.removeFromParent();
      for(const reset of restore)reset();
    }
  }
  return {draw,clear,get active(){return mark||bias;},set(highlight,reduce){
    if(mark===highlight&&bias===reduce)return;
    mark=highlight;bias=reduce;
    if(!mark&&!bias){clear();report('');}
  }};
}
