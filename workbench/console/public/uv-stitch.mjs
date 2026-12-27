import {validUVVertex} from './texture-layout.mjs';
import {stitchUV} from './uv-selection-geometry.mjs';
import {uvSeamPartners} from './uv-topology.mjs';

// Pair by source edge identity before comparing any coordinates. Do not
// guess the partner from a nearby UV, even for apparently identical shells.
export function stitchUVIsland(mesh,edge,size,{pins=mesh.pins,keepPaint=false}={}){
  const peer=uvSeamPartners(mesh).get(edge);
  if(peer==null)throw Error('请选择两座 UV 岛之间的一条配对接缝');
  const target=mesh.edges[edge],source=mesh.edges[peer],island=source.island;
  if(island===target.island)throw Error('同一座岛的开口无法通过整岛变换缝合');
  if(pins?.size&&mesh.groups[3][island].some(i=>pins.has(i)))throw Error('移动岛上有固定点，请交换方向或先取消固定');
  const moving=[],triangles=mesh.triangles.map((t,i)=>{
    if(t.island===island)moving.push(i);
    return t.ids;
  });
  const {points,scale,angle}=stitchUV({points:mesh.points,triangles,moving,source:source.ids,target:target.ids},size);
  const next=new Map();
  for(const [i,u,v] of points){
    if(keepPaint&&!validUVVertex(...mesh.points[i],false))throw Error('保持涂装时，原始岛需位于 0–1 范围内');
    if(!validUVVertex(u,v,!keepPaint))throw Error(keepPaint?'保持涂装时，缝合后需位于 0–1 范围内':'缝合后超出 UDIM 贴图范围');
    next.set(i,[u,v]);
  }
  let base=0,offset=0;
  for(const part of mesh.layout){
    if(moving[0]<offset+part.islands.length){
      const chart=part.islands[moving[0]-offset],patch=[];
      for(const [id,[u,v]] of next){
        const [x,y]=mesh.points[id];
        if(u!==x||v!==y)patch.push([id-base,u,v]);
      }
      if(!patch.length)throw Error('两个端点已重合，不需要缝合');
      // Scope by source island, preserving a separate row for neighboring
      // charts that merely touch a moving corner.
      const changes=[{node:part.node,primitive:part.primitive,points:patch,islands:[chart]}];
      return {target,source,changes,next,scale,angle};
    }
    base+=part.vertices.length;offset+=part.islands.length;
  }
  throw Error('找不到接缝所在的 UV 岛');
}
