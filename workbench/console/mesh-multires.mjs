import {Vector3} from 'three';
import {surfaceGeometry,editNormals} from './mesh-refinement.mjs';

// One terminal operation owns sparse displacements at each resolution.
// A coarser edit is subdivided before reapplying finer detail.
export function updateLevels(steps,operation,frames,baked){
  const {node,count,vertices,positions}=operation;
  const last=steps.at(-1);
  const active=last?.type==='multires'&&last.node===node&&!last.finished;
  if(operation.finish===true){
    if(!active)throw Error('当前物体没有活动分级');
    last.finished=true;return;
  }
  if(!Number.isSafeInteger(node)||node<0||!Number.isInteger(count)||count<0||count>3)
    throw Error('雕刻级别应在 0 至 3 之间');
  if(active&&(baked||frames.some(f=>f.at===steps.length&&f.changes.some(c=>c.node===node&&!c.matrix))))
    throw Error('分级雕刻后已有其他编辑，请先撤销后再切级');
  if(vertices){
    if(!active||last.count!==count||!Array.isArray(vertices)||!Array.isArray(positions)||
      !vertices.length||vertices.length*3!==positions.length||!positions.every(Number.isFinite))
      throw Error('雕刻级别或笔触已变化');
    last.stroke={vertices,positions};
  }else if(active)last.count=count;
  else steps.push({type:'multires',node,primitive:0,count,levels:[[],[],[],[]]});
}

export function applyLevels(mesh,op,indexSelection){
  if(!Number.isInteger(op.count)||op.count<0||op.count>3)throw Error('无效雕刻层级');
  for(let level=0;level<=op.count;level++){
    if(level)surfaceGeometry(mesh,{type:'subdivide',count:1});
    const stroke=level===op.count&&op.stroke;
    if(!stroke&&!op.levels[level].length)continue;
    const deltas=new Map(op.levels[level]);
    if(stroke){
      indexSelection(mesh);
      const {vertices,positions}=stroke,points=new Map();
      for(const face of mesh.faces.values())for(const c of face)points.set(c.id,c.p);
      vertices.forEach((row,i)=>{
        const id=mesh.renderIds[row],base=points.get(id);
        if(!Number.isSafeInteger(row)||!base)throw Error('未找到笔触顶点');
        deltas.set(id,new Vector3().fromArray(positions,i*3).sub(base).toArray());
      });
      op.levels[level]=[...deltas];
      delete op.stroke;
    }
    const moved=new Map();
    for(const face of mesh.faces.values())for(const c of face){
      const d=deltas.get(c.id);
      if(!d)continue;
      if(!moved.has(c.id))moved.set(c.id,new Vector3().fromArray(d).add(c.p));
      c.p=moved.get(c.id);
    }
    if(moved.size!==deltas.size)throw Error('细分拓扑已变化，无法恢复笔触');
    editNormals(mesh,{});
  }
}
