import {rows,unpack} from './mesh-glb.mjs';
import {modelTools} from './public/uv-selection-geometry.mjs';

// Inspect raw accessors before loadPart welds the corners or rejects bad faces.
// Merge slots in one coordinate system, never unrelated object instances.
export function inspectObject(bytes,node){
  const file=unpack(bytes),{doc}=file;
  const parts=doc.meshes?.[doc.nodes?.[node]?.mesh]?.primitives;
  if(!Number.isInteger(node)||!parts?.length)throw Error('请选择网格物体');
  const points=[],triangles=[];
  for(const part of parts){
    if((part.mode??4)!==4)throw Error('拓扑检查需要三角网格');
    const base=points.length,positions=rows(file,part.attributes.POSITION,'VEC3');
    for(const p of positions)points.push(p);
    const indices=part.indices==null?null:rows(file,part.indices,'SCALAR',true);
    const count=indices?.length??positions.length;
    if(count%3)throw Error('不完整的三角面');
    for(let i=0;i<count;i+=3){
      const tri=indices?indices.slice(i,i+3):[i,i+1,i+2];
      if(tri.some(j=>!Number.isInteger(j)||j<0||j>=positions.length))throw Error('网格索引无效');
      triangles.push(tri.map(j=>j+base));
    }
  }
  return modelTools({mode:'inspect',points,triangles});
}
