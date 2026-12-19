import {rows,unpack} from './mesh-glb.mjs';
import {modelTools} from './public/uv-selection-geometry.mjs';

// Inspect raw accessors before loadPart welds the corners or rejects bad faces.
// Merge slots in one coordinate system, never unrelated object instances.
export function inspectObject(bytes,node,issue){
  const file=unpack(bytes),{doc}=file;
  const parts=doc.meshes?.[doc.nodes?.[node]?.mesh]?.primitives;
  if(!Number.isInteger(node)||!parts?.length)throw Error('请选择网格物体');
  const points=[],triangles=[],ranges=[];
  for(const part of parts){
    if((part.mode??4)!==4)throw Error('拓扑检查需要三角网格');
    const base=points.length,positions=rows(file,part.attributes.POSITION,'VEC3');
    ranges.push({vertex:base,face:triangles.length});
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
  const report=modelTools({mode:issue?'inspectDetails':'inspect',points,triangles});
  if(!issue)return report;
  const {elements}=report;
  if(!Object.hasOwn(elements,issue))throw Error('未知拓扑问题');
  const mode=issue==='isolated'?'vertex':['degenerate','duplicate'].includes(issue)?'face':'edge';
  const groups=new Map(),field=mode==='edge'?'vertex':mode;
  for(const row of elements[issue]){
    const indices=mode==='edge'?row:[issue==='duplicate'?row[1]:row];
    const primitive=ranges.findLastIndex(r=>r[field]<=indices[0]);
    if(!groups.has(primitive))groups.set(primitive,[]);
    groups.get(primitive).push(...indices.map(i=>i-ranges[primitive][field]));
  }
  return {node,mode,parts:Array.from(groups,([primitive,selected])=>({primitive,selected}))};
}

// Repair each slot independently. Preserve authored polygons and coincident
// shells with different corner attributes (e.g. decals, two-sided surfaces).
export function cleanTopology(mesh,indexSelection){
  const points=[],triangles=[],ids=[],faces=[];
  for(const [id,face] of mesh.faces){
    if(face.length!==3)continue;
    ids.push(id);faces.push(face);
    triangles.push(face.map(c=>points.push(c.p.toArray())-1));
  }
  if(points.length){
    const {elements}=modelTools({mode:'inspectDetails',points,triangles});
    for(const i of elements.degenerate)mesh.faces.delete(ids[i]);
    for(const [a,b] of elements.duplicate){
      const f=faces[a],g=faces[b],start=g.findIndex(c=>c.p.equals(f[0].p));
      if(start>=0&&f.every((c,i)=>{
        const d=g[(start+i)%3];
        return c.p.equals(d.p)&&c.uv.equals(d.uv)&&(c.n===d.n||c.n?.equals(d.n??{}))&&
          JSON.stringify(c.extra)===JSON.stringify(d.extra);
      }))mesh.faces.delete(ids[b]);
    }
  }
  if(!mesh.faces.size)throw Error('清理会移除整个材质分区，请手动处理');
  // Re-encoding only referenced corners also removes unused accessor rows.
  indexSelection(mesh);
}
