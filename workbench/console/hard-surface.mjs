import {Matrix3,Matrix4,Vector3} from 'three';
import {spawnSync} from 'node:child_process';
import {paintToolsExecutable} from './paint-tools.mjs';
import {createHash} from 'node:crypto';
import {unpack,writer,loadPart,encodeMesh,worldMatrix,triangles,occupiedUv} from './mesh-glb.mjs';
import {deletionStep,deleteMeshParts} from './mesh-delete.mjs';
import {editMesh} from './mesh-operators.mjs';
import {combinePrimitives,subtractMesh} from './mesh-boolean.mjs';
import {primitiveGlb} from './primitive-model.mjs';

import {prepareScenePrimitives,appendScenePrimitive} from './mesh-primitives.mjs';
import {modelTemplates} from './public/model-templates.mjs';
import {applyUVFrame,planUVEdit,planUVAtlas,writeUVLayout,uvCorrespondence} from './mesh-uv.mjs';

const key='arachneHardSurface';
const types=new Set(['extrude','inset','bevel','loop','mirror','array','difference','weld']);
function sceneDigest(doc,parts){
  const hash=createHash('sha256');
  const json=JSON.stringify(doc,(k,v)=>{
    if(k===key)return undefined;
    if(!v||typeof v!=='object'||Array.isArray(v))return v;
    return Object.fromEntries(Object.keys(v).sort().map(name=>[name,v[name]]));
  });
  hash.update(json);for(const chunk of parts)hash.update(chunk);return hash.digest('hex');
}
function recipe(file,reset=false){
  const recipe=file.doc.asset.extras?.[key];
  if(recipe==null)return null;
  if(recipe.digest&&recipe.digest!==sceneDigest(file.doc,[file.bin])){
    if(reset){delete file.doc.asset.extras[key];return null;}
    throw Error('操作栈之后源模型已更新。请确认使用当前网格作为新起点，以保留外部修改');
  }
  const view=file.doc.bufferViews[recipe.base];
  if(![1,2].includes(recipe.version)||!view||view.buffer!==0||!Array.isArray(recipe.steps)||recipe.steps.length>100)
    throw Error('工程中的建模操作记录无效');
  const data=file.bin.subarray(view.byteOffset??0,(view.byteOffset??0)+view.byteLength);
  const base=recipe.version===1?unpack(data):{doc:JSON.parse(data),bin:file.bin.subarray(0,recipe.binLength)};
  return {steps:recipe.steps,base,frames:recipe.frames??[]};
}
export function meshHistory(bytes){return recipe(unpack(bytes))?.steps??[];}
function changeSteps(previous,request,nextNode){
  const steps=structuredClone(previous),{operation,index}=request;
  if(index==null&&steps.length>=100)throw Error('操作已达 100 步');
  if(['deleteObjects','deleteElements'].includes(operation?.type)){
    steps.push(deletionStep(request,nextNode));
    return steps;
  }
  if(operation?.type==='addPrimitive'){
    if(index!=null||request.preview||request.beforeModifiers)throw Error('新增物体只支持直接添加');
    const {shape,position=[0,0,0],node}=operation;
    if(typeof shape!=='string'||!Object.hasOwn(modelTemplates,shape)||!Array.isArray(position)||position.length!==3||!position.every(Number.isFinite))throw Error('几何体类型或位置无效');
    if(node!=null&&(!Number.isSafeInteger(node)||node<0||node>=nextNode))throw Error('添加网格的目标物体无效');
    steps.push(node==null?{type:'addPrimitive',node:nextNode,shape,position}:{type:'addPrimitive',editObject:true,node,shape,position});
    return steps;
  }
  if(!operation||!types.has(operation.type)||!Number.isSafeInteger(operation.node)||operation.node<0)throw Error('建模操作或物体无效');
  const {type,node,primitive=0,triangles:selection,edge,vertices,mm,factor,count,axis,cutter,segments}=operation;
  if(!Number.isSafeInteger(primitive)||primitive<0)throw Error('网格编号无效');
  for(const indices of [selection,edge,vertices])if(indices!==undefined&&(!Array.isArray(indices)||indices.length>250000||
    indices.some(i=>!Number.isSafeInteger(i)||i<0)))throw Error('网格选区无效');
  if(type==='weld'&&(!vertices?.length||!Number.isFinite(mm)||mm<=0))throw Error('请选择顶点并输入大于零的合并距离');
  const uniqueMaterial=operation.uniqueMaterial===true;
  const op={type,node,primitive,triangles:selection,edge,vertices,mm,factor,count,axis,cutter,segments,uniqueMaterial,uvLayout:2};
  if(type==='weld'){
    op.centroid=operation.centroid===true;
    op.useUnselected=operation.useUnselected===true;
    op.sharpEdges=operation.sharpEdges===true;
  }
  if(index==null)steps.push(op);
  else{
    const old=steps[index];
    if(!Number.isInteger(index)||!old||old.type!==type||old.node!==node||old.primitive!==primitive)throw Error('操作记录已变化');
    // Inset width, loop fraction and same-direction extrusion keep face and vertex numbering.
    // A boolean remesh can break that correspondence, including when this node is its cutter.
    const stable=type==='inset'||type==='loop'||type==='extrude'&&Math.sign(mm)===Math.sign(old.mm);
    const unstable=new Set(stable?[]:[node]),changed=new Set([node]);
    for(const later of steps.slice(index+1)){
      if(unstable.has(later.node)&&(later.edge||later.triangles||later.vertices||later.parts))
        throw Error('后续步骤引用了可能改变的网格选区，请先调整该步骤');
      if(later.type==='difference'&&(changed.has(later.cutter)||changed.has(later.node))){
        changed.add(later.node);unstable.add(later.node);
      }
      if(changed.has(later.node)&&later.type==='bevel')unstable.add(later.node);
    }
    steps[index]={...old,mm,factor,count,axis,cutter,segments,uniqueMaterial};
    if(type==='weld')Object.assign(steps[index],{centroid:op.centroid,useUnselected:op.useUnselected,sharpEdges:op.sharpEdges});
  }
  return steps;
}
function transform(mesh,matrix){
  const normal=new Matrix3().getNormalMatrix(matrix),positions=new Set(),normals=new Set();
  for(const face of mesh.faces.values())for(const c of face){
    if(!positions.has(c.p)){c.p.applyMatrix4(matrix);positions.add(c.p);}
    if(c.n&&!normals.has(c.n)){c.n.applyNormalMatrix(normal);normals.add(c.n);}
  }
}
function indexSelection(mesh){
  mesh.triFaces=[];mesh.renderIds=[];
  for(const [id,face] of mesh.faces){
    mesh.renderIds.push(...face.map(c=>c.id));
    for(const tri of triangles(face))mesh.triFaces.push(id);
  }
}
function weldMesh(mesh,op,countOnly){
  const ids=new Set(op.vertices.map(i=>mesh.renderIds[i]));
  if(ids.has(undefined))throw Error('顶点选区已变化，请重新选择');
  const points=new Map(),fixed=new Map(),faces=[];
  for(const [id,face] of mesh.faces){
    for(const c of face){
      if(ids.has(c.id))points.set(c.id,c.p);
      else if(op.useUnselected)fixed.set(c.id,c.p);
    }
    if(!countOnly&&face.some(c=>ids.has(c.id)))faces.push([id,face.map(c=>c.id)]);
  }
  if(points.size!==ids.size)throw Error('选区含未连接到表面的顶点');
  const input={distance:op.mm/1000,centroid:!countOnly&&op.centroid,points:Array.from(points,([id,p])=>[id,p.toArray()]),faces};
  if(op.useUnselected)input.fixed=Array.from(fixed,([id,p])=>[id,p.toArray()]);
  // Recorded welds from before the sharp-edge option kept all corner normals.
  if(!countOnly&&op.sharpEdges!==undefined){
    input.sharp=op.sharpEdges;
    input.marked=mesh.sharpEdges;
    input.shading=Array.from(mesh.faces,([id,face])=>[id,face.map(c=>[c.id,c.n?.toArray()??null])]);
  }
  const native=spawnSync(paintToolsExecutable(),['mesh-weld'],{input:JSON.stringify(input),encoding:'utf8',maxBuffer:64*1024*1024,windowsHide:true});
  if(native.error)throw native.error;
  if(native.status!==0)throw Error(native.stderr.trim()||'网格焊接失败');
  const plan=JSON.parse(native.stdout);
  const targets=new Map(plan.merges);
  const edits=new Map();
  for(const [faceId,i,n] of plan.normals){
    if(!edits.has(faceId))edits.set(faceId,new Map());
    edits.get(faceId).set(i,new Vector3(...n));
  }
  for(const [faceId,changes] of edits){
    const before=mesh.faces.get(faceId);
    const after=before.map((c,i)=>changes.has(i)?{...c,n:changes.get(i)}:c);
    after.sourceTriangles=before.sourceTriangles;
    mesh.faces.set(faceId,after);
  }
  if(mesh.sharpEdges?.length||plan.sharp.length){
    const mapped=(mesh.sharpEdges??[]).map(edge=>edge.map(id=>targets.get(id)??id).sort((a,b)=>a-b));
    mesh.sharpEdges=mapped.concat(plan.sharp);
  }
  for(const [id,indices] of plan.faces){
    if(!indices.length){mesh.faces.delete(id);continue;}
    const before=mesh.faces.get(id),after=indices.map(i=>{
      const c=before[i],target=targets.get(c.id);
      return target==null?c:{...c,id:target,p:fixed.get(target)??points.get(target)};
    });
    if(indices.length===before.length)after.sourceTriangles=before.sourceTriangles;
    mesh.faces.set(id,after);
  }
  if(plan.centers.length){
    const centers=new Map(plan.centers.map(([id,xyz])=>[id,new Vector3(...xyz)]));
    for(const face of mesh.faces.values())for(const c of face){
      if(centers.has(c.id))c.p=centers.get(c.id);
    }
  }
  return {count:targets.size,survivors:new Set(Array.from(ids,id=>targets.get(id)??id))};
}
export async function evaluateMesh(bytes,request,bakedBytes){
  const current=unpack(bytes),previous=recipe(current,request.useCurrentMesh===true&&request.index==null);
  const atlas=request.operation?.type==='uvAtlas',uvEdit=atlas||request.operation?.type==='uvEdit';
  const target=uvEdit&&bakedBytes?unpack(bakedBytes):current;
  if(atlas&&request.preview)return planUVAtlas(target,request.operation,true);
  if(uvEdit&&(request.index!=null||request.beforeModifiers||request.preview))throw Error('UV 调整只能用于当前网格');
  const edits=atlas?planUVAtlas(target,request.operation):uvEdit?planUVEdit(current,request.operation):null;
  const transfer=atlas?uvCorrespondence(edits):undefined;
  if(uvEdit&&!previous)return {bytes:writeUVLayout(target,edits),transfer};
  const steps=uvEdit?previous.steps:changeSteps(previous?.steps??[],request,current.doc.nodes.length);
  const file=previous?.base??current,{doc}=file,baseMetadata=Buffer.from(JSON.stringify(doc));
  const baseBinLength=file.bin.length,templates=await prepareScenePrimitives(file,steps.filter(op=>op.editObject==null));
  const frames=previous?.frames??[],changed=new Map(),hidden=new Set();
  let insert=-1;
  if(request.beforeModifiers&&request.index==null){
    const op=steps.at(-1);
    if(!op.triangles&&!op.edge)throw Error('仅面和边编辑可放在修改器前');
    insert=steps.findIndex(s=>s.node===op.node&&['array','mirror'].includes(s.type));
    if(insert>=0){
      if(steps.slice(insert,-1).some(s=>s.node===op.node&&!['array','mirror'].includes(s.type))||
        frames.some(f=>f.at>insert&&f.changes.some(c=>c.node===op.node))||bakedBytes)
        throw Error('修改器后已有几何编辑或变换，无法把当前选区映射到原件');
      steps.pop();steps.splice(insert,0,op);
      for(const frame of frames)if(frame.at>insert)frame.at++;
    }
  }
  if(bakedBytes){
    const baked=unpack(bakedBytes),changes=[];
    for(const [node,old] of current.doc.nodes.entries()){
      const next=baked.doc.nodes[node];
      if(!next)throw Error('物体层级已变化');
      if(next.matrix&&JSON.stringify(next.matrix)!==JSON.stringify(old.matrix))changes.push({node,matrix:next.matrix});
      if(old.mesh!==next.mesh){
        for(const [i,original] of current.doc.meshes[old.mesh].primitives.entries()){
          const replacement=baked.doc.meshes[next.mesh].primitives[i];
          if(original.attributes.POSITION===replacement.attributes.POSITION)continue;
          const before=loadPart(current,node,i),after=loadPart(baked,node,i),offsets=[];
          const seen=new Set();
          for(const [k,face] of before.faces){
            const newFace=after.faces.get(k);
            for(const c of face){
              if(seen.has(c.id))continue;seen.add(c.id);
              const d=newFace?.find(v=>v.id===c.id);
              if(!d)throw Error('顶点变换与原拓扑不一致');
              if(!c.p.equals(d.p))offsets.push([c.id,c.p.toArray(),d.p.toArray()]);
            }
          }
          if(offsets.length)changes.push({node,primitive:i,offsets});
        }
      }
    }
    if(changes.length)frames.push({at:previous?.steps.length??0,changes});
  }
  if(edits)frames.push({at:steps.length,changes:edits.map(({node,primitive,offsets})=>({node,primitive,uv:offsets}))});
  // Without authored groups, the viewport identifies vertices by accessor row.
  // Follow the same rule for a weld on untouched geometry, including exact duplicates.
  function part(node,i){
    const k=node+':'+i;
    if(!changed.has(k)){
      const first=steps.find(op=>{
        if(op.type==='difference'&&op.cutter===node)return true;
        if(op.node!==node)return false;
        if(op.type==='deleteElements')return op.parts.some(p=>p.primitive===i);
        return op.primitive===i||['mirror','array','difference'].includes(op.type);
      });
      changed.set(k,{node,i,mesh:loadPart(file,node,i,['weld','deleteElements'].includes(first?.type),first?.type==='deleteElements')});
    }
    return changed.get(k).mesh;
  }
  const primitiveCount=node=>Math.max(doc.meshes[doc.nodes[node].mesh].primitives.length,
    ...[...changed.values()].filter(p=>p.node===node).map(p=>p.i+1));
  function reserveAtlas(node,i,mesh){
    const footprints=[],visited=new Set();
    doc.nodes.forEach((obj,id)=>{
      if(obj.mesh==null||hidden.has(id))return;
      for(let k=0;k<primitiveCount(id);k++){
        if(id===node&&k===i)continue;
        const edited=changed.get(id+':'+k)?.mesh;
        if(edited){
          if(edited.material!==mesh.material)continue;
          for(const face of edited.faces.values()){
            if(mesh.legacyAtlas)footprints.push(face.map(c=>c.uv));
            else for(const tri of triangles(face))footprints.push(tri.map(j=>face[j].uv));
          }
        }else{
          const original=doc.meshes[obj.mesh].primitives[k];
          if(visited.has(original)||original.material!==mesh.material)continue;
          visited.add(original);for(const tri of occupiedUv(file,original))footprints.push(tri);
        }
      }
    });
    mesh.reservedUv=footprints;
  }
  function applyFrames(at){
    for(const frame of frames.filter(f=>f.at===at))for(const edit of frame.changes){
      if(edit.uv){
        applyUVFrame(part(edit.node,edit.primitive),edit.uv);
      }else if(edit.matrix){
        const obj=doc.nodes[edit.node];
        if(!obj||edit.matrix.length!==16||!edit.matrix.every(Number.isFinite))throw Error('物体变换记录无效');
        delete obj.translation;delete obj.rotation;delete obj.scale;obj.matrix=edit.matrix;
      }else{
        const mesh=part(edit.node,edit.primitive),moves=new Map();
        for(const [renderId,before,after] of edit.offsets){
          const id=mesh.renderIds[renderId];if(id==null)throw Error('操作栈调整后无法定位已编辑顶点');
          moves.set(id,{before,after});
        }
        for(const [id,face] of mesh.faces)mesh.faces.set(id,face.map(c=>{
          const move=moves.get(c.id);if(!move)return c;
          if(c.p.distanceTo(new Vector3(...move.before))>1e-5)throw Error('修改会与后续顶点变换冲突');
          return {...c,p:new Vector3(...move.after),n:null};
        }));
      }
    }
  }
  let selectedFaces,selectedVertices,selection,mergedCount;
  const editableTemplates=new Map();
  const requestedStep=request.index??steps.length-1;
  for(const [step,op] of steps.entries()){
    applyFrames(step);
    if(op.type==='addPrimitive'&&op.editObject==null){
      op.nodeName=appendScenePrimitive(doc,templates,op);
      if(step===steps.length-1)selection={node:op.node,object:true};
      continue;
    }
    if(op.type==='addPrimitive'){
      const label=modelTemplates[op.shape];
      if(!editableTemplates.has(op.shape))editableTemplates.set(op.shape,unpack(await primitiveGlb(op.shape)));
      const mesh=loadPart(editableTemplates.get(op.shape),0,0,false,true);
      // Scene cursors use Blender Z-up coordinates; registered GLBs use Y-up.
      const [x,y,z]=op.position,offset=new Vector3(x,z,-y);
      const unique=(items,base)=>{
        const names=new Set(items.map(item=>item.name));
        let name=base,n=0;
        while(names.has(name))name=base+'.'+String(++n).padStart(3,'0');
        return name;
      };
      if(op.editObject){
        const object=doc.nodes[op.node];
        if(object?.mesh==null||object.skin!=null||doc.meshes[object.mesh].primitives.some(p=>p.targets))throw Error('请先选择可编辑的静态网格物体');
        op.primitive=primitiveCount(op.node);
        const local=worldMatrix(doc,op.node).invert();
        transform(mesh,local.multiply(new Matrix4().makeTranslation(offset)));
      }else{
        const name=unique(doc.nodes,label);
        const meshIndex=doc.meshes.push({name,primitives:[]})-1;
        op.node=doc.nodes.push({name,mesh:meshIndex,translation:offset.toArray()})-1;
        (doc.scenes[doc.scene??0].nodes??=[]).push(op.node);
        op.primitive=0;
      }
      op.nodeName=doc.nodes[op.node].name;
      const mats=doc.materials??=[];
      const material=editableTemplates.get(op.shape).doc.materials[0],name=unique(mats,label+'材质');
      mesh.material=mats.push({...material,name,extras:{...material.extras,sourceMaterial:name}})-1;
      indexSelection(mesh);
      changed.set(op.node+':'+op.primitive,{node:op.node,i:op.primitive,mesh});
      if(step===steps.length-1)selection={node:op.node,primitive:op.primitive,added:op.editObject?'geometry':'object',triangles:[]};
      continue;
    }
    if(op.type==='deleteObjects'||op.type==='deleteElements'){
      selection=deleteMeshParts(op,{doc,changed,hidden,part,primitiveCount,indexSelection});
      continue;
    }
    let target=part(op.node,op.primitive);
    const world=worldMatrix(doc,op.node);
    op.nodeName=doc.nodes[op.node].name;
    const beforeFaces=new Set(target.faces.values());
    if(step===insert){
      const rows=new Map(),vertices=new Map(),renderedFaces=[],renderedVertices=[];
      target.triFaces.forEach((id,i)=>{if(!rows.has(id))rows.set(id,i);});
      target.renderIds.forEach((id,i)=>{if(!vertices.has(id))vertices.set(id,i);});
      for(const [id,face] of target.faces){
        for(const tri of triangles(face))renderedFaces.push(rows.get(id));
        for(const c of face)renderedVertices.push(vertices.get(c.id));
      }
      if(op.triangles)op.triangles=op.triangles.map(i=>renderedFaces[i]);
      if(op.edge)op.edge=op.edge.map(i=>renderedVertices[i]);
      if((op.triangles??op.edge).includes(undefined))throw Error('请选择原件上的面或边，再同步修改副本');
    }
    target.legacyAtlas=op.uvLayout!==2;
    if(['extrude','inset','bevel','difference'].includes(op.type))reserveAtlas(op.node,op.primitive,target);
    if(step===steps.length-1&&op.triangles)selectedFaces=new Set(op.triangles.map(i=>target.triFaces[i]));
    if(op.type==='weld'){
      const counting=step===requestedStep&&request.preview&&request.countOnly;
      const {count,survivors}=weldMesh(target,op,counting);
      if(step===steps.length-1)selectedVertices=survivors;
      if(counting)return {mergedCount:count,visibleParts:[]};
      if(step===requestedStep){
        mergedCount=count;
        if(!count&&!request.preview&&request.index==null){
          if(request.weldStart!=null)return {mergedCount:0};
          throw Error('当前距离内没有可合并的顶点');
        }
      }
      if(!target.faces.size)throw Error('合并后没有剩余面，请缩小距离');
    }else if(op.type==='difference'){
      const cutter=doc.nodes[op.cutter];
      if(!Number.isInteger(op.cutter)||op.cutter===op.node||!cutter||cutter.children?.length||
        cutter.mesh==null)throw Error('请选择独立实体和叶节点切割体');
      op.cutterName=cutter.name;
      const gather=node=>Array.from({length:primitiveCount(node)},(_,i)=>part(node,i));
      const inputs=gather(op.node),cutters=gather(op.cutter);
      const cutterMesh=cutters.length===1?cutters[0]:combinePrimitives(cutters);
      const matrix=world.clone().invert().multiply(worldMatrix(doc,op.cutter));
      if(inputs.length===1)await subtractMesh(target,cutterMesh,matrix);
      else{
        const merged=combinePrimitives(inputs);
        merged.materials=inputs.map(m=>m.material);merged.legacyAtlas=target.legacyAtlas;merged.reservedUv=target.reservedUv;
        await subtractMesh(merged,cutterMesh,matrix,op.primitive);
        const outputs=inputs.map(m=>({...m,faces:new Map(),affected:new Set(),nextFace:merged.nextFace,nextVertex:merged.nextVertex}));
        for(const [id,face] of merged.faces){
          const slot=outputs[merged.slots.get(id)];slot.faces.set(id,face);if(merged.affected.has(face))slot.affected.add(face);
        }
        // A completely removed material has no legal glTF primitive. Compact the slots for subsequent edits.
        const survivors=outputs.flatMap((m,i)=>m.faces.size?[i]:[]);
        const obj=doc.nodes[op.node],source=doc.meshes[obj.mesh];
        obj.mesh=doc.meshes.push({...source,primitives:survivors.map(i=>structuredClone(source.primitives[i]??{}))})-1;
        inputs.forEach((_,i)=>changed.delete(op.node+':'+i));
        for(const [i,old] of survivors.entries()){
          indexSelection(outputs[old]);changed.set(op.node+':'+i,{node:op.node,i,mesh:outputs[old]});
        }
        target=outputs[survivors[0]];
      }
      hidden.add(op.cutter);
    }else if(['array','mirror'].includes(op.type)){
      const axis=['X','Y','Z'].indexOf(op.axis);if(axis<0)throw Error('局部轴无效');
      const scale=new Vector3().setFromMatrixColumn(world,axis).length();
      const count=primitiveCount(op.node);
      const copies=op.type==='mirror'?2:op.count;
      if(!Number.isInteger(copies)||copies<2||copies>128||op.uniqueMaterial&&count*copies>1024)
        throw Error('阵列数量或独立材质槽数量超出限制');
      let faceBudget=0;
      for(let i=0;i<count;i++)faceBudget+=part(op.node,i).faces.size*copies;
      if(faceBudget>250000)throw Error('阵列或镜像结果超过 25 万个面');
      for(let i=0;i<count;i++){
        const input=part(op.node,i);
        const cloneSlot=copy=>{
          const base=doc.materials?.[input.material]??{},materials=doc.materials??=[];
          const name=(base.name||'材质')+' · '+(step+1)+'-'+copy;
          let label=name,suffix=1;while(materials.some(m=>m.name===label))label=name+'.'+suffix++;
          const material=materials.push({...structuredClone(base),name:label})-1;
          const mesh={faces:new Map(),nextFace:0,nextVertex:0,material},j=primitiveCount(op.node);
          changed.set(op.node+':'+j,{node:op.node,i:j,mesh});return mesh;
        };
        editMesh(input,{...op,mm:op.mm/scale},op.uniqueMaterial?cloneSlot:null);
      }
      for(const entry of changed.values())if(entry.node===op.node)indexSelection(entry.mesh);
    }else{
      const metric=world.clone().setPosition(0,0,0);
      const edit=op.type==='extrude'&&metric.determinant()<0?{...op,mm:-op.mm}:op;
      transform(target,metric);editMesh(target,edit);transform(target,metric.invert());
    }
    if(target.faces.size>250000)throw Error('结果超过 25 万个面');
    if(op.type!=='difference')target.affected=new Set([...target.faces.values()].filter(face=>!beforeFaces.has(face)));
    indexSelection(target);
    if(step===steps.length-1){
      const selected=[];
      if(selectedFaces)target.triFaces.forEach((id,i)=>{if(selectedFaces.delete(id))selected.push(i);});
      selection={node:op.node,primitive:op.primitive,triangles:selected};
      if(selectedVertices){
        selection.vertices=[];
        target.renderIds.forEach((id,i)=>{if(selectedVertices.delete(id))selection.vertices.push(i);});
      }
    }
  }
  applyFrames(steps.length);
  const faceCount=[...changed.values()].filter(p=>p.node===selection?.node).reduce((n,p)=>n+p.mesh.faces.size,0);
  const completeNodes=new Map();
  for(const {node} of changed.values())completeNodes.set(node,(completeNodes.get(node)??0)+1);
  const visibleParts=[...changed.values()].filter(p=>!hidden.has(p.node)).map(p=>({node:p.node,primitive:p.i,mesh:p.mesh,
    replaceNode:completeNodes.get(p.node)===primitiveCount(p.node),materialName:doc.materials?.[p.mesh.material]?.name}));
  if(request.preview)return {faceCount,mergedCount,steps,selection,visibleParts};
  const out=writer(doc,file.bin),privateNodes=new Set();
  for(const {node,i,mesh} of changed.values()){
    const object=doc.nodes[node];
    if(!privateNodes.has(node)&&doc.nodes.some((n,j)=>j!==node&&n.mesh===object.mesh)){
      object.mesh=doc.meshes.push(structuredClone(doc.meshes[object.mesh]))-1;
    }
    privateNodes.add(node);
    const source=doc.meshes[object.mesh].primitives[i]??={},result=encodeMesh(mesh,out);
    Object.assign(source,result,{extras:{...source.extras,...result.extras}});
  }
  for(const scene of doc.scenes)if(scene.nodes)scene.nodes=scene.nodes.filter(n=>!hidden.has(n));
  for(const node of doc.nodes)if(node.children)node.children=node.children.filter(n=>!hidden.has(n));
  doc.asset.extras={...doc.asset.extras,[key]:{version:2,base:out.append(baseMetadata),binLength:baseBinLength,steps,frames}};
  const bytesOut=out.finish((doc,parts)=>{doc.asset.extras[key].digest=sceneDigest(doc,parts);});
  return {bytes:bytesOut,faceCount,mergedCount,steps,selection,visibleParts,transfer};
}
