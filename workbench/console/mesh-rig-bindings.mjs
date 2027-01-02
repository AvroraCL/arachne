import {reversedShellFaces,copiedRigRow} from './mesh-corner-data.mjs';
import {refineRigRows} from './mesh-rig-subdivision.mjs';
import {projector} from './mesh-surface-transfer.mjs';
import {Matrix4,Vector3} from 'three';
import {isDeepStrictEqual} from 'node:util';
import {accessorRange,rows,unpack,triangles} from './mesh-glb.mjs';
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
    return {start,count,ids,length,groups,weld:doc.accessors[p.attributes.POSITION].extras?.arachneVertexGroups};
  });
  function stream(slot,copy){
    const part=streams[!split||!copy?slot:slots+slot*(copies-1)+copy-1];
    const offset=split?0:part.length*copy;
    return {start:part.start,count:part.count,length:part.length,groups:part.groups,weld:part.weld,row(i){
      const id=part.ids?part.ids[offset+i]:offset+i;
      if(!Number.isInteger(id)||id<0||id>=part.count)mismatch();
      return part.start+id;
    }};
  }
  // Face assignments share full accessor tables. The next topology edit
  // drops unreferenced aliases. Only discard a redundant rig row when its
  // sibling still owns the exact same weight and shape data (checked below).
  function aliases(source){
    const fragments=file.materialFragments?.get(node);
    if(!fragments||copies!==1)return;
    const groups=new Map();
    for(const [slot,base] of fragments){
      if(!parts[slot]||!parts[base]||parts[slot].attributes.POSITION!==parts[base].attributes.POSITION)continue;
      if(!groups.has(base))groups.set(base,[streams[base]]);
      groups.get(base).push(streams[slot]);
    }
    if(!groups.size)return;
    const used=new Uint8Array(size),removed=new Uint32Array(size);
    for(const row of source)used[row-1]=1;
    for(const parts of groups.values())for(let i=0;i<parts[0].count;i++){
      const live=parts.find(p=>used[p.start+i]);
      if(!live)continue;
      for(const p of parts)if(!used[p.start+i])removed[p.start+i]=live.start+i+1;
    }
    return removed;
  }
  return {size,slots,copies,stream,aliases};
}

function markCorners(mesh,stream){
  let k=0;
  for(const face of mesh.faces.values()){
    const rows=[];
    for(const tri of triangles(face))for(const i of tri){
      const row=stream.row(k++)+1;
      if(rows[i]&&rows[i]!==row)mismatch();
      rows[i]=row;
    }
    for(let i=0;i<face.length;i++){
      if(!rows[i])mismatch();
      const c=face[i];
      if(c.rigRow&&c.rigRow!==rows[i])face[i]={...c,rigRow:rows[i]};
      else c.rigRow=rows[i];
    }
  }
  if(k!==stream.length)mismatch();
}

// An edit inserted before copies sees only the cage, while the saved rig
// already covers every copy. Peel the saved slots backwards, then follow
// those exact row ranges forwards as each copy is regenerated.
function uncopiedStreams(original,tail,node){
  let streams=Array.from({length:original.slots},(_,i)=>original.stream(i,0));
  for(const step of tail.toReversed()){
    if(step.node!==node||step.disabled||step.display?.render===false)continue;
    const mirror=step.type==='mirror',copies=mirror?2:step.count;
    if(!mirror&&step.type!=='array'||step.clip||!Number.isInteger(copies)||copies<2)mismatch();
    const split=step.uniqueMaterial,n=split?streams.length/copies:streams.length;
    if(!Number.isInteger(n))mismatch();
    const ranges=streams.slice(0,n).map((stream,i)=>{
      const count=stream.count/(split?1:copies),length=stream.length/(split?1:copies);
      if(!Number.isInteger(count)||length%3||!stream.groups)mismatch();
      const offsets=[stream.start];
      for(let j=1;j<copies;j++){
        if(split){
          const slot=streams[n+i*(copies-1)+j-1];
          if(slot.count!==count||slot.length!==length)mismatch();
          offsets.push(slot.start);
        }else offsets.push(stream.start+j*count);
      }
      const reverse=mirror?new Uint32Array(count):null;
      if(mirror){
        let start=0;
        for(let t=0;t<length/3;){
          let end=t+1;
          while(end<length/3&&stream.groups[end]===stream.groups[t])end++;
          const width=end-t+2;
          for(let k=0;k<width;k++)reverse[start+k]=start+width-1-k;
          start+=width;t=end;
        }
        if(start!==count)mismatch();
      }
      return {stream:{...stream,count,length},offsets,reverse};
    });
    streams=ranges.map(r=>r.stream);
    // Generated walls can switch slots even though their source stayed in
    // place. Keep the original slot address, independent of the new atlas.
    let last=ranges[0];
    step[copiedRigRow]=(row,copy)=>{
      if(!row)mismatch();
      if(row<=last.stream.start||row>last.stream.start+last.stream.count){
        let lo=0,hi=ranges.length;
        while(lo+1<hi){
          const mid=(lo+hi)>>1;
          if(row>ranges[mid].stream.start)lo=mid;else hi=mid;
        }
        last=ranges[lo];
        if(row<=last.stream.start||row>last.stream.start+last.stream.count)mismatch();
      }
      const index=row-last.stream.start-1;
      return last.offsets[copy]+(last.reverse?.[index]??index)+1;
    };
  }
  return streams;
}

