import {isDeepStrictEqual} from 'node:util';
import {accessorRange,unpack} from './mesh-glb.mjs';
import {capacity} from './public/uv-selection-geometry.mjs';

const mismatch=()=>{throw Error('无法核对阵列前后的蒙皮和形态键顶点，已保留原工程');};
const conflict=()=>{throw Error('要移除的阵列副本有独立的蒙皮权重或形态键位移，已保留原工程');};

// The project stores authored rig rows per node, concatenating primitive
// accessors. Copies may instead be concatenated within each material slot.
function layout(file,node,step){
  const {doc,bin}=file,parts=doc.meshes[doc.nodes[node].mesh].primitives;
  const copies=!step||step.disabled||step.display?.render===false?1:step.count;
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
    return {length:part.length,row(i){
      const id=part.ids?part.ids[offset+i]:offset+i;
      if(!Number.isInteger(id)||id<0||id>=part.count)mismatch();
      return part.start+id;
    }};
  }
  return {size,slots,copies,stream};
}

export function arrayBindings(before,after,request,steps,owners){
  const stack=request.stack;
  const index=stack?.action==='duplicate'?stack.index+1:request.index??steps.length-1;
  const step=steps[index];
  if(!stack&&request.move){
    if(owners.includes(unpack(before).doc.nodes[request.operation.node].name))mismatch();
    return;
  }
  if(step?.type!=='array')return;
  const input=unpack(before),output=unpack(after),plans=[];
  for(const [i,current] of steps.entries()){
    if(i!==index&&!(request.index!=null&&step.link&&current.link===step.link))continue;
    const name=input.doc.nodes[current.node].name;
    if(!owners.includes(name))continue;
    const old=request.index==null?null:input.doc.asset.extras?.arachneHardSurface?.steps[i];
    if(old&&old.count===current.count&&!!old.uniqueMaterial===!!current.uniqueMaterial&&
       !!old.disabled===!!current.disabled&&(old.display?.render===false)===(current.display?.render===false))continue;
    if(steps.slice(i+1).some(s=>s.node===current.node||s.nodes?.includes(current.node)||
       s.targets?.some(t=>t.node===current.node)))mismatch();
    plans.push(copyPlan(input,output,current,old,name));
  }
  if(plans.length)return plans;
}

function copyPlan(input,output,step,old,name){
  const a=layout(input,step.node,old),b=layout(output,step.node,step);
  if(a.slots!==b.slots)mismatch();
  // Follow the triangle-corner sequence produced by editMesh. Coincident
  // vertices, UV splits and different instances must never be position-welded.
  const source=new Uint32Array(b.size);
  for(let i=0;i<b.slots;i++)for(let j=0;j<b.copies;j++){
    const src=a.stream(i,j<a.copies?j:0),dst=b.stream(i,j);
    if(src.length!==dst.length)mismatch();
    for(let k=0;k<src.length;k++){
      const from=src.row(k)+1,to=dst.row(k);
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
      const from=first.row(k)+1,to=copy.row(k);
      if(removed[to]&&removed[to]!==from)mismatch();
      removed[to]=from;
    }
  }
  return {name,source,count:a.size,removed};
}

export function applyArrayBindings(clip,{name,source,count,removed}){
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
  let total=0;
  function remap(record,key){
    const old=record?.[key];
    if(!old)return;
    const result={};
    for(const row of Object.keys(old)){
      const value=old[row];
      if(removed?.[row]){
        if(!isDeepStrictEqual(value,old[removed[row]-1]))conflict();
        continue;
      }
      if(!heads[row])mismatch();
      for(let j=dropped?.[row];j;j=next[j-1])if(!Object.hasOwn(old,j-1))conflict();
      for(let j=heads[row];j;j=links[j-1]){
        if(++total>capacity.weights)throw Error('阵列后的蒙皮权重和形态键超出本机工程容量');
        result[j-1]=Array.isArray(value)?value.slice():value;
      }
    }
    record[key]=result;
  }
  for(const b of clip.bones??[])remap(b.object===name?b:b.bindings?.[name],'weights');
  for(const s of clip.shapes??[])if(s.object===name)remap(s,'deltas');
}
