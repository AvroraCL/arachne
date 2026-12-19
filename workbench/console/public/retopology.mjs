import * as T from 'three';

const key=(a,b)=>a<b?a+':'+b:b+':'+a;
const pairs=q=>q.map((a,i)=>[a,q[(i+1)%q.length]]);

// Walk both directions through the opposite edge, including closed loops.
export function cutLoop({points,quads},edge,project){
  const adjacent=new Map(),visited=new Map(),splits=new Map(),vertices=points.slice();
  for(const q of quads)for(const side of pairs(q)){
    const k=key(...side);
    if(!adjacent.has(k))adjacent.set(k,[]);
    adjacent.get(k).push(q);
  }
  const mid=(a,b)=>{
    const k=key(a,b);
    if(!splits.has(k)){
      const point=project(points[a].map((v,i)=>(v+points[b][i])/2));
      if(!point)throw Error('边环超出可见表面，请转动视角后再试');
      splits.set(k,vertices.push(point)-1);
    }
    return splits.get(k);
  };
  const queue=[key(...edge)];
  while(queue.length){
    const k=queue.pop();
    for(const q of adjacent.get(k)||[]){
      if(visited.has(q))continue;
      const j=pairs(q).findIndex(side=>key(...side)===k);
      const [a,b,c,d]=[...q.slice(j),...q.slice(0,j)];
      const x=mid(a,b),y=mid(c,d);
      visited.set(q,[[a,x,y,d],[x,b,c,y]]);queue.push(key(c,d));
    }
  }
  return {points:vertices,quads:quads.flatMap(q=>visited.get(q)||[q]),strip:[]};
}

// Preserve open borders during relaxation. Project each candidate onto the
// visible source, rejecting large depth jumps across disconnected surfaces.
export function relaxDraft(value,project){
  const {points,quads}=value,neighbors=points.map(()=>new Set()),border=new Map();
  for(const q of quads)for(const [a,b] of pairs(q)){
    neighbors[a].add(b);neighbors[b].add(a);
    const id=key(a,b);if(border.has(id))border.delete(id);else border.set(id,[a,b]);
  }
  const pinned=new Set([...border.values()].flat());
  return {...value,points:points.map((p,i)=>{
    if(pinned.has(i)||neighbors[i].size<3)return p;
    const point=new T.Vector3(...p),average=new T.Vector3();
    let radius=0;
    for(const j of neighbors[i]){
      const other=new T.Vector3(...points[j]);
      average.add(other);radius=Math.max(radius,point.distanceTo(other));
    }
    const candidate=project(average.divideScalar(neighbors[i].size).lerp(point,.5).toArray());
    return candidate&&point.distanceTo(new T.Vector3(...candidate))<=radius?candidate:p;
  })};
}

export function mirrorDraft({points,quads}){
  const out=[],mirrored=[];
  const tolerance=1e-5;
  if(points.some(p=>p[0]>tolerance)&&points.some(p=>p[0]<-tolerance))
    throw Error('请仅绘制 X 轴一侧，再镜像补全');
  for(const p of points)out.push(Math.abs(p[0])<=tolerance?[0,p[1],p[2]]:p);
  for(let i=0;i<points.length;i++){
    const [x,y,z]=out[i];mirrored.push(x===0?i:out.push([-x,y,z])-1);
  }
  const other=quads.filter(q=>q.some(id=>mirrored[id]!==id)).map(q=>q.map(i=>mirrored[i]).reverse());
  return {points:out,quads:[...quads,...other],strip:[]};
}

function quadNormal(points,q){
  const [a,b,c,d]=q.map(i=>new T.Vector3(...points[i]));
  const diag=c.sub(a),u=b.sub(a).cross(diag),v=diag.clone().cross(d.sub(a));
  if(u.dot(v)<=0)throw Error('四边面发生交叉或退化');
  return u.add(v).normalize();
}

export function fitSurface(value,project){
  const radius=value.points.map(()=>0);
  for(const q of value.quads)for(const [a,b] of pairs(q)){
    const d=new T.Vector3(...value.points[a]).distanceTo(new T.Vector3(...value.points[b]));
    radius[a]=Math.max(radius[a],d);radius[b]=Math.max(radius[b],d);
  }
  const points=value.points.map((p,i)=>{
    const hit=project(p);
    if(!hit||radius[i]&&new T.Vector3(...hit).distanceTo(new T.Vector3(...p))>radius[i])return p;
    return hit;
  });
  for(const q of value.quads)if(quadNormal(value.points,q).dot(quadNormal(points,q))<=0)
    throw Error('贴合会翻转面，请调整视角');
  return {...value,points};
}

