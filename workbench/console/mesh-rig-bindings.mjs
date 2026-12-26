import {Matrix4} from 'three';
import {isDeepStrictEqual} from 'node:util';
import {accessorRange,unpack,triangles} from './mesh-glb.mjs';
import {capacity} from './public/uv-selection-geometry.mjs';

const mismatch=()=>{throw Error('无法核对编辑前后的蒙皮和形态键顶点，已保留原工程');};
const conflict=()=>{throw Error('要移除的副本有独立的蒙皮权重或形态键位移，已保留原工程');};

// The project stores authored rig rows per node, concatenating primitive
// accessors. Copies may instead be concatenated within each material slot.
function layout(file,node,step,first=0,limit){
  const {doc,bin}=file;
  const parts=doc.meshes[doc.nodes[node].mesh].primitives.slice(first,limit);
  const copies=!step||step.disabled||step.display?.render===false?1:
    step.type==='mirror'?2:step.type==='array'?step.count:1;
  const split=step?.uniqueMaterial&&copies>1;
  const slots=split?parts.length/copies:parts.length;
  if(!Number.isInteger(slots)||!slots||!Number.isInteger(copies)||copies<1)mismatch();
  let size=0;
  const streams=parts.map(p=>{
    const count=doc.accessors[p.attributes.POSITION].count,start=size;
    size+=count;
    const ids=p.indices==null?null:accessorRange(doc,p.indices,'SCALAR',bin.length).flatValues(bin);
    const length=(ids?.length??count)/(split?1:copies);
    if(!Number.isInteger(length)||length%3)mismatch();
    // Rebuilding interleaved polygon groups can reorder the source triangles.
    const groups=p.extras?.arachneFaceGroups;
    if(groups?.some((g,i)=>i&&g<groups[i-1]))mismatch();
    return {start,count,ids,length};
  });
  function stream(slot,copy){
    const part=streams[!split||!copy?slot:slots+slot*(copies-1)+copy-1];
    const offset=split?0:part.length*copy;
    return {start:part.start,length:part.length,row(i){
      const id=part.ids?part.ids[offset+i]:offset+i;
      if(!Number.isInteger(id)||id<0||id>=part.count)mismatch();
      return part.start+id;
    }};
  }
  return {size,slots,copies,stream};
}

// Read the actual edge fractions used by the clipper. Recomputing cuts
// from serialized float positions could change which side a vertex is on.
export function traceClipping(bytes,node,owners){
  const file=unpack(bytes);
  if(!owners.includes(file.doc.nodes[node]?.name))return;
  const original=layout(file,node),slots=[];
  return {original,slots,begin(mesh,slot){
    const stream=original.stream(slot,0);
    let k=0;
    for(const face of mesh.faces.values())for(const tri of triangles(face))for(const i of tri){
      const row=stream.row(k++)+1;
      if(face[i].rigRow&&face[i].rigRow!==row)mismatch();
      face[i].rigRow=row;
    }
    if(k!==stream.length)mismatch();
    return (cut,a,b,t)=>{
      cut.rigRow=a.rigRow;
      cut.rigEdge={second:b.rigRow,t};
    };
  },finish(mesh,slot){
    const cuts=new Map();
    let count=0;
    for(const f of mesh.faces.values())count+=f.length;
    const rows=new Uint32Array(count);
    let i=0;
    for(const f of mesh.faces.values())for(const c of f){
      if(c.rigEdge)cuts.set(i,c.rigEdge);
      rows[i++]=c.rigRow;
    }
    for(const f of mesh.faces.values())for(const c of f){delete c.rigRow;delete c.rigEdge;}
    slots[slot]={rows,cuts};
  }};
}