export const regionRigSteps=new Set(['extrude','inset','extrudeEdges']);
export function traceRigOperation(bytes,request,owners){
  const {operation:op,index,stack}=request;
  if(op?.type==='mirror'&&op.clip&&index==null)return traceClipping(bytes,op.node,owners);
  if(['subdivide','multires'].includes(op?.type)||stack)return traceSubdivision(bytes,request,owners);
  if(!regionRigSteps.has(op?.type))return;
  const input=unpack(bytes),regions=new Map();
  const old=previousModifier(input,request,index);
  const nodes=new Set((old?.targets??op.targets)?.map(t=>t.node)??[op.node]);
  for(const node of nodes){
    const name=input.doc.nodes[node]?.name;
    if(owners.includes(name))regions.set(node,{name,original:layout(input,node),slots:new Map()});
  }
  if(!regions.size)return;
  const reverse=old?.type==='extrude'&&Math.sign(old.mm)!==Math.sign(op.mm)?new WeakSet():null;
  return {regions,input,old,region(step,part,primitiveCount,tail){
    if(old){
      const individual=s=>s.method==='individual'||!!s.individual;
      if(individual(old)!==individual(step)){
        const selected=new Set();
        for(const t of old.targets??[old]){
          const mesh=part(t.node,t.primitive);
          for(const i of t.triangles)selected.add(mesh.faces.get(mesh.triFaces[i]));
        }
        if(selected.size>1)mismatch();
      }
      if(reverse){
        // Only isolated shells reverse when the extrusion switches side.
        // Each original row may have been independently painted since then.
        if(input.doc.asset.extras.arachneHardSurface.steps.slice(index+1).some(s=>
          regions.has(s.node)||s.nodes?.some(n=>regions.has(n))||s.targets?.some(t=>regions.has(t.node))))mismatch();
        step[reversedShellFaces]=reverse;
      }
      return;
    }
    for(const [node,region] of regions){
      const {original,slots}=region;
      const streams=tail&&uncopiedStreams(original,tail,node);
      if(streams&&streams.length!==primitiveCount(node))mismatch();
      region.copies=!!streams;
      const picked=step.targets||streams?Array.from({length:primitiveCount(node)},(_,i)=>i):
        step.parts?.map(p=>p.primitive)??[step.primitive];
      for(const i of picked){
        markCorners(part(node,i),streams?.[i]??original.stream(i,0));
        slots.set(i,null);
      }
    }
  },encoded(node,i,mesh){
    const region=regions.get(node);
    // Atlas isolation can move generated walls to an entirely new slot.
    if(!region||old&&!reverse||!old&&!region.copies&&i<region.original.slots&&!region.slots.has(i))return;
    let n=0,changed=false;
    for(const face of mesh.faces.values()){
      n+=face.length;
      if(reverse?.has(face))changed=true;
    }
    if(old&&!changed)return;
    const rows=new Uint32Array(n);
    let row=0;
    if(reverse){
      if(i>=region.original.slots)mismatch();
      const src=region.original.stream(i,0);
      if(src.count!==n)mismatch();
      for(const face of mesh.faces.values()){
        const flip=reverse.has(face);
        for(let j=0;j<face.length;j++)rows[row+j]=src.start+row+(flip?face.length-j-1:j)+1;
        row+=face.length;
      }
    }else for(const face of mesh.faces.values())for(const c of face)rows[row++]=c.rigRow;
    region.slots.set(i,rows);
  }};
}

