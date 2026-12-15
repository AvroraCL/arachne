// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
// All calculations use the same top-left UV coordinates as the drawing document.
const eps=1e-7;
const add=(p,q)=>[p[0]+q[0],p[1]+q[1]];
const sub=(p,q)=>[p[0]-q[0],p[1]-q[1]];
const mul=(p,k)=>[p[0]*k,p[1]*k];
const dot=(p,q)=>p[0]*q[0]+p[1]*q[1];
const cross=(p,q)=>p[0]*q[1]-p[1]*q[0];
const norm=p=>Math.hypot(...p);
const mix=(a,b,t)=>add(a,mul(sub(b,a),t));
const uv=(tri,i)=>i===0?[tri.u,tri.v]:i===1?[tri.u+tri.x,tri.v+tri.y]:[tri.u+tri.r,tri.v+tri.s];
const nodes=tri=>[uv(tri,0),uv(tri,1),uv(tri,2)];
function split([a,b,c,d],t){
  const l=mix(a,b,t),m=mix(b,c,t),r=mix(c,d,t);
  const u=mix(l,m,t),v=mix(m,r,t),p=mix(u,v,t);
  return [[a,l,u,p],[p,v,r,d]];
}
function lineDistance(p,a,b){
  const e=sub(b,a),d=sub(p,a);
  return norm(sub(d,mul(e,Math.max(0,Math.min(1,dot(d,e)/(dot(e,e)||1))))));
}
// Interval on a line inside a triangle, including contacts at shared edges.
function clip(points,a,b){
  let lo=0,hi=1;
  const sign=Math.sign(cross(sub(points[1],points[0]),sub(points[2],points[0])));
  for(let i=0;i<3;i++){
    const p=points[i],edge=sub(points[(i+1)%3],p);
    const x=sign*cross(edge,sub(a,p)),y=sign*cross(edge,sub(b,p));
    const slack=norm(edge)*eps;
    if(x< -slack&&y< -slack)return;
    if(x< -slack)lo=Math.max(lo,(x+slack)/(x-y));
    if(y< -slack)hi=Math.min(hi,(x+slack)/(x-y));
    if(lo>hi)return;
  }
  return [lo,hi];
}
function closeTo(points,a,b,pad){
  return points.some((p,i)=>{
    const q=points[(i+1)%3];
    return lineDistance(p,a,b)<=pad||lineDistance(a,p,q)<=pad||lineDistance(b,p,q)<=pad;
  });
}
function edge(tri,i,reverse){
  const p=uv(tri,i),q=uv(tri,(i+1)%3);
  return {tri,p:reverse?q:p,q:reverse?p:q,third:uv(tri,(i+2)%3)};
}
// Use position only to pair duplicate vertices within one mesh. UV continuity
// decides which paired edges belong to the same chart.
function charts(triangles){
  const root=t=>{
    while(t.chart!==t){t.chart=t.chart.chart;t=t.chart;}
    return t;
  };
  const seams=[];
  let mesh,ids,points,edges;
  for(const tri of triangles){
    tri.chart=tri;
    if(tri.mesh!==mesh){
      mesh=tri.mesh;ids=new Uint32Array(tri.position.count);
      points=new Map();edges=new Map();
    }
    const corners=[tri.a,tri.b,tri.c].map(j=>{
      if(ids[j])return ids[j];
      const p=tri.position,key=p.getX(j)+','+p.getY(j)+','+p.getZ(j);
      if(!points.has(key))points.set(key,points.size+1);
      return ids[j]=points.get(key);
    });
    for(let i=0;i<3;i++){
      const a=corners[i],b=corners[(i+1)%3];
      if(a===b)continue;
      const rev=a>b,key=Math.min(a,b)*(ids.length+1)+Math.max(a,b);
      const old=edges.get(key);
      if(!old){edges.set(key,{tri,i,rev});continue;}
      if(old.pair){old.pair.invalid=true;continue;}
      const l=edge(old.tri,old.i,old.rev),r=edge(tri,i,rev);
      if(norm(sub(l.p,r.p))<=eps&&norm(sub(l.q,r.q))<=eps){
        root(l.tri).chart=root(tri);old.pair={};
      }else{
        old.pair={l,r};seams.push(old.pair);
      }
    }
  }
  for(const t of triangles)t.chart=root(t);
  const links=new Map();
  function link(a,b){
    if(!links.has(a.tri.chart))links.set(a.tri.chart,new Map());
    const byTarget=links.get(a.tri.chart);
    if(!byTarget.has(b.tri.chart))byTarget.set(b.tri.chart,[]);
    byTarget.get(b.tri.chart).push([a,b]);
  }
  for(const {l,r,invalid} of seams)if(!invalid){link(l,r);link(r,l);}
  return links;
}
// Unfold the destination across the seam. Corresponding physical endpoints
// coincide even if a chart is mirrored, rotated or at another texel density.
function transform(from,to){
  const e=sub(from.q,from.p),f=sub(to.q,to.p);
  const flip=-Math.sign(cross(e,sub(from.third,from.p))*cross(f,sub(to.third,to.p)));
  return p=>{
    const d=sub(p,from.p),u=dot(d,e)/dot(e,e),v=flip*cross(e,d)/dot(e,e);
    return add(to.p,[u*f[0]-v*f[1],u*f[1]+v*f[0]]);
  };
}
function through(a,b,left,right){
  const into=transform(right,left),back=transform(left,right);
  const c=[a.point,add(a.point,a.outgoing||[0,0]),into(add(b.point,b.incoming||[0,0])),into(b.point)];
  const e=sub(left.q,left.p),side=p=>cross(e,sub(p,left.p));
  if(side(c[0])*side(left.third)<=0||side(c[3])*side(left.third)>=0)return;
  const along=p=>dot(sub(p,left.p),e)/dot(e,e);
  if(c.every(p=>along(p)< -eps)||c.every(p=>along(p)>1+eps))return;
  let lo=0,hi=1;
  for(let i=0;i<36;i++){
    const t=(lo+hi)*.5;
    if(side(split(c,t)[0][3])*side(c[0])>0)lo=t;else hi=t;
  }
  const [first,second]=split(c,(lo+hi)*.5);
  const u=dot(sub(first[3],left.p),e)/dot(e,e);
  if(u< -eps||u>1+eps)return;
  const rightPart=second.map(back);
  const score=norm(sub(first[3],a.point))+norm(sub(rightPart[0],b.point));
  return {parts:[first,rightPart],score,into,back,cut:(lo+hi)*.5};
}
function append(anchors,[p,l,r,q]){
  if(!anchors.length)anchors.push({point:p});
  anchors.at(-1).outgoing=sub(l,p);
  anchors.push({point:q,incoming:sub(r,q)});
}
export function createSeamRouter(triangles,query){
  const links=charts(triangles);
  function locate(p){
    const hits=new Set();
    for(const tri of query(p,p,0))if(clip(nodes(tri),p,p))hits.add(tri.chart);
    if(hits.size!==1)throw Error(hits.size?'落点有多处映射，请移开节点':'请把节点移到有映射的区域');
    return [...hits][0];
  }
  function check(c,chart,pad,depth=0){
    const [a,l,r,b]=c;
    if(Math.max(lineDistance(l,a,b),lineDistance(r,a,b))>1/16384){
      if(depth>=14)throw Error('曲线过于复杂，请缩短方向柄');
      for(const part of split(c,.5))check(part,chart,pad,depth+1);
      return;
    }
    const spans=[];
    for(const tri of query(a,b,pad)){
      const points=nodes(tri),span=clip(points,a,b);
      if(tri.chart===chart){if(span)spans.push(span);}
      else if(span||closeTo(points,a,b,pad))throw Error('描边会碰到其他 UV 岛，请减小线宽或移动节点');
    }
    let end=0;
    for(const span of spans.sort((a,b)=>a[0]-b[0])){
      if(span[0]>end+eps)break;
      end=Math.max(end,span[1]);
    }
    if(end<1-eps)throw Error('曲线超出 UV 岛，请在接缝两侧补点');
  }
  // Pair the crossings in boundary order. A middle chart can contain two
  // disconnected strokes that belong to one filled loop.
  function closeRegions(paths,borders,owner){
    const groups=[],mate=new Map(),regions=[];
    for(let i=0;i<paths.length;i++){
      if(paths[i].closed)continue;
      for(let side=0;side<2;side++){
        const edge=borders[i][side],chart=edge.tri.chart;
        const p=paths[i].anchors.at(side?-1:0).point;
        const onLine=(g,v)=>Math.abs(cross(g.unit,sub(v,g.origin)))<eps;
        let group=groups.find(g=>g.chart===chart&&onLine(g,edge.p)&&onLine(g,edge.q));
        if(!group){
          const e=sub(edge.q,edge.p);
          group={chart,origin:edge.p,unit:mul(e,1/norm(e)),cuts:[]};groups.push(group);
        }
        group.cuts.push({id:2*i+side,p,t:dot(sub(p,group.origin),group.unit)});
      }
    }
    for(const {cuts,chart} of groups){
      if(cuts.length%2)throw Error('接缝转角无法确定填色边界，请分区闭合');
      cuts.sort((a,b)=>a.t-b.t);
      for(let j=0;j<cuts.length;j+=2){
        const a=cuts[j],b=cuts[j+1];
        check([a.p,a.p,b.p,b.p],chart,1/4096);
        mate.set(a.id,b.id);mate.set(b.id,a.id);
      }
    }
    const seen=new Set();
    for(let i=0;i<paths.length;i++){
      if(seen.has(i))continue;
      let id=i*2;
      const anchors=[],chart=borders[i]?.[0]?.tri.chart||owner;
      do{
        const k=id>>1;
        if(seen.has(k))throw Error('填色边界重叠，请分区闭合');
        seen.add(k);
        const list=paths[k].anchors;
        if(id%2)for(const h of list.slice().reverse()){
          anchors.push({point:h.point,...(h.incoming&&{outgoing:h.incoming}),...(h.outgoing&&{incoming:h.outgoing})});
        }else anchors.push(...list);
        if(paths[k].closed)break;
        id=mate.get(id^1);
      }while(id!==i*2);
      if(anchors.length<3||anchors.length>256)throw Error('请将每个填色区域控制在 3 到 256 个节点');
      // Boundary contact was checked above. Test for whole islands enclosed
      // by the loop as well, including tiny charts that no edge touches.
      const poly=[];
      function flatten(c,depth=0){
        const [a,l,r,b]=c;
        if(depth<14&&Math.max(lineDistance(l,a,b),lineDistance(r,a,b))>1/16384){
          for(const part of split(c,.5))flatten(part,depth+1);
        }else poly.push(a);
      }
      anchors.forEach((a,j)=>{
        const b=anchors[(j+1)%anchors.length];
        flatten([a.point,add(a.point,a.outgoing||[0,0]),add(b.point,b.incoming||[0,0]),b.point]);
      });
      const bound=fn=>[0,1].map(j=>poly.reduce((v,p)=>fn(v,p[j]),poly[0][j]));
      const lo=bound(Math.min),hi=bound(Math.max);
      for(const tri of query(lo,hi,0)){
        if(tri.chart===chart)continue;
        const [x,y]=uv(tri,0);
        if(x<lo[0]||x>hi[0]||y<lo[1]||y>hi[1])continue;
        let inside=false,prev=poly.at(-1);
        for(const cur of poly){
          if((cur[1]>y)!==(prev[1]>y)&&x<cur[0]+(prev[0]-cur[0])*(y-cur[1])/(prev[1]-cur[1]))inside=!inside;
          prev=cur;
        }
        if(inside)throw Error('填色将覆盖其他 UV 岛，请调整轮廓');
      }
      regions.push({closed:true,anchors});
    }
    return regions;
  }
  return (path,width,filled=false)=>{
    const borders=[[]];
    const a=path.anchors,n=a.length,owners=a.map(h=>locate(h.point));
    const paths=[{closed:false,anchors:[]}],segments=[];
    const pad=(width*.5+1)/4096;
    for(let i=0;i<n-1+Number(path.closed);i++){
      const j=(i+1)%n,start=a[i],end=a[j],from=owners[i],to=owners[j];
      const candidates=[];
      if(from===to){
        // A cylindrical chart may meet itself on the opposite border.
        const c=[start.point,add(start.point,start.outgoing||[0,0]),add(end.point,end.incoming||[0,0]),end.point];
        candidates.push({parts:[c],score:norm(sub(end.point,start.point))});
      }
      for(const [l,r] of links.get(from)?.get(to)||[]){
        const match=through(start,end,l,r);
        if(match)candidates.push({...match,left:l,right:r});
      }
      let route,error;
      for(const candidate of candidates.sort((a,b)=>a.score-b.score)){
        try{
          check(candidate.parts[0],from,pad);
          if(candidate.parts.length===2)check(candidate.parts[1],to,pad);
          route=candidate;break;
        }catch(e){error??=e;}
      }
      if(!route)throw error||Error('两点间没有可直达的共边，请在相邻 UV 岛上补点');
      segments.push(route);
      append(paths.at(-1).anchors,route.parts[0]);
      if(route.parts.length===2){
        borders.at(-1)[1]=route.left;borders.push([route.right]);
        paths.push({closed:false,anchors:[]});append(paths.at(-1).anchors,route.parts[1]);
      }
    }
    if(paths.length===1)paths[0]=path;
    else if(path.closed){
      borders[0][0]=borders.pop()[0];
      const tail=paths.pop().anchors,head=paths[0].anchors;
      head[0].incoming=tail.pop().incoming;
      head.unshift(...tail);
    }
    if(paths.some(p=>p.anchors.length>256))throw Error('分段节点过多，请分两条路径绘制');
    return {paths,segments,regions:filled&&path.closed?closeRegions(paths,borders,owners[0]):[]};
  };
}