export function rigBindings(before,after,request,steps,owners,frames,trace){
  if(frames&&request.index==null&&!request.stack){
    const input=unpack(before),output=unpack(after),plans=[];
    if(frames.type==='joinObjects'){
      const {node,changes}=frames;
      const members=[{node},...changes].map(c=>({...c,name:input.doc.nodes[c.node].name}));
      if(!members.some(c=>owners.includes(c.name)))return;
      if(new Set(members.map(c=>c.name)).size!==members.length)mismatch();
      let slot=0,start=0;
      for(const member of members){
        const {name,geometry}=member;
        const count=input.doc.meshes[input.doc.nodes[member.node].mesh].primitives.length;
        const target=layout(output,node,null,slot,slot+count);
        if(geometry&&owners.includes(name))plans.push(copyPlan(input,output,member,null,name,null,target));
        member.start=start;member.size=target.size;
        start+=target.size;slot+=count;
      }
      if(slot!==output.doc.meshes[output.doc.nodes[node].mesh].primitives.length)mismatch();
      return [...plans,{join:members}];
    }
    for(const change of frames){
      const name=input.doc.nodes[change.node].name;
      if(owners.includes(name))plans.push(copyPlan(input,output,change,null,name));
    }
    if(plans.length)return plans;
    return;
  }
  const stack=request.stack;
  const index=stack?.action==='duplicate'?stack.index+1:request.index??steps.length-1;
  const step=steps[index];
  if(!stack&&request.move){
    if(owners.includes(unpack(before).doc.nodes[request.operation.node].name))mismatch();
    return;
  }
  if(!['array','mirror'].includes(step?.type))return;
  const input=unpack(before),output=unpack(after),plans=[];
  for(const [i,current] of steps.entries()){
    if(i!==index&&!(request.index!=null&&step.link&&current.link===step.link))continue;
    const name=input.doc.nodes[current.node].name;
    if(!owners.includes(name))continue;
    const old=request.index==null?null:input.doc.asset.extras?.arachneHardSurface?.steps[i];
    if((current.clip||old?.clip)&&!trace){
      if(old?.clip&&current.clip&&old.axis===current.axis&&old.mm===current.mm&&old.flip===current.flip&&
         !!old.disabled===!!current.disabled&&(old.display?.render===false)===(current.display?.render===false)&&
         !!old.uniqueMaterial===!!current.uniqueMaterial)continue;
      mismatch();
    }
    if(old&&(step.type==='array'||old.axis===current.axis)&&old.count===current.count&&!!old.uniqueMaterial===!!current.uniqueMaterial&&
       !!old.disabled===!!current.disabled&&(old.display?.render===false)===(current.display?.render===false))continue;
    if(steps.slice(i+1).some(s=>s.node===current.node||s.nodes?.includes(current.node)||
       s.targets?.some(t=>t.node===current.node)))mismatch();
    plans.push(copyPlan(input,output,current,old,name,trace));
  }
  if(plans.length)return plans;
}

function copyPlan(input,output,step,old,name,trace,target){
  const a=trace?.original??layout(input,step.node,old),b=target??layout(output,step.node,step);
  if(a.slots!==b.slots)mismatch();
  // Follow the triangle-corner sequence produced by editMesh. Coincident
  // vertices, UV splits and different instances must never be position-welded.
  const source=new Uint32Array(b.size),matrix=step.geometry;
  const mirrored=step.type==='mirror',reflected=matrix&&new Matrix4().fromArray(matrix).determinant()<0;
  const copyRows=mirrored&&b.copies>1?new Uint8Array(b.size):undefined;
  const oldAxis=mirrored&&a.copies>1?'XYZ'.indexOf(old.axis):-1;
  const axis=mirrored?'XYZ'.indexOf(step.axis):-1;
  const reverse=k=>k+2-2*(k%3);
  const cuts=trace?new Map():undefined;
  for(let i=0;i<b.slots;i++)for(let j=0;j<b.copies;j++){
    if(trace){
      const src=b.stream(i,0),dst=b.stream(i,j),part=trace.slots[i];
      if(!part||src.length!==dst.length)mismatch();
      for(let k=0;k<src.length;k++){
        const from=src.row(j?reverse(k):k)-src.start,to=dst.row(k);
        source[to]=part.rows[from];
        if(j)copyRows[to]=1;
        if(part.cuts.has(from))cuts.set(to,part.cuts.get(from));
      }
      continue;
    }
    const src=a.stream(i,j<a.copies?j:0),dst=b.stream(i,j);
    if(src.length!==dst.length)mismatch();
    for(let k=0;k<src.length;k++){
      const flip=reflected||mirrored&&j>=a.copies;
      const from=src.row(flip?reverse(k):k)+1,to=dst.row(k);
      if(copyRows&&j)copyRows[to]=1;
      if(source[to]&&source[to]!==from)mismatch();
      source[to]=from;
    }
  }
  if(source.includes(0))mismatch();
  // A shorter array may discard redundant copies, but a removed copy could
  // have independently painted weights. Retain its matching source to check.
  const removed=a.copies>b.copies?new Uint32Array(a.size):undefined;
  if(removed)for(let i=0;i<a.slots;i++)for(let j=b.copies;j<a.copies;j++){
    const first=a.stream(i,0),copy=a.stream(i,j);
    if(first.length!==copy.length)mismatch();
    for(let k=0;k<first.length;k++){
      const from=first.row(mirrored?reverse(k):k)+1,to=copy.row(k);
      if(removed[to]&&removed[to]!==from)mismatch();
      removed[to]=from;
    }
  }
  return {name,source,count:a.size,cuts,removed,matrix,copyRows,axis,oldAxis};
}