function regionPlans(trace,after,materialFragments){
  const output=unpack(after),plans=[];
  trace.input.materialFragments=materialFragments;
  for(const [node,{name,original:a,slots}] of trace.regions){
    const b=layout(output,node);
    if(trace.old&&!slots.size){
      if(a.slots!==b.slots)mismatch();
      for(let i=0;i<b.slots;i++)if(a.stream(i,0).count!==b.stream(i,0).count)mismatch();
      continue;
    }
    const source=new Uint32Array(b.size);
    for(let i=0;i<b.slots;i++){
      const dst=b.stream(i,0);
      if(slots.has(i)){
        const rows=slots.get(i);
        if(rows?.length!==dst.count)mismatch();
        source.set(rows,dst.start);
      }else{
        if(i>=a.slots)mismatch();
        const src=a.stream(i,0);
        if(src.count!==dst.count)mismatch();
        for(let j=0;j<src.count;j++)source[dst.start+j]=src.start+j+1;
      }
    }
    if(a.slots>b.slots||source.includes(0))mismatch();
    plans.push({name,source,count:a.size,removed:a.aliases(source)});
  }
  return plans;
}

// Read the actual edge fractions used by the clipper. Recomputing cuts
// from serialized float positions could change which side a vertex is on.
function traceClipping(bytes,node,owners){
  const file=unpack(bytes);
  if(!owners.includes(file.doc.nodes[node]?.name))return;
  const original=layout(file,node),slots=[];
  return {original,slots,begin(mesh,slot){
    markCorners(mesh,original.stream(slot,0));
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

export const triangleRigSteps=new Set(['weightedNormals','setNormals','markSeam','clearSeam','vertexPatch','transformGeometry',
  'triangulateFaces','flipNormals','normalsOutside','normalsInside','curveDeform','shrinkwrap']);

export const surfaceRigSteps=new Set(['difference','union','intersection','dynamic','voxel']);

// Project weights in local bind space. Reverse the stencil once so sparse
// animation tracks pay only for the rows they actually influence.
function surfacePlan(input,output,node,dest){
  const slots=(file,n)=>file.doc.meshes[file.doc.nodes[n].mesh].primitives;
  const before=slots(input,node),after=slots(output,dest);
  const count=(file,p)=>file.doc.accessors[p.attributes.POSITION].count;
  const offsets=[];
  let size=0;
  for(const p of before){offsets.push(size);size+=count(input,p);}
  const length=after.reduce((n,p)=>n+count(output,p),0);
  const heads=new Uint32Array(size),links=new Uint32Array(length*3),factors=new Float64Array(length*3);
  const data=({doc,bin},p)=>accessorRange(doc,p.attributes.POSITION,'VEC3',bin.length).flatValues(bin);
  const point=new Vector3();
  let pos=0;
  for(const [i,p] of after.entries()){
    let slot=i;
    if(before.length!==after.length){
      const matches=before.flatMap((q,k)=>q.material===p.material?[k]:[]);
      if(matches.length!==1)mismatch();
      slot=matches[0];
    }
    const src=before[slot];
    if(src.material!==p.material)mismatch();
    const positions=data(input,src);
    const project=projector(positions,src.indices==null?null:rows(input,src.indices,'SCALAR',true));
    const target=data(output,p);
    for(let j=0;j<target.length;j+=3){
      const {ids,weights}=project(point.fromArray(target,j));
      for(let k=0;k<3;k++,pos++)if(weights[k]>0){
        const from=offsets[slot]+ids[k];
        links[pos]=heads[from];heads[from]=pos+1;factors[pos]=weights[k];
      }
    }
  }
  const original=input.doc.nodes[node].name,name=output.doc.nodes[dest].name;
  return {name,surface:{heads,links,factors},cloneFrom:node===dest?undefined:original};
}

function applySurface(clip,{name,surface:{heads,links,factors},cloneFrom}){
  if(cloneFrom)splitBindings(clip,[{name:cloneFrom},{name}],true);
  let total=0;
  function remap(record,field){
    if(!record?.[field])return;
    const result={},base=record.weight??0;
    for(const [key,value] of Object.entries(record[field])){
      if(!Object.hasOwn(heads,key))mismatch();
      for(let j=heads[key];j;j=links[j-1]){
        const to=Math.floor((j-1)/3),w=factors[j-1];
        if(!Object.hasOwn(result,to))checkRows(++total);
        if(field==='deltas'){
          const out=result[to]??=[0,0,0];
          for(let k=0;k<3;k++)out[k]+=value[k]*w;
        }else result[to]=Math.min(1,Math.max(0,(result[to]??base)+(value-base)*w));
      }
    }
    record[field]=result;
  }
  for(const b of clip.bones??[])remap(b.object===name?b:b.bindings?.[name],'weights');
  for(const s of clip.shapes??[])if(s.object===name)remap(s,'deltas');
}

export function rigBindings(before,after,request,steps,owners,frames,operationTrace,materialFragments){
  if(regionRigSteps.has(request.operation?.type))return operationTrace&&regionPlans(operationTrace,after,materialFragments);
  const cages=operationTrace?.cages,trace=cages?undefined:operationTrace;
  const readInput=()=>({...unpack(before),materialFragments});
  if(surfaceRigSteps.has(request.operation?.type)){
    const {node,type}=request.operation,input=readInput();
    if(!owners.includes(input.doc.nodes[node].name))return;
    const dest=type==='voxel'?steps.at(-1).output:node;
    return [surfacePlan(input,unpack(after),node,dest)];
  }
  if(['uvAtlas','uvCopy','uvEdit','uvRelax'].includes(request.operation?.type)){
    const input=readInput(),output=unpack(after),plans=[];
    const {doc}=input;
    const ownerNames=new Set(owners);
    const selected=request.operation.type==='uvEdit'?new Set(request.operation.changes.map(c=>c.node)):null;
    for(const [node,{name,mesh}] of doc.nodes.entries()){
      if(mesh==null||!ownerNames.has(name)||selected&&!selected.has(node))continue;
      const slots=doc.meshes[mesh].primitives;
      if(!slots.some(p=>doc.materials?.[p.material]?.name===request.operation.material))continue;
      if(!doc.asset.extras?.arachneHardSurface){
        const target=output.doc.meshes[output.doc.nodes[node].mesh].primitives;
        if(slots.every((p,i)=>doc.accessors[p.attributes.POSITION].count===
          output.doc.accessors[target[i].attributes.POSITION].count))continue;
      }
      const plan=trianglePlan(input,output,node,name,null,!doc.asset.extras?.arachneHardSurface);
      if(plan)plans.push(plan);
    }
    return plans;
  }
  const stack=request.stack;
  const index=stack?.action==='duplicate'?stack.index+1:request.index??steps.length-1;
  const step=steps[index],edit=stack?step:request.operation;
  if(edit?.type==='transformGeometry'){
    const input=readInput(),output=unpack(after),plans=[];
    for(const node of new Set(edit.targets.filter(t=>t.primitive>=0).map(t=>t.node))){
      const name=input.doc.nodes[node].name;
      if(!owners.includes(name))continue;
      const plan=trianglePlan(input,output,node,name,frames?.reversed);
      if(plan)plans.push(plan);
    }
    return plans;
  }
  if(triangleRigSteps.has(edit?.type)){
    const input=readInput(),name=input.doc.nodes[edit.node].name;
    if(!owners.includes(name))return;
    const plan=trianglePlan(input,unpack(after),edit.node,name,frames?.reversed);
    if(plan)return [plan];
    return;
  }
  if(frames&&request.index==null&&!request.stack){
    const input=readInput(),output=unpack(after),plans=[];
    if(frames.type==='assignMaterial'){
      const {node,fragments}=frames,name=input.doc.nodes[node].name;
      if(!fragments.length||!owners.includes(name))return;
      const a=layout(input,node),b=layout(output,node);
      if(a.slots+fragments.length!==b.slots)mismatch();
      const source=new Uint32Array(b.size);
      for(let j=0;j<a.size;j++)source[j]=j+1;
      for(const {primitive,slot} of fragments){
        const src=a.stream(primitive,0),dst=b.stream(slot,0);
        if(src.count!==dst.count||dst.start<a.size)mismatch();
        for(let j=0;j<dst.count;j++)source[dst.start+j]=src.start+j+1;
      }
      if(source.includes(0))mismatch();
      return [{name,count:a.size,source}];
    }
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
    if(frames.type==='duplicateObjects'){
      for(const {sourceName,name} of frames.copies)if(owners.includes(sourceName))
        plans.push({split:[{name:sourceName},{name}],duplicate:true});
      return plans;
    }
    if(frames.groups){
      const name=input.doc.nodes[frames.node].name;
      if(owners.includes(name))return partitionPlan(input,output,frames,name);
      return;
    }
    for(const change of frames){
      const name=input.doc.nodes[change.node].name;
      if(owners.includes(name))plans.push(copyPlan(input,output,change,null,name));
    }
    if(plans.length)return plans;
    return;
  }
  if(!stack&&request.move){
    if(owners.includes(unpack(before).doc.nodes[request.operation.node].name))mismatch();
    return;
  }
  const subdivision=['subdivide','multires'].includes(step?.type);
  if(!subdivision&&!['array','mirror','solidify'].includes(step?.type))return;
  const input=readInput(),output=unpack(after),plans=[];
  for(const [i,current] of steps.entries()){
    if(i!==index&&!(request.index!=null&&step.link&&current.link===step.link))continue;
    const name=input.doc.nodes[current.node].name;
    if(!owners.includes(name))continue;
    const old=previousModifier(input,request,i);
    if((current.clip||old?.clip)&&!trace){
      if(old?.clip&&current.clip&&old.axis===current.axis&&old.mm===current.mm&&old.flip===current.flip&&
         !!old.disabled===!!current.disabled&&(old.display?.render===false)===(current.display?.render===false)&&
         !!old.uniqueMaterial===!!current.uniqueMaterial)continue;
      mismatch();
    }
    if(subdivision&&old&&levels(old)===levels(current))continue;
    if(step.type==='solidify'&&old&&shellState(old)===shellState(current))continue;
    if(old&&step.type!=='solidify'&&(step.type==='array'||old.axis===current.axis)&&old.count===current.count&&!!old.uniqueMaterial===!!current.uniqueMaterial&&
       !!old.disabled===!!current.disabled&&(old.display?.render===false)===(current.display?.render===false))continue;
    if(steps.slice(i+1).some(s=>s.node===current.node||s.nodes?.includes(current.node)||
       s.targets?.some(t=>t.node===current.node)))mismatch();
    if(subdivision){
      const plan=subdivisionPlan(input,output,current,old,name,cages?.get(current.node));
      if(plan)plans.push(plan);
      continue;
    }
    plans.push(step.type==='solidify'?shellPlan(input,output,current,old,name):
      copyPlan(input,output,current,old,name,trace));
  }
  if(plans.length)return plans;
}

// UV, seam and normal edits can expand indexed corners without changing the
// number of triangles. Reversing a face also reverses each of its triangles.
// Any slot that gains split rows shifts every following material binding.
function trianglePlan(input,output,node,name,reversed,directUV=false){
  const a=layout(input,node),b=layout(output,node);
  if(a.slots!==b.slots)mismatch();
  const source=new Uint32Array(b.size);
  let changed=false;
  for(let i=0;i<a.slots;i++){
    const src=a.stream(i,0),dst=b.stream(i,0);
    if(src.length!==dst.length)mismatch();
    let same=true;
    const flip=reversed?.get(i);
    if(flip&&flip.length*3!==src.length)mismatch();
    for(let k=0;k<src.length;k++){
      const from=src.row(flip?.[Math.floor(k/3)]?k+2-2*(k%3):k),to=dst.row(k);
      if(from-src.start!==to-dst.start)same=false;
      if(source[to]&&source[to]!==from+1)mismatch();
      source[to]=from+1;
    }
    // A direct write or an untouched slot retains unused accessor rows.
    if(same||directUV){
      for(let j=0;j<src.count&&j<dst.count;j++)source[dst.start+j]||=src.start+j+1;
    }
    if(!same||src.count!==dst.count)changed=true;
  }
  if(!changed)return;
  if(source.includes(0))mismatch();
  return {name,count:a.size,source,removed:a.aliases(source)};
}

// Reuse the native polygon labels in the same slot/face order as assembleMesh.
// Output rows are concatenated by owner for a single sparse remap.
function partitionPlan(input,output,{type,node,groups,copies},name){
  const from=layout(input,node),duplicate=type==='duplicateFaces';
  const to=[node,...copies.map(c=>c.node)].map(id=>layout(output,id));
  let size=0;
  const members=to.map((target,i)=>{
    const start=size;
    size+=target.size;
    return {start,size:target.size,name:i?copies[i-1].name:name};
  });
  const source=new Uint32Array(size),slots=new Uint32Array(to.length);
  for(let i=0;i<from.slots;i++){
    const src=from.stream(i,0),streams=new Map();
    for(let pass=0;pass<=(duplicate?1:0);pass++){
      let face=-1;
      for(let k=0;k<src.length;k+=3){
        if(!k||!src.groups||src.groups[k/3]!==src.groups[k/3-1])face++;
        const label=groups[i][face];
        if(pass&&!label)continue;
        const index=duplicate?0:label;
        if(!to[index])mismatch();
        if(!streams.has(index))streams.set(index,{dst:to[index].stream(slots[index]++,0),cursor:0});
        const stream=streams.get(index);
        for(let j=0;j<3;j++){
          const row=src.row(k+j)+1,dest=members[index].start+stream.dst.row(stream.cursor++);
          if(source[dest]&&source[dest]!==row)mismatch();
          source[dest]=row;
        }
      }
      if(face+1!==groups[i].length)mismatch();
    }
    for(const {dst,cursor} of streams.values())if(cursor!==dst.length)mismatch();
  }
  if(source.includes(0)||to.some((target,i)=>target.slots!==slots[i]))mismatch();
  const plans=[{source,count:from.size,name,removed:from.aliases(source)}];
  if(!duplicate)plans.push({split:members});
  return plans;
}

function previousModifier(file,request,index){
  const old=file.doc.asset.extras?.arachneHardSurface?.steps[index];
  if(request.index!=null)return old;
  // Multires switches rewrite the terminal operation until it is finished.
  if(request.operation?.type==='multires'&&old?.type==='multires'&&!old.finished&&
      old.node===request.operation.node)return old;
}
const levels=step=>!step||step.disabled||step.display?.render===false?0:step.count;

// Capture the actual face order at the first subdivision. Reopening the
// serialized triangles could rotate a polygon or merge its split corners.
function traceSubdivision(bytes,request,owners){
  const cages=new Map();
  let file;
  return {cages,subdivision(inputs,steps,index){
    const target=request.stack?.action==='duplicate'?request.stack.index+1:request.index??steps.length-1;
    const op=steps[index],node=op.node;
    if(index!==target&&!(request.index!=null&&op.link&&op.link===steps[target]?.link))return;
    file??=unpack(bytes);
    if(!owners.includes(file.doc.nodes[node]?.name))return;
    if(!levels(op)||levels(previousModifier(file,request,index)))return;
    const a=layout(file,node);
    if(inputs.length!==a.slots)mismatch();
    const sizes=[],counts=[];
    let total=0;
    for(const mesh of inputs){
      const first=total;
      for(const face of mesh.faces.values()){sizes.push(face.length);total+=face.length;}
      counts.push(total-first);
    }
    const source=new Uint32Array(total);
    let base=0;
    for(const [i,mesh] of inputs.entries()){
      const stream=a.stream(i,0);
      let k=0;
      for(const face of mesh.faces.values()){
        for(const tri of triangles(face))for(const corner of tri){
          const row=stream.row(k++)+1,to=base+corner;
          if(source[to]&&source[to]!==row)mismatch();
          source[to]=row;
        }
        base+=face.length;
      }
      if(k!==stream.length)mismatch();
    }
    if(source.includes(0))mismatch();
    cages.set(node,{source,counts,sizes:Uint32Array.from(sizes)});
  }};
}

function subdivisionPlan(input,output,step,old,name,cage){
  const before=levels(old),after=levels(step),change=after-before;
  if(!change)return trianglePlan(input,output,step.node,name);
  const a=layout(input,step.node),b=layout(output,step.node);
  if(a.slots!==b.slots||!before&&!cage)mismatch();
  const [lower,higher]=change>0?[a,b]:[b,a];
  const factor=4**Math.abs(change),sizes=[];
  for(let i=0;i<a.slots;i++){
    const low=lower.stream(i,0),high=higher.stream(i,0);
    const corners=cage?.counts[i]??low.count;
    if(corners*factor!==high.count||high.length*2!==high.count*3)mismatch();
    if(after===0){
      // A disabled modifier still writes a contiguous loop per input face.
      if(!low.groups)mismatch();
      for(let j=0;j<low.groups.length;j++){
        if(j&&low.groups[j]===low.groups[j-1])sizes[sizes.length-1]++;
        else sizes.push(3);
      }
    }
  }
  const source=cage?.source,count=source?.length??lower.size;
  const widths=cage?.sizes??(after===0?Uint32Array.from(sizes):null);
  if(widths?widths.reduce((s,n)=>s+n,0)!==count:count%4)mismatch();
  return {name,subdivision:change,count,widths,
    cage:source&&{name,count:a.size,source,removed:a.aliases(source)}};
}

const shellState=step=>!step||step.disabled||step.display?.render===false?0:step.rim?2:1;

// Solidify emits the original corners, a reversed copy, then one quad per
// boundary edge. Match both endpoints of the directed edge, never a position
// or a single welded ID: a UV seam can carry independent skin and shape data.
function shellPlan(input,output,step,old,name){
  const before=shellState(old),after=shellState(step);
  if(!before&&!after)return copyPlan(input,output,step,old,name);
  const a=layout(input,step.node),b=layout(output,step.node);
  if(a.slots!==b.slots)mismatch();
  const adding=after>before,both=before&&after;
  const source=new Uint32Array(b.size),removed=adding?undefined:new Uint32Array(a.size);
  function bind(rows,to,from){
    if(!from||rows[to]&&rows[to]!==from)mismatch();
    rows[to]=from;
  }
  function alias(copy,original){
    if(adding)bind(source,copy,source[original]);
    else bind(removed,copy,original+1);
  }
  for(let i=0;i<a.slots;i++){
    const src=a.stream(i,0),dst=b.stream(i,0);
    const [shell,base]=adding?[dst,src]:[src,dst];
    const n=base.length/(both?2:1),rims=(shell.length-2*n)/6;
    if(n%3||!Number.isInteger(rims)||rims<0)mismatch();
    // A legacy polygon could have been retriangulated before writing either wall.
    if(!both&&!(adding?step:old).copyTriangles&&shell.groups?.some((g,k)=>k<n/3&&g===shell.groups[k-1]))mismatch();
    for(let k=0;k<base.length;k++)bind(source,dst.row(k),src.row(k)+1);
    const width=(shell.count-4*rims)/2;
    if(!shell.groups||!Number.isInteger(width)||width<3||rims&&!shell.weld)mismatch();
    const group=row=>shell.weld[row-shell.start];
    const key=Number.isSafeInteger(shell.count**2)?(x,y)=>group(x)*shell.count+group(y):
      (x,y)=>group(x)+','+group(y);
    const edges=new Map();
    for(let j=shell.start+2*width;j<shell.start+shell.count;j+=4)edges.set(key(j+1,j),j);
    if(edges.size!==rims)mismatch();
    // Each encoded polygon occupies one contiguous run of (triangles + 2)
    // corners. Ignore triangulation diagonals when matching a boundary edge.
    let start=shell.start;
    for(let t=0;t<n/3;){
      let end=t+1;
      while(end<n/3&&shell.groups[end]===shell.groups[t])end++;
      const last=start+end-t+1;
      const inside=x=>width+last-(x-start);
      for(let x=start;x<=last;x++){
        if(!both)alias(inside(x),x);
        if(!edges.size)continue;
        const y=x===last?start:x+1,j=edges.get(key(x,y));
        if(j==null)continue;
        if(group(j+2)!==group(inside(x))||group(j+3)!==group(inside(y)))mismatch();
        alias(j,y);alias(j+1,x);
        alias(j+2,both?inside(x):x);alias(j+3,both?inside(y):y);
        edges.delete(key(x,y));
      }
      start=last+1;t=end;
    }
    if(start!==shell.start+width||edges.size)mismatch();
  }
  if(source.includes(0))mismatch();
  return {name,count:a.size,source,removed:removed??a.aliases(source)};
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
  return {name,source,count:a.size,cuts,removed:removed??(!cuts?a.aliases(source):undefined),matrix,copyRows,axis,oldAxis};
}

export function applyRigBindings(clip,plan){
  if(plan.surface)return applySurface(clip,plan);
  if(plan.subdivision){
    if(plan.cage)applyRigBindings(clip,plan.cage);
    return refineRigRows(clip,plan,checkRows,conflict);
  }
  if(plan.join)return joinBindings(clip,plan.join);
  if(plan.split)return splitBindings(clip,plan.split,plan.duplicate);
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

function splitBindings(clip,members,duplicate){
  const original=members[0].name;
  let total=0;
  function partition(rows){
    const result=members.map(()=>({}));
    let i=0;
    // Canonical vertex keys are integer indices and enumerate in numeric order.
    for(const key of Object.keys(rows??{})){
      if(duplicate){
        checkRows(total+=2);
        result[0][key]=rows[key];
        result[1][key]=Array.isArray(rows[key])?rows[key].slice():rows[key];
      }else{
        checkRows(++total);
        while(i+1<members.length&&+key>=members[i+1].start)i++;
        result[i][+key-members[i].start]=rows[key];
      }
    }
    return result;
  }
  const limit=()=>{throw Error('分离或复制后的绑定物体、形态键或动画轨道超出工程容量');};
  for(const b of clip.bones??[]){
    const skin=b.object===original?b:Object.hasOwn(b.bindings??{},original)?b.bindings[original]:null;
    if(!skin)continue;
    if(Object.keys(b.bindings??{}).length+members.length-1>256)limit();
    const rows=partition(skin.weights);
    skin.weights=rows[0];
    for(let i=1;i<members.length;i++){
      const value={weight:skin.weight,weights:rows[i]};
      Object.defineProperty(b.bindings??={},members[i].name,{value,writable:true,enumerable:true,configurable:true});
    }
  }
  // A shape is scoped to one object. Keep its original ID for the first
  // surviving part, and give every other nonempty part its own matching track.
  const ids=new Set([...(clip.bones??[]),...(clip.shapes??[])].map(item=>item.id));
  let keys=clip.tracks?.reduce((n,t)=>n+t.keys.length,0)??0;
  let actionKeys=(clip.actions?.reduce((n,a)=>n+a.track.keys.length,0)??0)+
    (clip.strips?.reduce((n,a)=>n+a.action.keys.length,0)??0);
  let n=1;
  function cloneTracks(kind,from,target){
    for(const [key,field,max] of [['tracks',null,capacity.bones],['actions','track',256],['strips','action',256],['drivers',null,512]]){
      const list=clip[key];
      if(!list)continue;
      for(const entry of list.slice()){
        const track=field?entry[field]:entry;
        if(track.kind!==kind||track.target!==from)continue;
        if(list.length>=max)limit();
        if(key==='tracks'&&(keys+=track.keys.length)>capacity.keys)limit();
        if(field&&(actionKeys+=track.keys.length)>capacity.keys*2)limit();
        const copy=structuredClone(entry);
        (field?copy[field]:copy).target=target;
        list.push(copy);
      }
    }
  }
  for(const shape of clip.shapes?.slice()??[]){
    if(shape.object!==original)continue;
    const rows=partition(shape.deltas);
    let used=false;
    for(const [i,deltas] of rows.entries()){
      if(!duplicate&&!Object.keys(deltas).length)continue;
      if(!used){
        shape.object=members[i].name;shape.deltas=deltas;used=true;
      }else{
        if(clip.shapes.length>=256)limit();
        while(ids.has('shape-copy-'+n))n++;
        const id='shape-copy-'+n++;
        clip.shapes.push({...shape,id,object:members[i].name,deltas});
        cloneTracks('shape',shape.id,id);
      }
    }
  }
  for(let i=1;i<members.length;i++)cloneTracks('object',original,members[i].name);
}
