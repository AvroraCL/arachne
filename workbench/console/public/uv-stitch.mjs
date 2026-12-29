import {insideTile} from './uv-tile-paint.mjs';
import {validUVVertex,udimAt} from './texture-layout.mjs';
import {findUVStitches,stitchUV} from './uv-selection-geometry.mjs';
import {uvSeamPartners} from './uv-topology.mjs';

// Pair by source edge identity before comparing any coordinates. Do not
// guess the partner from a nearby UV, even for apparently identical shells.
export function stitchUVIsland(mesh,edge,size,{pins=mesh.pins,keepPaint=false,tile}={}){
  const peer=uvSeamPartners(mesh).get(edge);
  if(peer==null)throw Error('请选择两座 UV 岛之间的一条配对接缝');
  const target=mesh.edges[edge],source=mesh.edges[peer],island=source.island;
  if(island===target.island)throw Error('同一座岛的开口无法通过整岛变换缝合');
  if(tile&&[target,source].some(edge=>chartTile(mesh,mesh.groups[3][edge.island])!==tile))
    throw Error('保持独立贴图时，两座岛需在同一瓦片内');
  if(pins?.size&&mesh.groups[3][island].some(i=>pins.has(i)))throw Error('移动岛上有固定点，请交换方向或先取消固定');
  const moving=[],triangles=mesh.triangles.map((t,i)=>{
    if(t.island===island)moving.push(i);
    return t.ids;
  });
  const {points,scale,angle}=stitchUV({points:mesh.points,triangles,moving,source:source.ids,target:target.ids},size);
  const next=new Map();
  let tiled=false;
  for(const [i,u,v] of points){
    if(tile&&!insideTile(tile,u,v))throw Error('缝合后超出瓦片 '+tile+'，请交换固定侧');
    if(keepPaint&&!validUVVertex(...mesh.points[i],false))throw Error('保持涂装时，原始岛需位于 0–1 范围内');
    if(!validUVVertex(u,v,!keepPaint))throw Error(keepPaint?'保持涂装时，缝合后需位于 0–1 范围内':'缝合后超出 UDIM 贴图范围');
    if(!validUVVertex(u,v,false))tiled=true;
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
      return {target,source,changes,next,scale,angle,tiled};
    }
    base+=part.vertices.length;offset+=part.islands.length;
  }
  throw Error('找不到接缝所在的 UV 岛');
}

// Only offer directions that can move a whole unpinned island. The two
// directions generally have different fit, overlap and texture bounds.
export function chartTile(mesh,ids){
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for(const id of ids){
    const [u,v]=mesh.points[id];
    left=Math.min(left,u);right=Math.max(right,u);
    top=Math.min(top,v);bottom=Math.max(bottom,v);
  }
  const u=Math.floor((left+right)/2),v=Math.ceil((top+bottom)/2);
  if(left<u||right>u+1||top<v-1||bottom>v)return;
  return udimAt(u+.5,v-.5)?.number;
}

export function stitchCandidates(mesh,size,{pins=mesh.pins,keepPaint=false,independent=[],owners}={}){
  const edges=[],protectedIslands=new Set(),enabled=new Set(independent);
  const tiles=mesh.groups[3].map((ids,i)=>{
    if(pins?.size&&ids.some(id=>pins.has(id)))protectedIslands.add(i);
    return chartTile(mesh,ids);
  });
  for(const [id,peer] of uvSeamPartners(mesh)){
    const target=mesh.edges[id],source=mesh.edges[peer],tile=tiles[target.island];
    // Restrict candidates before the bounded search. Other owners remain
    // in the obstacle triangles, even if none of their edges are eligible.
    if(owners&&!owners.has(mesh.nodes[target.ids[0]]))continue;
    if(!tile||tile!==tiles[source.island]||keepPaint&&tile!==1001&&!enabled.has(tile))continue;
    if(source.island===target.island||protectedIslands.has(source.island))continue;
    edges.push([id,source.island,...source.ids,...target.ids,tile]);
  }
  if(!edges.length)return {hits:[],complete:true};
  const triangles=mesh.triangles.map(t=>t.ids),islands=mesh.triangles.map(t=>t.island);
  return findUVStitches({edges,points:mesh.points,triangles,islands},size);
}
