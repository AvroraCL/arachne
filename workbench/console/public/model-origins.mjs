import {Matrix4,Vector3} from 'three';
import {modelOriginGroups,modelOriginDeltas} from './uv-selection-geometry.mjs';

// Dense picks revisit both endpoints of every edge. Keep their lookup
// within 16 bytes per pick and reserve zero for a missing local row.
function originRows(count,picks){
  if(count>4*picks)return new Map();
  const rows=new Uint32Array(count);
  return {
    set(index,id){rows[index]=id+1;},
    get(index){const row=rows[index];if(row)return row-1;},
  };
}

// A UV seam can duplicate a selected vertex in several material primitives.
// Only join selected elements, never disconnected shells that happen to touch.
export function splitOrigins(targets,entries,meshes,topology,ownerOf,welded){
  const owners=new Map(),lookup=new Map(),links=[];
  let count=0;
  for(const target of targets){
    const mesh=meshes[target.mesh],owner=ownerOf(mesh);
    if(!owners.has(owner))owners.set(owner,new Map());
    const aliases=owners.get(owner),sources=topology(mesh)?.vertices;
    const ids=originRows(mesh.geometry.attributes.position.count,target.vertices.length);
    lookup.set(mesh,ids);
    for(const index of target.vertices){
      const id=sources?.[index];
      const key=id>=0?id:mesh.id+':'+welded(mesh)[index];
      if(!aliases.has(key))aliases.set(key,count++);
      ids.set(index,aliases.get(key));
    }
  }
  const points=new Uint8Array(count);
  let pointCount=0;
  for(const {mesh,indices} of entries){
    const ids=lookup.get(mesh);
    if(!ids)continue;
    const a=ids.get(indices[0]);
    if(a==null)continue;
    if(indices.length===1){
      if(!points[a])pointCount++;
      points[a]=1;
      continue;
    }
    for(let i=1;i<indices.length;i++){
      const b=ids.get(indices[i]);
      if(b!=null&&a!==b)links.push(a,b);
    }
  }
  // Both endpoint picks can live on a surface even when the joining edge
  // exists only in the wire primitive. Inspect every alias of the picked IDs.
  if(pointCount>1)for(const [mesh,ids] of lookup){
    const edges=topology(mesh)?.edgeIndices;
    for(let i=0;i<(edges?.length??0);i+=2){
      const a=ids.get(edges[i]);
      if(a==null||!points[a])continue;
      const b=ids.get(edges[i+1]);
      if(b!=null&&points[b])links.push(a,b);
    }
  }
  const groups=modelOriginGroups(count,links),centers=new Map(),seen=points.fill(0),sample=new Vector3();
  const result=[];
  for(const target of targets){
    const mesh=meshes[target.mesh],ids=lookup.get(mesh),parts=new Map();
    for(const index of target.vertices){
      const vertex=ids.get(index),group=groups[vertex];
      if(!parts.has(group))parts.set(group,[]);
      parts.get(group).push(index);
      if(seen[vertex])continue;
      seen[vertex]=1;
      if(!centers.has(group))centers.set(group,{sum:new Vector3(),n:0});
      const row=centers.get(group);
      row.sum.add(sample.fromBufferAttribute(mesh.geometry.attributes.position,index).applyMatrix4(mesh.matrixWorld));row.n++;
    }
    for(const [group,vertices] of parts)result.push({mesh:target.mesh,vertices,origin:centers.get(group).sum});
  }
  for(const {sum,n} of centers.values())sum.divideScalar(n);
  return result;
}

// Shift both frames once. The standard batched Rust preview can then apply
// a single delta to all groups, without additional per-frame matrix uploads.
export function prepareOrigins(entries,origins,center){
  return entries.map((entry,i)=>{
    const offset=origins[i].clone().sub(center);
    const shift=new Matrix4().makeTranslation(-offset.x,-offset.y,-offset.z);
    entry.basis=shift.clone().multiply(entry.basis??new Matrix4());
    entry.world=shift.multiply(entry.world);
    return offset;
  });
}

export function originSteps(targets,delta,offsets){
  const matrices=modelOriginDeltas(delta,offsets);
  return targets.map((target,i)=>({targets:[target],matrix:Array.from(matrices.subarray(i*16,i*16+16))}));
}
