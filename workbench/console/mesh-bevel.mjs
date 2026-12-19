import {blendData} from './mesh-corner-data.mjs';
import {Vector2,Vector3} from 'three';
import {edgeKey,polygonNormal,boundary} from './mesh-glb.mjs';

// Clip a connected shell against a segmented bevel profile. Every face sharing a cut
// edge gets the same vertex ID, but interpolates its own UV at material/UV seams.
export function bevelEdges(mesh,edges,width,segments,profile=.5,allowOpen=false,closedLoop=null,origins=null){
  if(!(width>0)||!Number.isInteger(segments)||segments<1||segments>32)throw Error('倒角宽度或段数无效');
  const sides=new Map(),incident=new Map();
  for(const [id,face] of mesh.faces)face.forEach((c,i)=>{
    const next=face[(i+1)%face.length],key=edgeKey(c.id,next.id);
    if(!sides.has(key))sides.set(key,[]);
    sides.get(key).push({id,face,i});
    if(!incident.has(c.id))incident.set(c.id,new Set());
    incident.get(c.id).add(id);
  });
  const shellByFace=new Map();
  function shellFor(id){
    if(shellByFace.has(id))return shellByFace.get(id);
    const shell=new Set([id]);
    for(const j of shell)for(const c of mesh.faces.get(j))for(const k of incident.get(c.id))shell.add(k);
    if(allowOpen){
      for(const j of shell){
        const f=mesh.faces.get(j);
        if(f.some((c,i)=>sides.get(edgeKey(c.id,f[(i+1)%f.length].id)).length!==2))return null;
      }
    }
    if(boundary([...shell].map(j=>mesh.faces.get(j))).length)throw Error('多边倒角需要封闭的壳体');
    for(const j of shell)shellByFace.set(j,shell);
    return shell;
  }
  // Use the same connected-shell check for both bevel strategies. Holes
  // elsewhere in the selected shell still need the open-strip construction.
  if(closedLoop){
    for(let i=0;i<edges.length;i+=2){
      const pair=sides.get(edgeKey(edges[i],edges[i+1]));
      if(!pair||!shellFor(pair[0].id))return null;
    }
    const width=closedLoop();
    if(width!=null)return {width};
  }
  const plans=[],handled=new Set(),fresh=new Set();
  for(let i=0;i<edges.length;i+=2){
    const key=edgeKey(edges[i],edges[i+1]);if(handled.has(key))continue;handled.add(key);
    const pair=sides.get(key);
    if(pair?.length!==2)throw Error('请选择由两个面共享的边');
    const shell=shellFor(pair[0].id);
    if(!shell)return null;
    const directions=pair.map(({face,i})=>{
      const start=face[i].p,end=face[(i+1)%face.length].p;
      const direction=polygonNormal(face).cross(end.clone().sub(start)).normalize();
      const room=Math.min(direction.dot(face[(i+face.length-1)%face.length].p.clone().sub(start)),
        direction.dot(face[(i+2)%face.length].p.clone().sub(end)));
      if(width>=room)throw Error('倒角宽度超过相邻面尺寸');
      return direction;
    });
    const {face,i:start}=pair[0],p=face[start].p,tangent=face[(start+1)%face.length].p.clone().sub(p).normalize();
    const [a,b]=directions,weight=Math.sqrt((1-a.dot(b))/2)*(profile/(1-profile));
    if(weight<1e-6||Math.abs(a.dot(b))>1-1e-10)throw Error('所选边两侧没有有效的凸角');
    let last=p.clone().addScaledVector(a,width);
    for(let seg=1;seg<=segments;seg++){
      const t=seg/segments,u=(1-t)**2,v=t*t,total=u+2*t*(1-t)*weight+v;
      const next=p.clone().addScaledVector(a,width*u/total).addScaledVector(b,width*v/total);
      const normal=next.clone().sub(last).cross(tangent).normalize();
      if(normal.dot(p.clone().sub(last))<0)normal.negate();
      const limit=normal.dot(p),offset=normal.dot(last);
      // A concave shell may cross the same plane far from the selected edge.
      // Restrict clipping to the connected positive component at this edge.
      plans.push({shell,normal,offset,limit,p,tangent});last=next;
    }
  }
  for(const {shell,normal,offset,limit,p,tangent} of plans){
    const cutIds=new Map(),rim=new Map(),epsilon=1e-9;
    const candidates=new Map(),touching=new Map();
    let seed,best=Infinity;
    for(const id of shell){
      const face=mesh.faces.get(id),d=face.map(c=>normal.dot(c.p)-offset);
      if(!d.some(v=>v>epsilon))continue;
      candidates.set(id,{face,d});
      face.forEach((c,i)=>{
        if(d[i]<=epsilon)return;
        if(!touching.has(c.id))touching.set(c.id,[]);
        touching.get(c.id).push(id);
        const dist=c.p.clone().sub(p).cross(tangent).lengthSq();
        if(dist<best){best=dist;seed=id;}
      });
    }
    if(seed==null)throw Error('倒角区域已被其他切面覆盖');
    const local=new Set([seed]);
    for(const id of local){
      const {face,d}=candidates.get(id);
      for(const [i,c] of face.entries())if(d[i]>epsilon){
        if(normal.dot(c.p)>limit+1e-8)throw Error('倒角与相邻凹面相交，请缩小宽度或逐边倒角');
        for(const next of touching.get(c.id))local.add(next);
      }
    }
    for(const id of local){
      const {face,d}=candidates.get(id);
      const clipped=[];
      face.forEach((a,i)=>{
        const j=(i+1)%face.length,b=face[j];
        if(d[i]<=epsilon)clipped.push(a);
        if(Math.abs(d[i])<=epsilon)rim.set(a.id,a);
        if((d[i]>epsilon&&d[j]<-epsilon)||(d[j]>epsilon&&d[i]<-epsilon)){
          const key=edgeKey(a.id,b.id),t=d[i]/(d[i]-d[j]);
          if(!cutIds.has(key))cutIds.set(key,mesh.nextVertex++);
          const c={id:cutIds.get(key),extra:a.extra&&blendData([a.extra,b.extra],[1-t,t]),p:a.p.clone().lerp(b.p,t),uv:a.uv.clone().lerp(b.uv,t),n:null};
          const removed=d[i]>epsilon?a.id:b.id;
          origins?.set(c.id,origins.get(removed)??removed);
          clipped.push(c);rim.set(c.id,c);
        }
      });
      if(clipped.length<3){mesh.faces.delete(id);shell.delete(id);fresh.delete(id);}
      else mesh.faces.set(id,clipped);
    }
    if(rim.size<3)throw Error('倒角面过窄或选边互相覆盖');
    const points=[...rim.values()],center=new Vector3();
    for(const c of points)center.add(c.p);center.divideScalar(points.length);
    const u=points[0].p.clone().sub(center).normalize(),v=normal.clone().cross(u);
    const angle=c=>Math.atan2(c.p.clone().sub(center).dot(v),c.p.clone().sub(center).dot(u));
    points.sort((a,b)=>angle(a)-angle(b));
    const cap=points.map(c=>({id:c.id,extra:c.extra,p:c.p,uv:new Vector2(),n:null}));
    const id=mesh.nextFace++;mesh.faces.set(id,cap);shell.add(id);fresh.add(id);
  }
  for(const shell of new Set(shellByFace.values()))
    if(boundary([...shell].map(id=>mesh.faces.get(id))).length)throw Error('倒角未形成封闭表面');
  return [...fresh].map(id=>mesh.faces.get(id));
}