export function applyRigBindings(clip,plan){
  if(plan.join)return joinBindings(clip,plan.join);
  const {name,source,count,cuts,removed,matrix,copyRows,axis,oldAxis}=plan;
  // Shape displacements are vectors in the mesh's local frame, never points.
  function transform(delta,copy){
    if(matrix)return [0,1,2].map(i=>matrix[i]*delta[0]+matrix[4+i]*delta[1]+matrix[8+i]*delta[2]);
    const out=delta.slice();
    if(copy){
      if(oldAxis>=0)out[oldAxis]*=-1;
      if(axis>=0)out[axis]*=-1;
    }
    return out;
  }
  // Reverse the map once so sparse skins do not scan every vertex per bone.
  const heads=new Uint32Array(count),links=new Uint32Array(source.length);
  for(let i=0;i<source.length;i++){
    const row=source[i]-1;
    links[i]=heads[row];heads[row]=i+1;
  }
  const dropped=removed&&new Uint32Array(count),next=removed&&new Uint32Array(count);
  if(removed)for(let i=0;i<removed.length;i++)if(removed[i]){
    const from=removed[i]-1;
    if(heads[i]||!heads[from])mismatch();
    next[i]=dropped[from];dropped[from]=i+1;
  }
  const other=new Map();
  if(cuts)for(const [to,{second}] of cuts){
    if(!other.has(second-1))other.set(second-1,[]);
    other.get(second-1).push(to);
  }
  let total=0;
  function remap(record,key){
    const old=record?.[key];
    if(!old)return;
    const result={};
    function assign(to,value){
      checkRows(++total);
      const edge=cuts?.get(to);
      if(edge){
        const fallback=key==='weights'?record.weight??0:[0,0,0];
        const a=old[source[to]-1]??fallback,b=old[edge.second-1]??fallback;
        const blend=(x,y)=>x+(y-x)*edge.t;
        value=Array.isArray(a)?a.map((x,i)=>blend(x,b[i])):blend(a,b);
      }
      result[to]=Array.isArray(value)?transform(value,copyRows?.[to]):value;
    }
    for(const row of Object.keys(old)){
      const value=old[row];
      if(removed?.[row]){
        const base=old[removed[row]-1];
        if(oldAxis>=0&&Array.isArray(base)){
          if(value.some((v,i)=>v!==(i===oldAxis?-base[i]:base[i])))conflict();
        }else if(!isDeepStrictEqual(value,base))conflict();
        continue;
      }
      if(!heads[row]&&!cuts)mismatch();
      if(cuts)for(const to of other.get(+row)??[])if(!Object.hasOwn(old,source[to]-1))assign(to);
      for(let j=dropped?.[row];j;j=next[j-1])if(!Object.hasOwn(old,j-1))conflict();
      for(let j=heads[row];j;j=links[j-1])assign(j-1,value);
    }
    record[key]=result;
  }
  for(const b of clip.bones??[])remap(b.object===name?b:b.bindings?.[name],'weights');
  for(const s of clip.shapes??[])if(s.object===name)remap(s,'deltas');
}

function checkRows(total){
  if(total>capacity.weights)throw Error('编辑后的蒙皮权重和形态键超出本机工程容量');
}

// Each transformed member is already in the destination's local coordinates.
// Joining keeps every shape ID and track independent, even for matching names.
function joinBindings(clip,members){
  const active=members[0].name,byName=new Map(members.map(m=>[m.name,m]));
  const affected=target=>byName.has(target);
  const object=t=>t.kind==='object'&&(affected(t.target)||affected(t.parent));
  if(clip.tracks?.some(object)||clip.actions?.some(a=>object(a.track))||clip.strips?.some(a=>object(a.action))||
     clip.drivers?.some(d=>object(d)||d.sourceKind==='object'&&affected(d.source)))
    throw Error('所选物体包含独立的物体动画，合并后无法保留各自的运动，已保留原工程');
  let total=0;
  function append(target,rows,member){
    for(const key of Object.keys(rows??{})){
      if(+key>=member.size)mismatch();
      checkRows(++total);
      target[member.start+Number(key)]=rows[key];
    }
  }
  for(const b of clip.bones??[]){
    const sources=members.map(m=>m.name===b.object?b:Object.hasOwn(b.bindings??{},m.name)?b.bindings[m.name]:null);
    if(!sources.some(Boolean))continue;
    // Preserve a shared default. Otherwise expand only nonzero defaults on
    // the owning segment so a bone never leaks into a formerly static mesh.
    const weight=sources.every(s=>s?.weight===sources[0]?.weight)?sources[0].weight:0;
    const weights={};
    for(const [i,skin] of sources.entries()){
      if(!skin)continue;
      const member=members[i];
      if(skin.weight!==weight){
        checkRows(total+=member.size);
        for(let j=0;j<member.size;j++)weights[member.start+j]=skin.weights?.[j]??skin.weight;
      }else append(weights,skin.weights,member);
      if(b.bindings)delete b.bindings[member.name];
    }
    if(affected(b.object))Object.assign(b,{object:active,weight,weights});
    else Object.defineProperty(b.bindings,active,{value:{weight,weights},writable:true,enumerable:true,configurable:true});
  }
  for(const s of clip.shapes??[]){
    const member=byName.get(s.object);
    if(!member)continue;
    const deltas={};
    append(deltas,s.deltas,member);
    s.object=active;s.deltas=deltas;
  }
}