// Walk at a fixed fraction of edge length, irrespective of pointer event rate.
// One drag is a single undo transaction. Stop before a fold or a missed ray.
export function layStrip(value,edge,delta,screen,at){
  const points=value.points.slice(),quads=value.quads.slice();
  let [a,b]=edge;
  const adjacent=quads.filter(q=>pairs(q).some(side=>key(...side)===key(a,b)));
  if(adjacent.length!==1)throw Error('请从开放边开始');
  if(!pairs(adjacent[0]).some(([i,j])=>i===a&&j===b))[a,b]=[b,a];
  let normal=quadNormal(points,adjacent[0]);
  const u=screen(points[a]),v=screen(points[b]),span=Math.max(6,u.distanceTo(v)*.8);
  const count=Math.min(256,Math.max(1,Math.round(delta.length()/span)));
  const width=new T.Vector3(...points[a]).distanceTo(new T.Vector3(...points[b]));
  for(let i=1;i<=count;i++){
    const offset=delta.clone().multiplyScalar(i/count);
    const p=at(u.clone().add(offset)),r=at(v.clone().add(offset));
    if(!p||!r||quads.length>=25000)break;
    if(new T.Vector3(...points[a]).distanceTo(new T.Vector3(...p))>width*3||
       new T.Vector3(...points[b]).distanceTo(new T.Vector3(...r))>width*3)break;
    const c=points.length,d=c+1,q=[b,a,c,d];points.push(p,r);
    let n;
    try{n=quadNormal(points,q);}catch{points.length-=2;break;}
    if(n.dot(normal)<=0){points.length-=2;break;}
    quads.push(q);normal=n;a=c;b=d;
  }
  if(quads.length===value.quads.length)throw Error('请向边的外侧拖动并保持在可见表面');
  return {points,quads,strip:[]};
}

