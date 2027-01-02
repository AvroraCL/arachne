import {transferSurface} from './geometry-transfer.mjs';
import {sampleFields} from './geometry-field-runner.mjs';
import {materialIndex,bindAttributes,domainCorners,editAttributes} from './geometry-attributes.mjs';
import {evaluatePath,followCurve,sweep} from './geometry-curves.mjs';
import {Box3,Euler,Matrix3,Matrix4,Quaternion,Vector3} from 'three';
import {fieldCode,graphPlan,types,zoneCount} from './public/geometry-graph.mjs';
import {capacity,geometryGraph,geometryNodes} from './public/uv-selection-geometry.mjs';
import {polygonNormal,worldMatrix} from './mesh-glb.mjs';
import {editMesh,markerCopies} from './mesh-operators.mjs';
import {editNormals,subdivideSlots} from './mesh-refinement.mjs';
import {booleanMesh,combinePrimitives} from './mesh-boolean.mjs';
import {appendScatterTriangles,realizeInstances} from './geometry-nodes.mjs';

const up=new Vector3(0,1,0),identity=new Matrix4(),deg=Math.PI/180;
const base=meshes=>({meshes,matrices:[identity]});
const faces=meshes=>meshes.reduce((sum,m)=>sum+m.faces.size,0);
const row=(p,n,i,u=0,v=0)=>[p.x*1000,-p.z*1000,p.y*1000,n.x,-n.z,n.y,u,v,i];
const axis=(x,y,z)=>new Vector3(x,z,-y);
function checkSize(g,count,shared){
  if(count>Math.min(1000000,capacity.faces)||!shared&&count*faces(g.meshes)>capacity.faces)
    throw Error('实例数量超出可用面数或内存预算');
}
function mergeSlots(left,right){
  for(const [i,other] of right.entries()){
    const matches=m=>m.material===other.material&&JSON.stringify(m.channelNames)===JSON.stringify(other.channelNames);
    const m=left[i]&&matches(left[i])?left[i]:left.find(matches);
    if(!m){left.push(other);continue;}
    const ids=new Map();
    for(const f of other.faces.values()){
      const face=f.map(c=>{
        if(!ids.has(c.id))ids.set(c.id,m.nextVertex++);
        return {...c,id:ids.get(c.id)};
      });
      if(f.sourceTriangles)face.sourceTriangles=f.sourceTriangles;
      m.faces.set(m.nextFace++,face);
    }
    markerCopies(other)(ids,m);
  }
  return left;
}
function meshSamples(mesh,domain,pivot,start){
  if(domain==='face')return Array.from(mesh.faces.values(),(f,i)=>{
    const p=new Vector3();let u=0,v=0;
    for(const c of f){p.add(c.p);u+=c.uv.x;v+=c.uv.y;}
    return row(p.divideScalar(f.length).sub(pivot),polygonNormal(f),i+start,u/f.length,v/f.length);
  });
  const vertices=new Map();
  for(const f of mesh.faces.values()){
    const normal=polygonNormal(f);
    for(const c of f){
      if(!vertices.has(c.id))vertices.set(c.id,{c,n:new Vector3()});
      vertices.get(c.id).n.add(normal);
    }
  }
  return Array.from(vertices.values(),({c,n},i)=>row(c.p.clone().sub(pivot),n.normalize(),i+start,c.uv.x,c.uv.y));
}
// Inspect a bounded sample of the actual output without realizing an array.
function snapshot(g,relative){
  const matrix=g.matrices[0].clone().multiply(relative);
  const normal=new Matrix3().getNormalMatrix(matrix);
  const vertices=[],polygons=[];
  for(const mesh of g.meshes){
    const seen=new Set();
    for(const face of mesh.faces.values()){
      // Diagnostics must not invalidate an otherwise viewable imported mesh.
      const p=new Vector3(),n=new Vector3();
      for(let i=1;i+1<face.length;i++){
        n.add(face[i].p.clone().sub(face[0].p).cross(face[i+1].p.clone().sub(face[0].p)));
      }
      n.applyNormalMatrix(normal);
      let u=0,v=0;
      for(const c of face){
        const point=c.p.clone().applyMatrix4(matrix);
        p.add(point);u+=c.uv.x;v+=c.uv.y;
        if(vertices.length<8&&!seen.has(c.id)){
          vertices.push([row(point,c.n?.clone().applyNormalMatrix(normal)??n,vertices.length,c.uv.x,c.uv.y),null]);
          seen.add(c.id);
        }
      }
      if(polygons.length<8)polygons.push([row(p.divideScalar(face.length),n,polygons.length,u/face.length,v/face.length),null]);
      if(polygons.length===8&&vertices.length===8)return {vertices,polygons};
      if(polygons.length===8)break;
    }
  }
  return {vertices,polygons};
}
function placement([x,y,z,turn,size]){
  return new Matrix4().makeRotationY(turn).scale(new Vector3().setScalar(size)).setPosition(x,y,z);
}
// Retain the shared mesh until a topology operation or a heterogeneous join.
// A branch that edits geometry always gets its own cage, including UV corners.
export async function evaluateGraph(inputs,op,ctx,initial){
  const {doc,transform,indexSelection,copyCage,viewer,inspect}=ctx;
  const plan=ctx.zonePlan??graphPlan(op.graph,viewer),results=new Map(),debug={viewer:plan.root,nodes:[]};
  const world=worldMatrix(doc,op.node),bounds=new Box3();
  for(const mesh of inputs)for(const f of mesh.faces.values())for(const c of f)bounds.expandByPoint(c.p);
  const center=bounds.getCenter(new Vector3()),metric=world.clone().setPosition(0,0,0);
  const pivot=center.clone().applyMatrix4(metric);
  const relative=new Matrix4().makeTranslation(...pivot.clone().negate().toArray()).multiply(metric);
  const inverse=relative.clone().invert();
  function toLocal(matrix,out){
    const m=out.multiplyMatrices(inverse,matrix).multiply(relative);
    if(!m.elements.every(v=>Number.isFinite(v)&&Math.abs(v)<=1e7)||!m.determinant())throw Error('变换数值无效');
    return m;
  }
  function local(g){
    return g.matrices.map(matrix=>{
      if(matrix===identity)return {offset:new Vector3()};
      const m=toLocal(matrix,new Matrix4());
      return {m,normal:new Matrix3().getNormalMatrix(m)};
    });
  }
  function pack(g){
    // The GPU consumes only model matrices. Stream through one scratch
    // matrix and leave every cached or shared graph branch untouched.
    const packed=new Float32Array(g.matrices.length*16),scratch=new Matrix4();
    g.matrices.forEach((matrix,i)=>{
      const m=matrix===identity?matrix:toLocal(matrix,scratch);
      m.toArray(packed,i*16);
    });
    return packed;
  }
  function bake(g){
    checkSize(g,g.matrices.length,false);
    if(g.meshes.some(m=>m.atlasPlan?.isolate.size))
      throw Error('新面需要独立材质槽，请先应用上游节点再继续编辑');
    const parts=g.meshes.map(copyCage);
    realizeInstances(parts,local(g),ctx);
    parts.forEach(indexSelection);
    return parts;
  }
  function external(){
    const id=op.cutter;
    if(!Number.isInteger(id)||id===op.node||ctx.hidden.has(id)||doc.nodes[id]?.mesh==null)throw Error('请选择另一个可见网格作为目标');
    const parts=Array.from({length:ctx.primitiveCount(id)},(_,i)=>ctx.part(id,i));
    return {parts,matrix:world.clone().invert().multiply(worldMatrix(doc,id))};
  }
  async function sample(id,domain,rows,info,mesh){
    const field=fieldCode(plan,id,ctx.clock);
    const records=mesh&&field.some(x=>x.type==='named'||x.type==='exists')?domainCorners(mesh,domain):null;
    const values=await sampleFields(field,rows,records,info);
    if(inspect&&id){
      const examples=rows.slice(0,8);
      (info.fields??=[]).push({id,domain,samples:examples.map((r,i)=>[r,values[i]])});
    }
    if(inspect&&(!info.samples||id)){
      info.domain=domain;info.field=id;info.samples=rows.slice(0,8).map((r,i)=>[r,values[i]]);
    }
    return values;
  }
  async function evaluate(n,info,resume){
    const ports=plan.inputs.get(n.id),get=name=>results.get(ports.get(name));
    if(n.type==='source')return initial??base(inputs);
    if(['curve','profile','resample'].includes(n.type))return evaluatePath(n,get('curve'));
    const g=get('geometry'),ms=g.matrices;
    if(n.type==='curveArray')return followCurve(g,get('curve'),n.align,op.shared,checkSize);
    if(n.type==='curveMesh'){
      const result=sweep(g,get('curve'),get('profile'),n.caps,inverse,indexSelection);
      checkSize(result,ms.length,op.shared);return result;
    }
    if(n.type==='output')return g;
    if(n.type==='group'){
      const count=zoneCount(n),child={...ctx,viewer:undefined,inspect:false,zonePlan:graphPlan(n.graph)};
      const sub={...op,graph:n.graph};
      let state=resume?.state??g;
      if(resume)info.resumed=resume.index;
      for(let index=resume?.index??0;index<count;index++){
        if(n.zone==='simulation'){
          const delta=1/(n.fps*n.substeps);
          child.clock={index,frame:n.start+(index+1)/n.substeps,delta,time:(index+1)*delta};
        }else if(n.zone)child.clock={...ctx.clock,index};
        state=await evaluateGraph(inputs,sub,child,state);
      }
      if(n.zone)info.steps=count;
      return state;
    }
    if(n.type==='join'){
      const other=get('other');
      if(g.meshes===other.meshes){
        checkSize(g,ms.length+other.matrices.length,op.shared);
        return {meshes:g.meshes,matrices:ms.concat(other.matrices)};
      }
      if(faces(g.meshes)*ms.length+faces(other.meshes)*other.matrices.length>capacity.faces)throw Error('合并超过面数预算');
      const parts=mergeSlots(bake(g),bake(other));parts.forEach(indexSelection);
      return base(parts);
    }
    if(['transform','randomize','line','ring','scatter'].includes(n.type)){
      const count=n.count??1;
      checkSize(g,ms.length*count,op.shared);
      const matrices=[],field=ports.get('density');
      if(n.type==='scatter'){
        const {parts,matrix}=external();
        const code=fieldCode(plan,field,ctx.clock),corners=code.some(x=>x.type==='named'||x.type==='exists')?[]:null;
        // Legacy scatter sequences sample once per input instance, in order.
        const legacy=ms.length>1&&!n.align&&!field&&!n.minDistance;
        const tris=[],target=relative.clone().multiply(matrix);
        for(const mesh of parts)appendScatterTriangles(tris,mesh,target,{uv:!legacy,corners});
        if(legacy){
          const rows=geometryNodes({nodes:[{type:'scatter',seed:n.seed,count:n.count*ms.length}],
            budget:n.count*ms.length,triangles:tris});
          return {meshes:g.meshes,matrices:rows.map((r,i)=>placement(r).multiply(ms[Math.floor(i/n.count)]))};
        }
        const {rows,samples}=geometryGraph({op:'scatter',triangles:tris,count:n.count,seed:n.seed,
          minDistance:n.minDistance,field:bindAttributes(code,corners)});
        if(!rows.length)throw Error('密度蒙版未留下散布点，请调整密度或数量');
        info.domain='surface';info.samples=samples;info.field=field;
        const q=new Quaternion(),normal=new Vector3();
        for(const [x,y,z,nx,ny,nz] of rows){
          if(n.align)q.setFromUnitVectors(up,normal.set(nx,ny,nz));
          const t=new Matrix4().makeRotationFromQuaternion(q).setPosition(x,y,z);
          if(ms.length===1)matrices.push(t.multiply(ms[0]));
          else for(const m of ms)matrices.push(t.clone().multiply(m));
        }
      }else if(n.type==='transform'){
        const rows=ms.map((m,i)=>row(new Vector3().setFromMatrixPosition(m),up.clone().transformDirection(m),i));
        const pick=await sample(ports.get('selection'),'instance',rows,info);
        const factors=await sample(ports.get('factor'),'instance',rows,info);
        const rot=new Quaternion().setFromEuler(new Euler(n.rx*deg,n.angle*deg,-n.ry*deg,'YXZ'));
        const delta=axis(n.x,n.y,n.z).multiplyScalar(.001);
        for(const [i,m] of ms.entries()){
          if(pick[i]<=0){matrices.push(m);continue;}
          const scale=n.scale*factors[i];
          if(scale<=0||scale>1e7)throw Error('缩放倍率必须为正数且在有效范围内');
          matrices.push(new Matrix4().compose(delta,rot,new Vector3(n.sx,n.sz,n.sy).multiplyScalar(scale)).multiply(m));
        }
      }else{
        const params={type:n.type};
        for(const key of Object.keys(types[n.type].params))params[key]=n[key];
        const random=n.type==='randomize';
        const nodes=random?[{type:'line',x:0,y:0,z:0,count:ms.length},params]:[params];
        const placements=geometryNodes({nodes,budget:Math.max(ms.length,count)}).map(placement);
        // A single parent owns every placement. Multiple parents still
        // need independent copies; cached parent matrices remain immutable.
        if(ms.length===1)for(const t of placements)matrices.push(t.multiply(ms[0]));
        else for(const [i,m] of ms.entries()){
          if(random)matrices.push(placements[i].multiply(m));
          else for(const t of placements)matrices.push(t.clone().multiply(m));
        }
      }
      return {meshes:g.meshes,matrices};
    }
    // Uniform material assignment does not depend on transformed coordinates.
    if(n.type==='material'&&!ports.has('selection')){
      const material=materialIndex(doc,n.material);
      return {meshes:g.meshes.map(m=>({...m,material})),matrices:ms};
    }
    const parts=bake(g);
    if(n.type==='transfer'){
      const linked=get('reference');
      const src=linked?{parts:bake(linked),matrix:new Matrix4()}:external();
      transferSurface(parts,src,world,n);
    }else if(['uv','material','store','removeAttribute','renameAttribute'].includes(n.type)){
      await editAttributes(parts,n,ports,ctx,metric,pivot,sample,meshSamples,row,info);
    }else if(n.type==='subdivide'){
      subdivideSlots(parts,{type:'subdivide',count:n.count});
    }else if(n.type==='boolean'){
      if(parts.some(m=>m.channelNames?.length))throw Error('布尔暂不支持附加顶点属性，请先使用静态副本');
      const tool=get('tool'),operand=tool?{parts:bake(tool),matrix:identity.clone()}:external();
      const merged=parts.length===1?parts[0]:combinePrimitives(parts);
      ctx.reserveAtlas(op.node,0,merged,4);
      if(parts.length>1)merged.materials=parts.map(m=>m.material);
      const cutter=operand.parts.length===1?operand.parts[0]:combinePrimitives(operand.parts);
      await booleanMesh(merged,cutter,operand.matrix,0,n.mode,false,[],false);
      if(parts.length>1){
        for(const m of parts)Object.assign(m,{faces:new Map(),nextFace:merged.nextFace,nextVertex:merged.nextVertex,seams:[],sharpEdges:[],atlasPlan:merged.atlasPlan});
        for(const [id,f] of merged.faces)parts[merged.slots.get(id)].faces.set(id,f);
        if(parts.some(m=>!m.faces.size))throw Error('布尔会移除整个材质槽，请先使用独立布尔修改器');
      }
    }else{
      const vertex=n.type==='offset',domain=vertex?'vertex':'face';
      let start=0;
      for(const [i,mesh] of parts.entries()){
        transform(mesh,metric);
        const rows=meshSamples(mesh,domain,pivot,start);
        const values=await sample(ports.get(vertex?'factor':'selection'),domain,rows,info,mesh);
        start+=rows.length;
        if(vertex){
          const points=new Map();
          for(const f of mesh.faces.values())for(const c of f){
            if(!points.has(c.id)){
              const j=points.size,r=rows[j];
              const distance=n.mm*values[j];
              if(!Number.isFinite(distance)||Math.abs(distance)>1e7)throw Error('顶点位移超出有效范围');
              points.set(c.id,c.p.clone().addScaledVector(axis(r[3],r[4],r[5]),distance/1000));
            }
            c.p=points.get(c.id).clone();
          }
          editNormals(mesh,{});
        }else{
          const first=new Map(mesh.triFaces.map((id,k)=>[id,k]));
          const selected=Array.from(mesh.faces.keys()).flatMap((id,k)=>values[k]>0?[first.get(id)]:[]);
          if(selected.length){
            ctx.reserveAtlas(op.node,i,mesh,4);
            editMesh(mesh,{type:'extrude',method:n.method,triangles:selected,mm:n.mm,wallUV:true});
          }
        }
        transform(mesh,metric.clone().invert());
      }
    }
    for(const m of parts){indexSelection(m);m.affected=null;}
    checkSize(base(parts),1,false);
    return base(parts);
  }
  const uses=new Map();
  for(const n of plan.order)for(const id of plan.inputs.get(n.id).values())uses.set(id,(uses.get(id)??0)+1);
  const cache=!initial&&ctx.cache;
  for(const n of plan.order){
    const entry=cache&&cache.visit(n,plan.inputs.get(n.id));
    if(['field','vector'].includes(types[n.type].output))continue;
    const t=performance.now(),info={id:n.id};
    let g;
    if(entry?.result){
      g=entry.result;
      Object.assign(info,entry.info,{cached:true});
    }else try{g=await evaluate(n,info,entry?.resume);}catch(error){throw Error(types[n.type].label+'：'+error.message,{cause:error});}
    if(cache)cache.keep(entry,g,info);
    results.set(n.id,g);
    for(const id of plan.inputs.get(n.id).values()){
      uses.set(id,uses.get(id)-1);if(!uses.get(id))results.delete(id);
    }
    if(inspect){
      info.ms=performance.now()-t;
      if(!g.meshes){debug.nodes.push(info);continue;}
      info.faces=faces(g.meshes)*g.matrices.length;info.instances=g.matrices.length;
      if(!info.samples){
        info.domain='instance';
        info.samples=g.matrices.slice(0,8).map((m,i)=>[row(new Vector3().setFromMatrixPosition(m),up.clone().transformDirection(m),i),1]);
      }
      if(n.id===plan.root){
        const {vertices,polygons}=snapshot(g,relative);
        info.tables=[...(info.fields??[{domain:info.domain,samples:info.samples}]),
          {domain:'vertex',samples:vertices,output:true},{domain:'face',samples:polygons,output:true}];
      }
      debug.nodes.push(info);
    }
  }
  const g=results.get(plan.root);
  if(initial)return g;
  const output=ctx.packInstances?{matrices:pack(g)}:{transforms:local(g)};
  if(cache)cache.commit();
  return {meshes:g.meshes,...output,debug:inspect?debug:undefined};
}
