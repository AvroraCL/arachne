import {BufferGeometry,Float32BufferAttribute,Triangle,Vector3} from 'three';
import {MeshBVH} from 'three-mesh-bvh';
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