export function retopoTool({context,hitAt},draft,report){
  const {scene,canvas,request,getCamera}=context,stage=canvas.closest('.editor-viewport-stage')||canvas;
  const group=new T.Group(),life=new AbortController(),opts={capture:true,signal:life.signal};
  group.userData.modelingDecorations=true;scene.add(group);
  const common={depthTest:false,depthWrite:false,transparent:true};
  const lines=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({...common,color:0x62dcff}));
  const dots=new T.Points(new T.BufferGeometry(),new T.PointsMaterial({...common,color:0xffb14f,size:7,sizeAttenuation:false}));
  const faces=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({...common,side:T.DoubleSide,color:0x348af0,opacity:.32}));
  group.add(faces,lines,dots);
  group.children.forEach((o,i)=>{o.frustumCulled=false;o.renderOrder=950+i;});
  let drag,cut=false,snap=true;
  const redraw=()=>{
    const {points,quads,strip}=draft.value;
    const edges=quads.flatMap(q=>pairs(q).flat());
    for(let i=1;i<strip.length;i++)edges.push(strip[i-1],strip[i]);
    for(const [o,indices] of [[dots,null],[lines,edges],[faces,quads.flatMap(([a,b,c,d])=>[a,b,c,a,c,d])]]){
      o.geometry.dispose();o.geometry=new T.BufferGeometry();
      o.geometry.setAttribute('position',new T.Float32BufferAttribute(points.flat(),3));
      if(indices)o.geometry.setIndex(indices);
    }
    report(quads.length+' 面　'+(cut?'点选一条边插入循环边':'点选四点，Shift 拖动开放边连续铺面，Esc 结束条带'));
    request();
  };
  const replace=value=>{
    draft.history.push(draft.value);if(draft.history.length>48)draft.history.shift();
    draft.value=value;redraw();
  };
  const undo=()=>{if(draft.history.length){draft.value=draft.history.pop();redraw();}};
  function screen(p){
    const rect=canvas.getBoundingClientRect(),v=new T.Vector3(...p).project(getCamera());
    return new T.Vector2(rect.left+(1+v.x)*rect.width/2,rect.top+(1-v.y)*rect.height/2);
  }
  function add(id,point){
    const {points,quads,strip}=draft.value;
    if(strip.includes(id))return;
    const next={points:point?[...points,point]:points,quads,strip:[...strip,id]};
    if(next.strip.length===4){
      const q=next.strip;
      const [a,b,c]=q.map(k=>new T.Vector3(...next.points[k]));
      if(b.sub(a).cross(c.sub(a)).dot(getCamera().getWorldDirection(new T.Vector3()))>0)q.reverse();
      next.quads=[...quads,q];next.strip=[id,strip[2]];
    }
    replace(next);
  }
  function project(p){
    const {x,y}=screen(p);
    return hitAt({clientX:x,clientY:y}).hit?.point.toArray();
  }
  function surfacePoint(e,allowSnap){
    const hit=hitAt(e).hit;
    if(!hit)return;
    if(!snap||!allowSnap||!hit.face)return hit.point.toArray();
    const {object,face}=hit,position=object.geometry.attributes.position;
    let best=9,point=hit.point;
    for(const i of [face.a,face.b,face.c]){
      const v=new T.Vector3().fromBufferAttribute(position,i).applyMatrix4(object.matrixWorld);
      const distance=screen(v.toArray()).distanceTo(new T.Vector2(e.clientX,e.clientY));
      if(distance<best){best=distance;point=v;}
    }
    return point.toArray();
  }
  const cursorDelta=(e,start)=>new T.Vector2(e.clientX,e.clientY).sub(start);
  function updateStrip(delta){
    try{
      const next=delta.length()<4?drag.click:layStrip(drag.base,drag.edge,delta,screen,
        v=>surfacePoint({clientX:v.x,clientY:v.y},false));
      if(!next)throw Error('延伸位置没有可见表面');
      draft.value=next;redraw();
    }catch(error){draft.value=drag.base;redraw();report(error.message);}
  }
  function event(e){
    if(e.type==='pointerdown'){
      if(e.target!==canvas||e.button!==0||e.altKey||drag)return;
      e.preventDefault();e.stopImmediatePropagation();canvas.focus({preventScroll:true});
      const {points,quads}=draft.value,cursor=new T.Vector2(e.clientX,e.clientY),pixels=points.map(screen);
      if(cut||e.shiftKey){
        let best=13,edge;
        for(const q of quads)for(const [a,b] of pairs(q)){
          const u=pixels[a],d=pixels[b].clone().sub(u);
          const t=T.MathUtils.clamp(cursor.clone().sub(u).dot(d)/(d.lengthSq()||1),0,1);
          const dist=d.multiplyScalar(t).add(u).distanceTo(cursor);
          if(dist<best){best=dist;edge=[a,b];}
        }
        if(edge)try{
          if(cut)replace(cutLoop(draft.value,edge,project));
          else{
            const adjacent=quads.filter(q=>pairs(q).some(side=>key(...side)===key(...edge)));
            if(adjacent.length!==1)throw Error('请指向条带的开放边');
            const q=adjacent[0],j=q.indexOf(edge[0]),next=points.slice();
            const ends=edge.map((id,k)=>{
              const opposite=points[q[(j+(k?2:3))%4]];
              const p=project(points[id].map((v,i)=>2*v-opposite[i]));
              if(!p)return null;
              return next.push(p)-1;
            });
            drag={edge,id:e.pointerId,cursor,base:draft.value,
              click:ends.includes(null)?null:{points:next,quads:[...quads,[edge[1],edge[0],...ends]],strip:[]}};
            canvas.setPointerCapture(e.pointerId);
          }
        }catch(err){report(err.message);}
        return;
      }
      const i=pixels.findIndex(p=>p.distanceTo(cursor)<9);
      if(i>=0){
        drag={i,id:e.pointerId,cursor,base:draft.value};canvas.setPointerCapture(e.pointerId);
      }else{
        const point=surfacePoint(e,true);if(point)add(points.length,point);
      }
      return;
    }
    if(!drag||drag.id!==e.pointerId)return;
    e.preventDefault();e.stopImmediatePropagation();
    if(drag.edge){
      const delta=cursorDelta(e,drag.cursor);
      if(e.type==='pointermove'){
        drag.delta=delta;
        if(!drag.frame)drag.frame=requestAnimationFrame(()=>{if(drag?.edge){drag.frame=0;updateStrip(drag.delta);}});
        return;
      }
      cancelAnimationFrame(drag.frame);
      if(e.type==='pointerup')updateStrip(delta);
      const {base}=drag,next=draft.value;drag=null;draft.value=base;
      if(e.type==='pointerup'&&next!==base)replace(next);else redraw();
      return;
    }
    if(e.type==='pointermove'){
      if(drag.cursor.distanceTo(new T.Vector2(e.clientX,e.clientY))<3)return;
      const p=surfacePoint(e,true);if(!p)return;
      const points=drag.base.points.slice();points[drag.i]=p;
      draft.value={...drag.base,points};redraw();return;
    }
    const {i,base}=drag,next=draft.value;drag=null;draft.value=base;
    if(e.type!=='pointerup')redraw();
    else if(next!==base)replace(next);
    else add(i);
  }
  for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])stage.addEventListener(type,event,opts);
  redraw();
  return {undo,
    snap(){snap=!snap;return snap;},
    fit(){if(!drag)try{replace(fitSurface(draft.value,project));}catch(e){report(e.message);}},
    relax(){if(!drag&&draft.value.quads.length)replace(relaxDraft(draft.value,project));},
    mirror(){if(!drag&&draft.value.quads.length)try{replace(mirrorDraft(draft.value));}catch(e){report(e.message);}},
    toggle(){cut=!cut;redraw();return cut;},
    finish(){
      const {points,quads,strip}=draft.value;
      if(!strip.length)return;
      const used=new Set(quads.flat()),ids=new Map();
      const kept=points.filter((_,i)=>{if(!used.has(i))return false;ids.set(i,ids.size);return true;});
      replace({points:kept,quads:quads.map(q=>q.map(i=>ids.get(i))),strip:[]});
    },
    dispose(){life.abort();if(drag){cancelAnimationFrame(drag.frame);draft.value=drag.base;drag=null;}scene.remove(group);for(const o of group.children){o.geometry.dispose();o.material.dispose();}request();}};
}
