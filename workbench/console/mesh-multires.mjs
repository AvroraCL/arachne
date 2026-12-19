import {Vector3} from 'three';
import {combinePrimitives} from './mesh-boolean.mjs';
import {subdivideSlots,editNormals} from './mesh-refinement.mjs';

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
  if(operation.clearLevel||operation.deleteHigher){
    if(!active||last.count!==count)throw Error('雕刻级别已变化');
    if(operation.clearLevel)last.levels[count]=[];
    if(operation.deleteHigher)for(let i=count+1;i<last.levels.length;i++)last.levels[i]=[];
  }else if(vertices||operation.targets){
    const targets=operation.targets??[{primitive:0,vertices,positions}];
    if(!active||last.count!==count||!Array.isArray(targets)||!targets.length||
      targets.some(t=>!Number.isSafeInteger(t.primitive)||t.primitive<0||!Array.isArray(t.vertices)||
        !Array.isArray(t.positions)||!t.vertices.length||t.vertices.length*3!==t.positions.length||
        !t.positions.every(Number.isFinite)))
      throw Error('雕刻级别或笔触已变化');
    last.stroke=targets;
  }else if(active)last.count=count;
  else steps.push({type:'multires',node,primitive:0,count,levels:[[],[],[],[]]});
}

export function applyLevels(parts,op,indexSelection){
  if(!Number.isInteger(op.count)||op.count<0||op.count>3)throw Error('无效雕刻层级');
  for(let level=0;level<=op.count;level++){
    if(level)subdivideSlots(parts,{type:'subdivide',count:1});
    const stroke=level===op.count&&op.stroke;
    if(!stroke&&!op.levels[level].length)continue;
    // Slot-local vertex IDs overlap on the base level. Subdivision already
    // assigns shared IDs on either side of each material seam.
    const maps=!level&&parts.length>1?combinePrimitives(parts).bindings:null;
    const key=(slot,id)=>maps?maps[slot].local.get(id):id;
    const deltas=new Map(op.levels[level]);
    if(stroke){
      for(const {primitive,vertices,positions} of stroke){
        const mesh=parts[primitive];
        if(!mesh)throw Error('笔触材质槽已变化');
        indexSelection(mesh);
        const points=new Map();
        for(const face of mesh.faces.values())for(const c of face)points.set(c.id,c.p);
        vertices.forEach((row,i)=>{
          const id=mesh.renderIds[row],base=points.get(id);
          if(!Number.isSafeInteger(row)||!base)throw Error('未找到笔触顶点');
          deltas.set(key(primitive,id),new Vector3().fromArray(positions,i*3).sub(base).toArray());
        });
      }
      op.levels[level]=[...deltas];
      delete op.stroke;
    }
    const moved=new Map();
    for(const [slot,part] of parts.entries()){
      let dirty=false;
      for(const face of part.faces.values())for(const c of face){
        const id=key(slot,c.id),d=deltas.get(id);
        if(!d)continue;
        if(!moved.has(id))moved.set(id,new Vector3().fromArray(d).add(c.p));
        c.p=moved.get(id);dirty=true;
      }
      if(dirty)editNormals(part,{});
    }
    if(moved.size!==deltas.size)throw Error('细分拓扑已变化，无法恢复笔触');
  }
}
