import {transformUVPairs} from './uv-selection-geometry.mjs';

export function uvTopology(layout){
  const points=[],edges=[],faces=[],islands=[],triangles=[],nodes=[];
  for(const part of layout){
    const base=points.length,byEdge=new Map(),byFace=new Map(),byIsland=new Map();
    for(const pair of part.vertices){points.push(pair);nodes.push(part.node);}
    function group(map,items,id){
      if(!map.has(id)){map.set(id,items.length);items.push(new Set());}
      return map.get(id);
    }
    for(let i=0;i<part.corners.length;i+=3){
      const ids=part.corners.slice(i,i+3).map(id=>id+base);
      const face=group(byFace,faces,part.faces?.[i/3]??i/3);
      const island=group(byIsland,islands,part.islands[i/3]);
      triangles.push({ids,face,island});
      for(let j=0;j<3;j++){
        const a=ids[j],b=ids[(j+1)%3];
        faces[face].add(a);islands[island].add(a);
        if(a===b)continue;
        const key=Math.min(a,b)*part.vertices.length+Math.max(a,b);
        const edge=byEdge.get(key);
        if(edge){edge.boundary=false;if(edge.face===face)edge.internal=true;}
        else byEdge.set(key,{ids:[a,b],face,boundary:true});
      }
    }
    for(const edge of byEdge.values())if(!edge.internal)edges.push(edge);
  }
  const groups=[points.map((_,i)=>[i]),edges.map(e=>e.ids),faces.map(set=>[...set]),islands.map(set=>[...set])];
  return {points,nodes,edges,triangles,groups,layout};
}

export function pickUV(mesh,mode,[x,y],radius){
  const {points,triangles,groups}=mesh;
  if(mode>=2){
    for(let i=triangles.length-1;i>=0;i--){
      const {ids,face,island}=triangles[i];
      const [a,b,c]=ids.map(id=>points[id]);
      const side=(p,q)=>(q[0]-p[0])*(y-p[1])-(q[1]-p[1])*(x-p[0]);
      const d=side(a,b),e=side(b,c),f=side(c,a);
      if(Math.abs(d+e+f)>1e-15&&(Math.min(d,e,f)>=0||Math.max(d,e,f)<=0))return mode===2?face:island;
    }
    return -1;
  }
  let best=-1,dist=radius*radius;
  groups[mode].forEach(([i,j],index)=>{
    let [u,v]=points[i];
    if(j!==undefined){
      const dx=points[j][0]-u,dy=points[j][1]-v;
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

export function uvTransform(mesh,selection){
  const ids=[...selection],pairs=new Float64Array(ids.length*2);
  ids.forEach((id,i)=>pairs.set(mesh.points[id],i*2));
  const {center}=uvBounds(mesh.points,ids);
  function preview([dx,dy],angle=0,sx=1,sy=sx,pivot=center){
    const [x,y]=pivot,cos=Math.cos(angle),sin=Math.sin(angle);
    const a=sx*cos,b=sx*sin,c=-sy*sin,d=sy*cos;
    const result=transformUVPairs(pairs,[a,b,c,d,x+dx-a*x-c*y,y+dy-b*x-d*y]);
    let valid=true;
    ids.forEach((id,i)=>{
      const u=result[i*2],v=result[i*2+1];
      if(!(u>=-1e-8&&v>=-1e-8&&u<=1+1e-8&&v<=1+1e-8))valid=false;
      mesh.points[id]=[u,v];
    });
    return valid;
  }
  function changes(){
    const updates=[];
    let base=0;
    for(const {node,primitive,vertices} of mesh.layout){
      const points=[];
      vertices.forEach(([x,y],i)=>{
        const [u,v]=mesh.points[base+i];
        if(Math.abs(u-x)>1e-8||Math.abs(v-y)>1e-8)
          points.push([i,Math.max(0,Math.min(1,u)),Math.max(0,Math.min(1,v))]);
      });
      if(points.length)updates.push({node,primitive,points});
      base+=vertices.length;
    }
    return updates;
  }
  return {preview,changes,center,restore:()=>ids.forEach((id,i)=>{mesh.points[id]=[pairs[2*i],pairs[2*i+1]];})};
}
