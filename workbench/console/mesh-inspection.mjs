import {rows,unpack} from './mesh-glb.mjs';
import {modelTools} from './public/uv-selection-geometry.mjs';

// Inspect raw accessors before loadPart welds the corners or rejects bad faces.
// Merge slots in one coordinate system, never unrelated object instances.
export function inspectObject(bytes,node,issue){
  const file=unpack(bytes),{doc}=file;
  const parts=doc.meshes?.[doc.nodes?.[node]?.mesh]?.primitives;
  if(!Number.isInteger(node)||!parts?.length)throw Error('请选择网格物体');
  const points=[],triangles=[],ranges=[],tables=new Map();
  const polygons=parts.some(p=>p.extras?.arachneFaceGroups)?[]:undefined;
  for(const part of parts){
    if((part.mode??4)!==4)throw Error('拓扑检查需要三角网格');
    // Render edges need slot-local rows, but selection expands a vertex to
    // all its aliases in every primitive sharing this POSITION accessor.
    const base=points.length,id=part.attributes.POSITION;
    if(!tables.has(id)){
      const positions=rows(file,id,'VEC3'),groups=doc.accessors[id].extras?.arachneVertexGroups;
      tables.set(id,{positions,groups,used:new Uint8Array(positions.length),slots:[]});
    }
    const {positions,groups,used,slots}=tables.get(id);
    slots.push(ranges.length);
    ranges.push({vertex:base,face:triangles.length});
    for(const p of positions)points.push(p);
    const indices=part.indices==null?null:rows(file,part.indices,'SCALAR',true);
    const count=indices?.length??positions.length;
    if(count%3)throw Error('不完整的三角面');
    // Polygon IDs are local to a primitive, even for shared POSITION data.
    const faces=part.extras?.arachneFaceGroups,start=triangles.length;
    if(faces&&(!Array.isArray(faces)||faces.length!==count/3||
      faces.some(i=>!Number.isInteger(i)||i<0||i>=count/3)))throw Error('GLB 建模拓扑标记无效');
    for(let i=0;i<count;i+=3){
      const tri=indices?indices.slice(i,i+3):[i,i+1,i+2];
      if(tri.some(j=>!Number.isInteger(j)||j<0||j>=positions.length))throw Error('网格索引无效');
      for(const j of tri)used[groups?.[j]??j]=1;
      polygons?.push(start+(faces?.[i/3]??i/3));
      triangles.push(tri.map(j=>j+base));
    }
  }
  const report=modelTools({mode:issue?'inspectDetails':'inspect',points,triangles,polygons});
  if((!issue||issue==='isolated')&&report.isolated){
    const parts=[];
    report.isolated=0;
    for(const {positions,groups,used,slots} of tables.values()){
      const selected=[];
      for(let i=0;i<positions.length;i++){
        const vertex=groups?.[i]??i;
        if(used[vertex])continue;
        used[vertex]=1;
        report.isolated++;
        if(issue)selected.push(i);
      }
      if(selected.length)for(const primitive of slots)parts.push({primitive,selected});
    }
    if(issue)return {node,mode:'vertex',parts};
  }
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
