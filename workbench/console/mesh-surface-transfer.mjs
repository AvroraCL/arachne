// Keep this in the mesh worker alongside the existing shrinkwrap BVH. A
// primitive owns its own corner data, even where materials share positions.
import {BufferGeometry,Float32BufferAttribute,Triangle,Vector3} from 'three';
import {MeshBVH} from 'three-mesh-bvh';
import {triangles} from './mesh-glb.mjs';
import {blendData} from './mesh-corner-data.mjs';

export function projector(positions,indices){
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute(positions,3));
  if(indices)geometry.setIndex(Array.from(indices));
  const tree=new MeshBVH(geometry,{indirect:true});
  const tri=new Triangle(),weights=new Vector3(),hit={point:new Vector3()};
  const read=(i,p)=>p.fromBufferAttribute(geometry.attributes.position,i);
  return p=>{
    if(!tree.closestPointToPoint(p,hit))throw Error('无法定位原网格表面');
    const first=3*hit.faceIndex;
    const ids=[first,first+1,first+2].map(i=>indices?.[i]??i);
    read(ids[0],tri.a);read(ids[1],tri.b);read(ids[2],tri.c);
    if(!tri.getBarycoord(hit.point,weights))throw Error('原网格含退化面，无法传递绑定');
    const w=weights.toArray().map(v=>Math.max(0,v)),sum=w[0]+w[1]+w[2];
    if(!(sum>0&&Number.isFinite(sum)))throw Error('表面插值无效');
    return {ids,weights:w.map(v=>v/sum)};
  };
}

// Snapshot before a boolean destroys its operands. Capture only attributed
// slots. Keep an exact corner when the solver returns the same position/UV.
export function transferChannels(mesh){
  if(!mesh.channelNames?.length)return;
  const data=[],positions=[],exact=new Map();
  const key=c=>[Math.fround(c.p.x),Math.fround(c.p.y),Math.fround(c.p.z),Math.fround(c.uv.x),Math.fround(c.uv.y)].join(',');
  for(const face of mesh.faces.values())for(const tri of triangles(face))for(const i of tri){
    const c=face[i];
    if(!c.extra)throw Error('原网格顶点属性不完整');
    positions.push(c.p.x,c.p.y,c.p.z);data.push(c.extra);
    exact.set(key(c),c.extra);
  }
  let project;
  return result=>{
    for(const face of result.faces.values())for(const c of face){
      if(c.extra)continue;
      c.extra=exact.get(key(c));
      if(c.extra)continue;
      project??=projector(positions);
      const {ids,weights}=project(c.p);
      c.extra=blendData(ids.map(i=>data[i]),weights);
    }
  };
}
