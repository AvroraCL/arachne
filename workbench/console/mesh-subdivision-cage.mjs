import {patchVertices} from './mesh-buffer-edit.mjs';
import {triangles} from './mesh-glb.mjs';

// Enumerate logical input vertices, including each UV split only once.
// Use this same ordering both for handles and for replaying sparse edits.
export function subdivisionInput(mesh,step,inspect){
  const ids=new Map(),rows=[];
  for(const face of mesh.faces.values())for(const c of face)if(!ids.has(c.id)){
    ids.set(c.id,rows.length);rows.push(c.id);
  }
  if(step.cageMoves)patchVertices({faces:mesh.faces,renderIds:rows},step.cageMoves);
  if(!inspect)return;
  const positions=new Float32Array(rows.length*3),corners=[];
  for(const face of mesh.faces.values()){
    for(const c of face)c.p.toArray(positions,ids.get(c.id)*3);
    for(const tri of triangles(face))for(const i of tri)corners.push(ids.get(face[i].id));
  }
  return {encoding:'binary32',positions,indices:Uint32Array.from(corners),
    normals:new Float32Array(positions.length),uvs:new Float32Array(rows.length*2),affected:new Uint32Array()};
}

export function moveCage(steps,op,frames,baked){
  const last=steps.at(-1);
  if(last?.type!=='subdivide'||last.node!==op.node||last.disabled||last.display?.cage===false||
     last.display?.edit===false||last.display?.render===false||baked||
     frames.some(f=>f.at===steps.length&&f.changes.some(c=>c.node===op.node&&!c.matrix)))
    throw Error('请使用末级细分控制笼，先撤销细分后的顶点或 UV 修改');
  const moves=new Map(last.cageMoves);
  moves.set(op.row,op.position);
  last.cageMoves=[...moves]; // validated against the actual cage by patchVertices
}
