import {tangentTransform,shellCornerData} from './mesh-corner-data.mjs';
import {transferChannels} from './mesh-surface-transfer.mjs';
import {syncLinks,planStack,moveLocal,geometryFrame,resizeArray,remapEdit} from './mesh-stack.mjs';
import {autoQuad} from './mesh-auto-quad.mjs';
import {cutMeshes} from './mesh-cut.mjs';
import {moveCage} from './mesh-subdivision-cage.mjs';
import {modifierFlags,displayNodes} from './public/modifier-display.mjs';
import {updateLevels,applyLevels} from './mesh-multires.mjs';
import {quadPatch} from './mesh-quad-patch.mjs';
import {repeatPreview,previewIndexedCopies,previewGeometry} from './mesh-preview.mjs';
import {previewCache} from './geometry-preview-cache.mjs';
import {evaluateGraph} from './geometry-graph-eval.mjs';
import {matrixOf,planInstances,shareInstances,realizeInstances} from './geometry-nodes.mjs';
import {makePrivate} from './mesh-material.mjs';
import {rebindStep} from './mesh-rebind.mjs';
import {capacity} from './public/uv-selection-geometry.mjs';
import {patchVertices,replaceTriangles} from './mesh-buffer-edit.mjs';
import {loftMesh} from './mesh-loft.mjs';
import {surfaceGeometry,editNormals,refineStroke,subdivideSlots} from './mesh-refinement.mjs';
import {appendRetopology,appendGenerated} from './mesh-retopology.mjs';
import {Matrix3,Matrix4,Vector2,Vector3} from 'three';
import {spawnSync} from 'node:child_process';
import {paintToolsExecutable} from './paint-tools.mjs';
import {createHash} from 'node:crypto';
import {unpack,writer,loadPart,encodeMesh,worldMatrix,triangles,polygonNormal,reserveOriginalUV} from './mesh-glb.mjs';
import {mixedTransformStep,applyMixedTransform} from './mesh-mixed-transform.mjs';
import {deletionStep,deleteMeshParts} from './mesh-delete.mjs';
import {assemblyTypes,assemblyStep,assembleMesh} from './mesh-assembly.mjs';
import {editAcrossMeshes,metricEdit,joinMarkedParts,splitMaterialSlots} from './mesh-multi-edit.mjs';
import {bevelSelection,editMesh,edgeRows,markerCopies} from './mesh-operators.mjs';
import {combinePrimitives,booleanMesh} from './mesh-boolean.mjs';
import {primitiveGlb} from './primitive-model.mjs';

import {prepareScenePrimitives,appendScenePrimitive,primitiveKey} from './mesh-primitives.mjs';
import {modelTemplates} from './public/model-templates.mjs';
import {copyUVSet,relaxUV,applyUVFrame,planUVEdit,planUVAtlas,writeUVLayout,uvCorrespondence,editCorrespondence} from './mesh-uv.mjs';

const key='arachneHardSurface';
const booleans=['difference','union','intersection'];
import {surfaceModifiers,applySurfaceModifier,clipMirror,modifierParameters} from './mesh-modifiers.mjs';
const modifiers=[...surfaceModifiers,'solidify','mirror','array','subdivide','weightedNormals',...booleans];
const types=new Set(['bisect','knifeProject','quadPatch','autoQuad','vertexBevel','gridFill','extrude','inset','bevel','loop',...modifiers,'weld','setNormals','dynamic','voxel']);
// Sort the glTF object keys before serialization so large numeric face
// and vertex tables go through JSON.stringify without a per-index callback.
function orderedScene(doc){
  const copies=new WeakMap(),pending=[];
  function copy(value){
    if(!value||typeof value!=='object')return value;
    const array=Array.isArray(value);
    if(array&&!value.some(item=>item&&typeof item==='object'))return value;
    if(copies.has(value))return copies.get(value);
    const out=array?new Array(value.length):Object.fromEntries(
      Object.keys(value).filter(k=>k!==key).sort().map(k=>[k,value[k]]));
    copies.set(value,out);pending.push(value);
    return out;
  }
  const result=copy(doc);
  while(pending.length){
    const value=pending.pop(),out=copies.get(value);
    if(Array.isArray(value)){
      for(let i=0;i<value.length;i++)out[i]=copy(value[i]);
    }else for(const name of Object.keys(out))out[name]=copy(out[name]);
  }
  return result;
}
function sceneDigest(doc,parts){
  const hash=createHash('sha256');
  const json=JSON.stringify(orderedScene(doc));
  hash.update(json);for(const chunk of parts)hash.update(chunk);return hash.digest('hex');
}
export {recipe as modelRecipe};
function recipe(file,reset=false){
  const recipe=file.doc.asset.extras?.[key];
  if(recipe==null)return null;
  if(recipe.digest&&recipe.digest!==sceneDigest(file.doc,[file.bin])){
    if(reset){delete file.doc.asset.extras[key];return null;}
    throw Error('操作栈之后源模型已更新。请确认使用当前网格作为新起点，以保留外部修改');
  }
  const view=file.doc.bufferViews[recipe.base];
  if(![1,2].includes(recipe.version)||!view||view.buffer!==0||!Array.isArray(recipe.steps)||recipe.steps.length>32768)
    throw Error('工程中的建模操作记录无效');
  const data=file.bin.subarray(view.byteOffset??0,(view.byteOffset??0)+view.byteLength);
  const base=recipe.version===1?unpack(data):{doc:JSON.parse(data),bin:file.bin.subarray(0,recipe.binLength)};
  // Existing files used the original stack position in painted copy labels.
  // Capture it before any insert, reorder or bake can renumber the steps.
  const steps=recipe.steps.map((op,i)=>op.uniqueMaterial&&['array','mirror'].includes(op.type)&&
    !(Number.isSafeInteger(op.materialStep)&&op.materialStep>0)?{...op,materialStep:i+1}:op);
  return {steps,base,frames:recipe.frames??[]};
}
export function meshHistory(bytes){return recipe(unpack(bytes))?.steps??[];}
function collectDependencies(steps,index,rebind,stable=false){
  const old=steps[index];
  const changed=new Set(old.targets?.map(t=>t.node)??[old.node]),unstable=new Set(stable?[]:changed);
  for(let i=index+1;i<steps.length;i++){
    const later=steps[i];
    if(assemblyTypes.has(later.type)&&later.nodes.some(id=>unstable.has(id))&&
      !['parentObjects','unparentObjects'].includes(later.type))
      throw Error('后续物体操作使用了此网格，请先撤销相关操作');
    // Absolute positions in local edits must follow their copy even when
    // only its spacing changed and the vertex numbers happened to survive.
    if((later.type==='vertexPatch'||later.type==='dynamic'||later.type==='transformGeometry')&&
       (later.targets??[later]).some(t=>t.primitive!==-1&&changed.has(t.node)))rebind.set(i,null);
    if(unstable.has(later.node)&&(later.parts||later.moves&&later.type!=='vertexPatch'||later.cageMoves||later.type==='replaceTriangles'))
      throw Error('第 '+(i+1)+' 步直接依赖旧网格，无法安全重放');
    if(later.targets?.some(t=>unstable.has(t.node))||
      unstable.has(later.node)&&(later.edge||later.triangles||later.vertices))
      rebind.set(i,null);
    if(booleans.includes(later.type)&&(changed.has(later.cutter)||later.cutters?.some(n=>changed.has(n))||changed.has(later.node))){
      changed.add(later.node);unstable.add(later.node);
    }
    if(later.type==='shrinkwrap'&&changed.has(later.cutter))changed.add(later.node);
    if(changed.has(later.node)&&['bevel','autoBevel','decimate'].includes(later.type))unstable.add(later.node);
  }
  rebind.affected=changed;
}
// A parameter change may move rows without changing their identity. Only
// replay deltas through steps that preserve that correspondence. Anything
// remeshing or consuming the object as a cutter needs the old conflict check.
function preservesRows(old,next,move){
  if(!old||move||old.type!==next.type||!!old.disabled!==!!next.disabled||(old.display?.render===false)!==(next.display?.render===false))return false;
  switch(old.type){
    case 'mirror':return !old.clip&&!next.clip&&!!old.uniqueMaterial===!!next.uniqueMaterial;
    case 'array':return old.count===next.count&&!!old.uniqueMaterial===!!next.uniqueMaterial;
    case 'solidify':return old.rim===next.rim;
    case 'subdivide':return old.count===next.count;
    case 'curveDeform':case 'shrinkwrap':case 'weightedNormals':case 'setNormals':return true;
    default:return false;
  }
}
function stableTail(steps,index){
  const node=steps[index].node;
  return steps.slice(index+1).every(s=>{
    if(s.cutter===node||s.cutters?.includes(node)||s.nodes?.includes(node)||s.targets?.some(t=>t.node===node))return false;
    return s.node!==node||s.type==='vertexPatch'||preservesRows(s,s,false);
  });
}
function changeSteps(previous,request,nextNode,rebind,frames,baked){
  const steps=structuredClone(previous),{operation,index}=request;
  // Keep the full editable stack. Never silently bake or drop earlier modifiers.
  if(operation?.type==='cageMove'){
    if(index!=null||request.beforeModifiers)throw Error('控制笼操作顺序无效');
    moveCage(steps,operation,frames,baked);return steps;
  }
  const budget=capacity.steps;
  if(index==null&&steps.length>=budget)throw Error('本机建模栈已达 '+Math.ceil(budget)+' 步，请分段建模');
  if(operation?.type==='multires'){
    if(index!=null||request.beforeModifiers||operation.node>=nextNode)throw Error('请使用雕刻工具切换级别');
    updateLevels(steps,operation,frames,baked);return steps;
  }
  if(operation?.type==='transformGeometry'){
    steps.push(mixedTransformStep(request,nextNode));return steps;
  }
  if(['vertexPatch','replaceTriangles'].includes(operation?.type)){
    const {type,node,primitive,moves,positions,uv,triangles}=operation;
    if(index!=null||request.beforeModifiers||![node,primitive].every(i=>Number.isSafeInteger(i)&&i>=0)||node>=nextNode)
      throw Error('请选择当前网格');
    steps.push(type==='vertexPatch'?{type,node,primitive,moves}:{type,node,primitive,positions,uv,triangles});
    return steps;
  }
  if(assemblyTypes.has(operation?.type)){
    if(index==null)steps.push(assemblyStep(request,nextNode));
    else{
      const old=steps[index];
      if(!Number.isInteger(index)||!['subdivideEdges','bridgeEdges','dissolveEdges'].includes(operation.type)||
          old?.type!==operation.type||old.node!==operation.node)throw Error('操作记录已变化');
      // Only parameters are editable. Reuse the original selection and indexing
      // convention, even when opening an older stack with split UV corners.
      const next=assemblyStep({...request,index:null,operation:{...old,...operation,parts:old.parts}},nextNode);
      collectDependencies(steps,index,rebind);
      if(old.type==='subdivideEdges')old.count=next.count;
      else if(old.type==='dissolveEdges')Object.assign(old,{useVerts:next.useVerts,uvMode:next.uvMode});
      else Object.assign(old,{segments:next.segments,twist:next.twist,ease:next.ease});
    }
    return steps;
  }
  if(['deleteObjects','deleteElements','editLooseEdges'].includes(operation?.type)){
    steps.push(deletionStep(request,nextNode));
    return steps;
  }
  if(operation?.type==='loft'){
    const {sections,segments,count,twist,cap,position}=operation;
    const op={type:'loft',node:nextNode,sections,segments,count,twist,cap:cap===true,position};
    if(index==null)steps.push(op);
    else{
      const old=steps[index];
      if(!Number.isInteger(index)||old?.type!=='loft'||old.node!==operation.node)throw Error('放样记录已变化');
      collectDependencies(steps,index,rebind);
      steps[index]={...op,node:old.node,position:old.position};
    }
    return steps;
  }
  if(operation?.type==='retopology'){
    if(index!=null||request.preview||request.beforeModifiers)throw Error('重拓扑只支持直接创建');
    steps.push({type:'retopology',node:nextNode,points:operation.points,quads:operation.quads});
    return steps;
  }
  if(operation?.type==='addPrimitive'){
    const {scale,segments}=operation;
    if(scale!=null&&(!Number.isFinite(scale)||scale<.0001||scale>10000)||
       segments!=null&&(!Number.isInteger(segments)||segments<3||segments>128||operation.shape==='torus'&&segments%2))throw Error('几何体参数无效');
    if(index!=null){
      const old=steps[index];
      if(!Number.isInteger(index)||old?.type!=='addPrimitive'||old.node!==operation.node||old.shape!==operation.shape)
        throw Error('新增几何体记录已变化');
      collectDependencies(steps,index,rebind);
      Object.assign(old,{scale,segments});
      return steps;
    }
    if(request.preview||request.beforeModifiers)throw Error('新增物体只支持直接添加');
    const {shape,position=[0,0,0],node}=operation;
    if(typeof shape!=='string'||!Object.hasOwn(modelTemplates,shape)||!Array.isArray(position)||position.length!==3||!position.every(Number.isFinite))throw Error('几何体类型或位置无效');
    if(node!=null&&(!Number.isSafeInteger(node)||node<0||node>=nextNode))throw Error('添加网格的目标物体无效');
    steps.push({type:'addPrimitive',node:node??nextNode,...node!=null&&{editObject:true},shape,position,scale,segments,uvLayout:3});
    return steps;
  }
  if(!operation||!types.has(operation.type)||!Number.isSafeInteger(operation.node)||operation.node<0)throw Error('建模操作或物体无效');
  const {type,node,primitive=0,triangles:selection,edge,vertices,mm,factor,count,axis,cutter,segments}=operation;
  if(!Number.isSafeInteger(primitive)||primitive<0)throw Error('网格编号无效');
  for(const indices of [selection,edge,vertices])if(indices!==undefined&&(!Array.isArray(indices)||indices.length>capacity.faces||
    indices.some(i=>!Number.isSafeInteger(i)||i<0)))throw Error('网格选区无效');
  if(type==='weld'&&(!vertices?.length||!Number.isFinite(mm)||mm<=0))throw Error('请选择顶点并输入大于零的合并距离');
  const uniqueMaterial=operation.uniqueMaterial===true;
  const op={type,node,primitive,triangles:selection,edge,vertices,mm,factor,count,axis,cutter,segments,uniqueMaterial,uvLayout:4};
  const params=modifierParameters(operation,request.preview?request.geometryViewer:undefined);
  Object.assign(op,params);
  if(modifiers.includes(type)){
    const flags=modifierFlags(operation.display??steps[index]?.display);
    if(flags)op.display=flags;
  }
  if(type==='quadPatch'&&!selection?.length)throw Error('请选择局部面');
  if(type==='autoQuad')Object.assign(op,{output:nextNode,targetFaces:operation.targetFaces??0,
    curvature:operation.curvature??0,protect:operation.protect!==false,symmetry:operation.symmetry===true});
  if(type==='vertexBevel'){
    if(!Number.isInteger(segments??1)||(segments??1)<1||segments>32)throw Error('顶点倒角段数须在 1 至 32 之间');
    op.roundCorners=true;
  }
  if(type==='gridFill'){
    op.shift=operation.shift??0;
    if(index==null)op.fitGrid=true;
  }
  // Older copy steps retriangulated polygons. Keep their triangle IDs on replay.
  if(index==null&&['array','mirror','solidify','curveDeform','shrinkwrap'].includes(type))op.copyTriangles=true;
  if(index==null&&type==='mirror')op.clipAttributes=true;
  if(index==null&&type==='shrinkwrap')op.targetRelative=true;
  if(index==null&&type==='curveDeform')op.metricBend=true;
  if(index==null&&(type==='extrude'||type==='inset'))op.wallUV=true;
  if(type==='extrude'){
    if(axis!=null&&!['X','Y','Z'].includes(axis))throw Error('挤出轴无效');
    op.method=operation.method??'region';
    if(!['region','normals','individual'].includes(op.method))throw Error('挤出方式无效');
  }
  if(type==='bevel'){
    op.profile=operation.profile??.5;
    op.clampOverlap=operation.clampOverlap!==false;
    // Preserve the original construction when replaying older projects.
    op.localStrip=index==null||steps[index]?.localStrip===true;
    if(index==null){op.openStrip=true;op.loopStrip=true;op.pathStrip=true;op.junctions=true;}
  }
  if(type==='solidify'){
    if(index==null)op.worldThickness=true;
    if(!(Number.isFinite(mm)&&mm>0))throw Error('请输入正厚度');
    op.direction=operation.direction??'in';
    if(!['in','out','both'].includes(op.direction))throw Error('厚度方向无效');
    op.rim=operation.rim!==false;
  }
  if(type==='setNormals'&&(!Array.isArray(axis)||axis.length!==3||!axis.every(Number.isFinite)))throw Error('法线方向无效');
  if(type==='dynamic'){
    if(index!=null||!vertices?.length||!Array.isArray(operation.positions)||operation.positions.length!==3*vertices.length||
       !operation.positions.every(Number.isFinite))throw Error('动态雕刻数据无效');
    op.positions=operation.positions;
  }
  if(type==='voxel'){
    if(index!=null||!Number.isInteger(count)||count<8||count>128)throw Error('体素分辨率无效');
    op.output=nextNode;
    if(operation.bindSpace===true)op.bindSpace=true;
  }
  if(type==='inset'){
    op.individual=operation.individual===true;
    op.outset=operation.outset??false;
    op.depth=operation.depth??0;
    if(typeof op.outset!=='boolean'||!Number.isFinite(op.depth)||Math.abs(op.depth)>1e7)
      throw Error('内插方向或深度无效');
    if(op.individual&&op.outset)throw Error('向外内插需要关闭逐面内插');
    // Unversioned history used independent insets on non-planar surfaces.
    if(index==null)op.regionInset=true;
  }
  if(operation.targets!=null){
    const targets=operation.targets;
    if(!['bevel','extrude','inset','loop','gridFill','weld','quadPatch'].includes(type)||!Array.isArray(targets)||!targets.length||targets.length>1024||
      targets[0]?.node!==node||targets[0]?.primitive!==primitive)throw Error('多网格选区无效');
    const field=type==='weld'?'vertices':type==='bevel'||type==='loop'||type==='gridFill'?'edge':'triangles';
    if(type==='weld'&&new Set(targets.map(t=>t?.node+':'+t?.primitive)).size!==targets.length)
      throw Error('按距离合并不能重复指定同一网格');
    if(type==='gridFill'&&targets.some(t=>t?.node!==node||t?.edge?.length%2))throw Error('栅格填充需要同一物体的完整边界');
    let total=0;
    op.targets=targets.map(({node,primitive,[field]:rows})=>{
      if(!Number.isSafeInteger(node)||node<0||node>=nextNode||!Number.isSafeInteger(primitive)||primitive<0||
        !Array.isArray(rows)||!rows.length||(total+=rows.length)>capacity.faces||rows.some(i=>!Number.isSafeInteger(i)||i<0))
        throw Error('多网格选区无效');
      return {node,primitive,[field]:rows};
    });
  }
  if(type==='weld'){
    op.centroid=operation.centroid===true;
    op.useUnselected=operation.useUnselected===true;
    op.sharpEdges=operation.sharpEdges===true;
  }
  // A new copy can occupy an earlier copy's original stack position after a bake.
  if(uniqueMaterial&&['array','mirror'].includes(type)&&!steps[index]?.materialStep){
    op.materialStep=(index??steps.length)+1;
    const reserved=new Set(steps.map(s=>s.materialStep));
    while(reserved.has(op.materialStep))op.materialStep++;
  }
  if(index==null)steps.push(op);
  else{
    const old=steps[index];
    if(old?.type==='geometryNodes'&&index<steps.length-1&&!!old.shared!==!!op.shared)
      throw Error('后续操作依赖实例编号，请保留原来的共享方式');
    if(!Number.isInteger(index)||!old||old.type!==type||old.node!==node||old.primitive!==primitive)throw Error('操作记录已变化');
    // Inset width, loop fraction and same-direction extrusion keep face and vertex numbering.
    // A boolean remesh can break that correspondence, including when this node is its cutter.
    const rowEdit=preservesRows(old,{...op,disabled:operation.disabled===true},request.move)&&stableTail(steps,index);
    const stable=rowEdit||type==='setNormals'||type==='weightedNormals'&&!request.move||type==='inset'&&!!old.individual===!!op.individual||type==='loop'&&(count??1)===(old.count??1)||type==='extrude'&&(old.method??'region')===op.method&&Math.sign(mm)===Math.sign(old.mm);
    collectDependencies(steps,index,rebind,stable);
    steps[index]={...old,mm,factor,count,axis,cutter,segments,uniqueMaterial,...params};
    if(op.materialStep)steps[index].materialStep=op.materialStep;
    else if(!uniqueMaterial)delete steps[index].materialStep;
    if(type==='vertexBevel')steps[index].roundCorners=true;
    if(type==='gridFill')steps[index].shift=op.shift;
    if(type==='extrude')steps[index].method=op.method;
    if(type==='bevel')Object.assign(steps[index],{profile:op.profile,clampOverlap:op.clampOverlap});
    if(type==='solidify')Object.assign(steps[index],{direction:op.direction,rim:op.rim});
    if(type==='inset')Object.assign(steps[index],{individual:op.individual,outset:op.outset,depth:op.depth});
    if(modifiers.includes(type)){
      steps[index].disabled=operation.disabled===true;
      if(op.display)steps[index].display=op.display;else delete steps[index].display;
      syncLinks(steps,index,frames,baked);
      const move=request.move??0;
      if(move!==0){
        const other=steps[index+move];
        if([-1,1].includes(move)&&other&&(other.node!==node||frames.some(f=>f.changes.some(c=>c.node===node&&(c.uv||c.offsets)))))
          return moveLocal(steps,index,move,frames);
        if(old.cageMoves||other?.cageMoves||![-1,1].includes(move)||!modifiers.includes(other?.type)||other.node!==node)
          throw Error('只能与相邻的同物体修改器交换顺序');
        [steps[index],steps[index+move]]=[other,steps[index]];
      }
    }
    if(type==='weld')Object.assign(steps[index],{centroid:op.centroid,useUnselected:op.useUnselected,sharpEdges:op.sharpEdges});
  }
  return steps;
}
function transform(mesh,matrix){
  const normal=new Matrix3().getNormalMatrix(matrix),positions=new Set(),normals=new Set();
  const orient=tangentTransform(matrix),tangents=new Set();
  for(const face of mesh.faces.values())for(const c of face){
    if(!positions.has(c.p)){c.p.applyMatrix4(matrix);positions.add(c.p);}
    if(c.n&&!normals.has(c.n)){c.n.applyNormalMatrix(normal);normals.add(c.n);}
    if(c.extra?.TANGENT&&!tangents.has(c)){c.extra=orient(c.extra);tangents.add(c);}
  }
}
function indexSelection(mesh){
  mesh.triFaces=[];mesh.renderIds=[];
  for(const [id,face] of mesh.faces){
    mesh.renderIds.push(...face.map(c=>c.id));
    for(const tri of triangles(face))mesh.triFaces.push(id);
  }
}
function prepareWeld(mesh,op,countOnly){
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
  return {mesh,ids,points,fixed,input};
}
function weldPlans(jobs){
  const batch=jobs.length>1;
  const input=batch?jobs.map(job=>job.input):jobs[0].input;
  const native=spawnSync(paintToolsExecutable(),[batch?'mesh-weld-batch':'mesh-weld'],{input:JSON.stringify(input),encoding:'utf8',maxBuffer:64*1024*1024,windowsHide:true});
  if(native.error)throw native.error;
  if(native.status!==0)throw Error(native.stderr.trim()||'网格焊接失败');
  const result=JSON.parse(native.stdout);
  return batch?result:[result];
}
function applyWeld({mesh,ids,points,fixed},plan){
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
  if(mesh.seams)mesh.seams=mesh.seams.map(edge=>edge.map(id=>targets.get(id)??id).sort((a,b)=>a-b));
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
  return new Set(Array.from(ids,id=>targets.get(id)??id));
}
// Keep one bounded checkpoint before the moving slider. The document is
// reloaded on each request, so exclude every operation that edits its scene
// graph, creates materials or hides operands. Keys use immutable GLB identity.
const checkpointTypes=new Set(['inset','extrude','bevel','vertexBevel','gridFill','loop','solidify',
  'array','mirror','curveDeform','shrinkwrap','weightedNormals','setNormals','subdivide','autoBevel','decimate','vertexPatch']);
// These modifiers neither read other objects nor allocate shared atlas space.
// Cache only final preview buffers. Never feed a packed result into an edit.
const localPreviewTypes=new Set(['array','mirror','weightedNormals','subdivide','curveDeform','decimate']);
function cacheIndependentParts(session,bytes,request,node,visibleParts,selection){
  const binary=request.previewEncoding==='binary32',parts=new Map();
  let left=Math.min(32*1024**2,capacity.memoryMiB*1024**2/128);
  for(const p of visibleParts){
    if(p.node===node)continue;
    const packed=previewGeometry(p.mesh,true,binary);
    for(const v of Object.values(packed))left-=typeof v==='string'?2*v.length:v.byteLength??0;
    if(left<0)return;
    if(!parts.has(p.node))parts.set(p.node,[]);
    const {mesh,...info}=p;
    parts.get(p.node).push({info:{...info,packed},faces:mesh.faces.size});
    p.packed=structuredClone(packed);
  }
  session.independent={bytes,index:request.index,encoding:request.previewEncoding,parts,selection:structuredClone(selection)};
}
function copyCheckpoint(parts){
  const next=new Map();
  for(const [key,p] of parts)next.set(key,{...p,mesh:copyCage(p.mesh)});
  return next;
}
function copyCage(mesh){
  const faces=new Map(),affected=mesh.affected&&new Set();
  for(const [id,face] of mesh.faces){
    const copy=face.map(c=>({...c,p:c.p.clone(),n:c.n?.clone(),uv:c.uv.clone()}));
    if(face.sourceTriangles)copy.sourceTriangles=face.sourceTriangles;
    faces.set(id,copy);
    if(mesh.affected?.has(face))affected.add(copy);
  }
  return {...mesh,faces,affected,renderIds:mesh.renderIds.slice(),triFaces:mesh.triFaces.slice(),
    sharpEdges:mesh.sharpEdges?.map(e=>e.slice()),seams:mesh.seams?.map(e=>e.slice()),
    reservedUv:undefined,reservedCells:undefined,extraCharts:undefined};
}
// Only an untouched GLB with a single GPU copy operation can bypass
// process serialization. Do not evaluate a recipe or a topology edit here.
export function directCopyPreview(bytes,request){
  if(!request.preview||request.previewEncoding!=='binary32'||request.gpuInstances!==true||
     !['mirror','array'].includes(request.operation?.type)||request.index!=null||request.stack||
     request.beforeModifiers||request.displayMode!=null||request.history||request.uvMaterial!=null||
     bytes.length<28||bytes.readUInt32LE(12)>1024*1024)return;
  const file=unpack(bytes),{doc}=file;
  if(doc.asset.extras?.[key]!=null)return;
  const [op]=changeSteps([],request,doc.nodes.length,new Map(),[],false);
  if(op.display)return;
  const parts=doc.meshes[doc.nodes[op.node]?.mesh]?.primitives;
  if(parts?.length!==1)return;
  const {attributes,indices}=parts[0];
  // Keep large, strided and non-native representations on the isolated worker.
  if(!(doc.accessors[indices]?.count<=3000000))return;
  for(const id of [indices,attributes.POSITION,attributes.NORMAL,attributes.TEXCOORD_0]){
    const a=doc.accessors[id],view=doc.bufferViews[a?.bufferView];
    if(!view||view.byteStride||a.sparse||a.normalized||
       (id!==indices&&a.componentType!==5126))return;
  }
  const result=previewIndexedCopies(file,op,true);
  if(!result)return;
  const {packed,...part}=result.visibleParts[0];
  return {parts:[{...part,...packed}],faceCount:result.faceCount};
}

function appendBakedFrame(current,bakedBytes,request,frames,at){
  if(bakedBytes){
    const baked=unpack(bakedBytes),changes=[];
    if(baked.doc.nodes.length!==current.doc.nodes.length)throw Error('物体层级已变化');
    for(const [node,old] of current.doc.nodes.entries()){
      const next=baked.doc.nodes[node];
      if(!next)throw Error('物体层级已变化');
      if(next.matrix&&JSON.stringify(next.matrix)!==JSON.stringify(old.matrix))changes.push({node,matrix:next.matrix});
      if(old.mesh!==next.mesh){
        if(old.mesh==null||next.mesh==null||current.doc.meshes[old.mesh].primitives.length!==baked.doc.meshes[next.mesh].primitives.length)
          throw Error('顶点变换与原拓扑不一致');
        for(const [i,original] of current.doc.meshes[old.mesh].primitives.entries()){
          const replacement=baked.doc.meshes[next.mesh].primitives[i];
          if(original.attributes.POSITION===replacement.attributes.POSITION)continue;
          // A centerline snap may make separate corners coincident before
          // the weld runs. Match them by stable accessor row across the bake.
          const welding=request.operation?.type==='weld';
          const before=loadPart(current,node,i,welding),after=loadPart(baked,node,i,welding),offsets=[];
          if(before.faces.size!==after.faces.size)throw Error('顶点变换与原拓扑不一致');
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
    if(changes.length)frames.push({at,changes});
  }
}

export async function evaluateMesh(bytes,request,bakedBytes,session,trace){
  if(request.stack){
    if(request.operation||request.index!=null||request.preview)throw Error('请单独执行修改器操作');
    const current=unpack(bytes),previous=recipe(current),{node}=request.stack;
    if(!previous)throw Error('修改器记录已变化');
    appendBakedFrame(current,bakedBytes,request,previous.frames,previous.steps.length);
    const {steps,bake,frames,bakeFrames}=planStack(previous,request.stack,capacity.steps);
    let base=previous.base;
    if(bake){
      const prefix=await replayMesh(bytes,{[stackState]:{base,steps:bake,frames:bakeFrames,bake:true,bakingNode:node}});
      if(!steps.length&&!frames.length)return prefix;
      base=unpack(prefix.bytes);
    }
    const result=await replayMesh(bytes,{[stackState]:{base,steps,frames,bake:!steps.length}},null,null,null,null,trace);
    result.selection={node,primitive:0,object:true,triangles:[]};
    return result;
  }
  return replayMesh(bytes,request,bakedBytes,null,session,null,trace);
}
const stackState=Symbol('validated stack');
// Run a cold viewport replay in isolation. Never evict the live slider checkpoint.
export async function measureViewportSteps(bytes,measure){
  return replayMesh(bytes,{preview:true,displayMode:'viewport'},null,null,null,measure);
}
async function replayMesh(bytes,request,bakedBytes,capture,session,measure,trace){
  const binary=request.previewEncoding==='binary32';
  const current=unpack(bytes),previous=request[stackState]??recipe(current,request.useCurrentMesh===true&&request.index==null);
  const relax=request.operation?.type==='uvRelax';
  const set=request.operation?.set??0,copy=request.operation?.type==='uvCopy';
  const atlas=request.operation?.type==='uvAtlas',uvEdit=copy||atlas||relax||request.operation?.type==='uvEdit';
  const target=uvEdit&&bakedBytes?unpack(bakedBytes):current;
  if(relax&&request.preview)return relaxUV(current,request.operation,target,request.uvSize??[4096,4096],request.uvAdaptive===true);
  if(relax)request={...request,operation:relaxUV(current,request.operation,target)};
  if(atlas&&request.preview)return planUVAtlas(target,request.operation,true);
  if(uvEdit&&(request.index!=null||request.beforeModifiers||request.preview))throw Error('UV 调整只能用于当前网格');
  const edits=copy?copyUVSet(target,request.operation,!!previous):atlas?planUVAtlas(target,request.operation):uvEdit?planUVEdit(current,request.operation):null;
  // The shared paint lookup is normalized to 1001. Other tiles can opt
  // into independent PNG transfer after planUVAtlas validates consent.
  const coordinatesOnly=atlas&&!request.operation.transferTile&&(request.operation.tile>1001||request.operation.flatten===true);
  const transfer=set||copy||coordinatesOnly?undefined:atlas?uvCorrespondence(edits):uvEdit&&(request.operation.keepPaint===true||request.operation.transferTile===true)?
    editCorrespondence(current,request.operation.material,edits):undefined;
  if(uvEdit&&!previous)return {bytes:writeUVLayout(target,edits,set),transfer};
  const rebind=capture??new Map();
  const lastCapture=capture&&Array.from(capture.keys()).at(-1);
  const display=request.displayMode;
  if(display!=null&&(!request.preview||!['viewport','edit','cage'].includes(display)||request.operation||!previous))
    throw Error('修改器显示仅支持预览现有操作栈');
  // Include live viewport edits in the same per-object checks as saved edits.
  if(bakedBytes&&request.index!=null&&modifiers.includes(previous?.steps[request.index]?.type)){
    appendBakedFrame(current,bakedBytes,request,previous.frames,previous.steps.length);
    bakedBytes=null;
  }
  const steps=request[stackState]||capture||uvEdit||display?previous.steps:changeSteps(previous?.steps??[],request,current.doc.nodes.length,rebind,previous?.frames??[],!!bakedBytes);
  const overrides=display&&displayNodes(steps,display);
  if(display==='cage'&&(!binary||steps.at(-1)?.type!=='subdivide'))throw Error('需要末级细分曲面');
  const channel=display==='cage'?'render':display??(request.preview&&!capture?'viewport':'render');
  if(binary&&request.preview&&!steps[0]?.display&&!previous&&!bakedBytes&&!capture&&!request.beforeModifiers&&
      steps.length===1&&['mirror','array'].includes(steps[0].type)){
    const result=previewIndexedCopies(current,steps[0],request.gpuInstances===true);
    if(result)return {...result,steps};
  }
  if(!capture&&rebind.size){
    if(request.move&&rebind.has(request.index+request.move))throw Error('无法将修改器移过依赖其结果的选区');
    if(bakedBytes||previous.frames.some(f=>f.at>request.index&&f.changes.some(c=>!c.matrix&&rebind.affected.has(c.node))))
      throw Error('后续变换或 UV 记录需要原拓扑，无法安全重放');
    await replayMesh(bytes,{},null,rebind);
  }
  const file=previous?.base??current,{doc}=file,baseMetadata=Buffer.from(JSON.stringify(doc));
  const baseBinLength=file.bin.length,templates=await prepareScenePrimitives(file,steps.filter(op=>op.editObject==null));
  const frames=previous?.frames??[],changed=new Map(),hidden=new Set();
  const updating=request.index!=null&&preservesRows(previous?.steps[request.index],steps[request.index],request.move)&&stableTail(steps,request.index);
  let rebaseRows=updating;
  if(request.index!=null&&!updating){
    const old=previous?.steps[request.index];
    // Array copies are appended in source face order. A shorter array is
    // accepted only when applyUVFrame can still verify every edited corner.
    const next=steps[request.index];
    const retainRows=(!!request.move&&modifiers.includes(old?.type))||(!request.move&&old?.type==='array'&&next?.type==='array'&&
      !old.uniqueMaterial&&!next.uniqueMaterial&&!old.disabled&&!next.disabled&&
      old.display?.render!==false&&next.display?.render!==false&&
      steps.slice(request.index+1).every(s=>s.node!==old.node?s.cutter!==old.node&&!s.cutters?.includes(old.node)&&
        !s.nodes?.includes(old.node)&&!s.targets?.some(t=>t.node===old.node):
        ['weightedNormals','curveDeform','array','mirror'].includes(s.type)&&!s.clip&&!s.uniqueMaterial));
    if(retainRows&&!request.move&&frames.length&&old.count!==next.count)
      resizeArray(previous.steps,frames,request.index,next.count);
    rebaseRows=retainRows&&!request.move;
    if(old&&(old.type==='addPrimitive'||old.type==='loft'||modifiers.includes(old.type))&&
       (bakedBytes||frames.some(f=>f.at>Math.min(request.index,request.index+(request.move??0))&&geometryFrame(f,old.node,retainRows))))
      throw Error('修改器之后已有变换或 UV 编辑，请先撤销相关操作');
  }
  let insert=-1;
  if(request.beforeModifiers&&request.index==null){
    const op=steps.at(-1);
    if(op.targets)throw Error('多网格编辑请使用当前网格范围');
    if(!op.triangles&&!op.edge)throw Error('仅面和边编辑可放在修改器前');
    insert=steps.findIndex(s=>s.node===op.node&&['array','mirror'].includes(s.type));
    if(insert>=0){
      if(steps.slice(insert,-1).some(s=>(s.node===op.node||s.nodes?.includes(op.node))&&!['array','mirror'].includes(s.type))||
        frames.some(f=>f.at>insert&&f.changes.some(c=>c.node===op.node))||bakedBytes)
        throw Error('修改器后已有几何编辑或变换，无法把当前选区映射到原件');
      steps.pop();steps.splice(insert,0,op);
      for(const frame of frames)if(frame.at>insert)frame.at++;
    }
  }
  appendBakedFrame(current,bakedBytes,request,frames,previous?.steps.length??0);
  // Stationary UV slots participate in paint transfer but must not trigger
  // a topology rewrite or create a modifier dependency on unrelated objects.
  if(edits)frames.push({at:steps.length,changes:edits.filter(e=>!e.unchanged).map(({node,primitive,offsets})=>({
    node,primitive,uv:offsets??[],...set&&{set},...copy&&{from:request.operation.from??0}
  }))});
  // Without authored groups, the viewport identifies vertices by accessor row.
  // Follow the same rule for a weld on untouched geometry, including exact duplicates.
  function part(node,i,frameOnly=false){
    const k=node+':'+i;
    if(!changed.has(k)){
      const first=steps.find(op=>{
        if(booleans.includes(op.type)&&(op.cutter===node||op.cutters?.includes(node)))return true;
        if(assemblyTypes.has(op.type))return op.nodes.includes(node)&&!['duplicateObjects','parentObjects','unparentObjects'].includes(op.type);
        if((op.type==='weld'||op.type==='transformGeometry')&&op.targets)return op.targets.some(t=>t.node===node&&t.primitive===i);
        if(op.node!==node)return false;
        if(op.type==='deleteElements')return op.parts.some(p=>p.primitive===i);
        return op.primitive===i||modifiers.includes(op.type);
      });
      const assembly=assemblyTypes.has(first?.type);
      changed.set(k,{node,i,mesh:loadPart(file,node,i,(assembly&&!first.geometricEdges&&first.type!=='subdivideEdges')||['weld','deleteElements','vertexPatch','transformGeometry','replaceTriangles'].includes(first?.type),assembly||first?.type==='deleteElements'||steps.some(s=>s.type==='addPrimitive'&&!s.editObject&&s.node===node))});
      if(frameOnly){
        const position=doc.meshes[doc.nodes[node].mesh].primitives[i].attributes.POSITION;
        changed.get(k).mesh.framePosition=node+':'+position;
      }
    }
    const mesh=changed.get(k).mesh;
    // Only frame edits guarantee the original cross-slot vertex IDs.
    if(!frameOnly&&mesh?.framePosition!=null)delete mesh.framePosition;
    return mesh;
  }
  const primitiveCount=node=>Math.max(doc.meshes[doc.nodes[node].mesh].primitives.length,
    ...[...changed.values()].filter(p=>p.node===node).map(p=>p.i+1));
  // Only a single, unchanged material partition may reuse other parts' UVs.
  // For mixed targets only cache geometry. Recompute UV occupancy for each slot.
  const last=steps.at(-1);
  const simple=!bakedBytes&&!capture&&!frames.length&&!uvEdit&&request.index==null&&insert<0&&last&&
    steps.every(s=>!s.targets&&s.node===last.node&&s.primitive===last.primitive&&
      ['extrude','inset','bevel','loop'].includes(s.type));
  let memo=simple&&(request.preview&&session?session:{});
  const slot=simple&&last.node+':'+last.primitive;
  if(memo&&(memo.source!==bytes||memo.slot!==slot)){memo.source=bytes;memo.slot=slot;memo.cage=null;memo.cells=null;}
  function reserveAtlas(node,i,mesh,version){
    if(version===4){
      mesh.atlasPlan={isolate:new Set(),fine:name=>reserveChannel(node,i,mesh,name,512)};
    }
    const sample=mesh.faces.values().next().value?.[0];
    const channels=Object.keys(sample?.extra??{}).filter(k=>k.startsWith('TEXCOORD_'));
    mesh.extraCharts={};
    for(const name of channels){
      mesh.extraCharts[name]=reserveChannel(node,i,mesh,name);
    }
    if(memo?.cells){mesh.reservedCells=memo.cells;mesh.reservedUv=[];return;}
    const {cells,footprints}=reserveChannel(node,i,mesh);
    mesh.reservedUv=footprints;
    mesh.reservedCells=cells;
    if(memo)memo.cells=cells;
  }
  // Split only generated charts. Never repack, resample or overwrite painted texels.
  function finishAtlas(node,mesh,plan=mesh.atlasPlan){
    delete mesh.atlasPlan;
    if(!plan?.isolate.size)return;
    const faces=new Map();
    for(const [id,f] of mesh.faces)if(plan.isolate.has(f[0].uv)){
      faces.set(id,f);mesh.faces.delete(id);
    }
    if(!faces.size)return;
    const materials=doc.materials??=[];
    // Registration records the material label. Set it before computing the
    // stack digest and keep isolated walls separate from any existing paint.
    let serial=materials.length+1,name;
    do name='新增面 '+serial++;while(materials.some(m=>m.name===name||m.extras?.sourceMaterial===name));
    const material=materials.push({name,extras:{sourceMaterial:name},pbrMetallicRoughness:{
      baseColorFactor:[.8,.8,.8,1],metallicFactor:0,roughnessFactor:1}})-1;
    if(mesh.faces.size){
      const i=primitiveCount(node);
      const slot={faces,material,nextFace:mesh.nextFace,nextVertex:mesh.nextVertex,affected:new Set(faces.values())};
      indexSelection(slot);
      changed.set(node+':'+i,{node,i,mesh:slot});
    }else{mesh.material=material;mesh.faces=faces;}
    // A one-slot preview checkpoint cannot reproduce the extra material or its faces.
    if(memo){memo.cage=null;memo.cells=null;memo=null;}
    isolatedUV=true;
  }
  function reserveChannel(node,i,mesh,name,width=128){
    const cells=new Uint8Array(width*width);
    const point=c=>name?new Vector2(...c.extra[name]):c.uv;
    const footprints=[],visited=new Set();
    doc.nodes.forEach((obj,id)=>{
      if(obj.mesh==null||hidden.has(id))return;
      for(let k=0;k<primitiveCount(id);k++){
        if(id===node&&k===i)continue;
        const edited=changed.get(id+':'+k)?.mesh;
        if(edited){
          if(edited.material!==mesh.material)continue;
          for(const face of edited.faces.values()){
            if(name&&!face[0].extra?.[name])continue;
            if(mesh.legacyAtlas)footprints.push(face.map(point));
            else for(const tri of triangles(face))footprints.push(tri.map(j=>point(face[j])));
          }
        }else{
          const original=doc.meshes[obj.mesh].primitives[k];
          if(visited.has(original)||original.material!==mesh.material)continue;
          visited.add(original);reserveOriginalUV(file,original,cells,name);
        }
      }
    });
    return {cells,footprints};
  }
  // The parent transforms needed by a local bake must remain unbaked for
  // other branches. Only borrow them while evaluating this object's prefix.
  const borrowed=new Map(),bakingNode=request[stackState]?.bakingNode;
  function applyFrames(at){
    for(const frame of frames.filter(f=>f.at===at))for(const edit of frame.changes){
      if(edit.uv){
        const mesh=part(edit.node,edit.primitive);
        remapEdit(edit,mesh);
        applyUVFrame(mesh,edit.uv,edit.set,edit.from,doc.materials?.[mesh.material]);
      }else if(edit.matrix){
        if(bakingNode!=null&&edit.node!==bakingNode&&!borrowed.has(edit.node)){
          borrowed.set(edit.node,doc.nodes[edit.node]);
          doc.nodes[edit.node]={...doc.nodes[edit.node]};
        }
        const obj=doc.nodes[edit.node];
        if(!obj||edit.matrix.length!==16||!edit.matrix.every(Number.isFinite))throw Error('物体变换记录无效');
        delete obj.translation;delete obj.rotation;delete obj.scale;obj.matrix=edit.matrix;
      }else{
        const mesh=part(edit.node,edit.primitive),moves=new Map();
        const rebase=remapEdit(edit,mesh)||rebaseRows&&at>request.index&&edit.node===steps[request.index].node;
        const baseline=new Set();
        for(const offset of edit.offsets){
          const id=mesh.renderIds[offset[0]];
          if(id==null||moves.has(id))throw Error('操作栈调整后无法定位已编辑顶点');
          moves.set(id,offset);
        }
        for(const [id,face] of mesh.faces){
          if(!face.some(c=>moves.has(c.id)))continue;
          const next=face.map(c=>{
            const move=moves.get(c.id);if(!move)return c;
            if(rebase&&!baseline.has(c.id)){
              const delta=new Vector3(...move[2]).sub(new Vector3(...move[1]));
              move[1]=c.p.toArray();move[2]=c.p.clone().add(delta).toArray();
            }
            if(c.p.distanceTo(new Vector3(...move[1]))>1e-5)throw Error('修改会与后续顶点变换冲突');
            baseline.add(c.id);
            return {...c,p:new Vector3(...move[2]),n:null};
          });
          if(face.sourceTriangles)next.sourceTriangles=face.sourceTriangles;
          if(rebase)for(const tri of triangles(next))polygonNormal(tri.map(i=>next[i]));
          mesh.faces.set(id,next);
        }
        if(baseline.size!==moves.size)throw Error('调整后有顶点丢失，已保留原操作栈');
      }
    }
  }
  const materialFragments=new Map();
  let selectedFaces,selectedVertices,selection,mergedCount,bevelMm,copies,materialCopies,temporaryUV,bindingFrames;
  let sharedFaces,isolatedUV,geometryDebug;
  const hasProvisionalCharts=()=>{
    for(const {mesh} of changed.values())if(mesh?.temporaryUV)return true;
  };
  const editableTemplates=new Map();
  const requestedStep=request.index??steps.length-1;
  const activeNode=steps[requestedStep]?.node;
  const cacheable=!display&&session&&request.preview&&!steps[requestedStep]?.link&&!simple&&!capture&&!frames.length&&!bakedBytes&&!uvEdit&&
    !rebind.size&&!request.move&&!request.useCurrentMesh&&insert<0;
  const independent=cacheable&&request.index!=null&&(binary||request.previewEncoding==='indexed32')&&
    steps.some((s,i)=>i>requestedStep&&s.node!==activeNode)&&
    steps.every(s=>localPreviewTypes.has(s.type)&&!s.uniqueMaterial&&!s.link&&!s.cageMoves&&!s.targets&&s.cutter==null);
  const saved=independent&&session.independent;
  const hit=saved&&saved.bytes===bytes&&saved.index===requestedStep&&saved.encoding===request.previewEncoding;
  if(session&&!hit)session.independent=null;
  const reusable=cacheable&&!independent&&requestedStep>0&&
    steps.slice(0,requestedStep).every(s=>checkpointTypes.has(s.type)&&!s.uniqueMaterial);
  const cached=reusable&&session.prefix?.bytes===bytes&&session.prefix.at===requestedStep;
  if(cached){
    for(const [k,value] of copyCheckpoint(session.prefix.parts))changed.set(k,value);
  }else if(session)session.prefix=null;
  for(const [step,op] of steps.entries()){
    measure?.finish();
    if(hit&&op.node!==activeNode){
      // Preserve insertion order and part counts used by GPU fast paths.
      for(const cachedPart of saved.parts.get(op.node)){
        const i=cachedPart.info.primitive,k=op.node+':'+i;
        if(!changed.has(k))changed.set(k,{node:op.node,i,cachedPart});
      }
      op.nodeName=doc.nodes[op.node].name;
      if(step===steps.length-1)selection=structuredClone(saved.selection);
      continue;
    }
    if(cached&&step<requestedStep)continue;
    if(reusable&&!cached&&!isolatedUV&&step===requestedStep){
      let faces=0,rows=0;
      for(const {mesh} of changed.values()){faces+=mesh.faces.size;rows+=mesh.renderIds.length;}
      if(faces<=50000&&rows<=200000)session.prefix={bytes,at:step,parts:copyCheckpoint(changed)};
    }
    if(memo?.cage&&step<requestedStep)continue;
    if(memo&&step===requestedStep&&request.preview&&session&&step>0){
      const {node,primitive:i}=op;
      if(memo.cage)changed.set(slot,{node,i,mesh:copyCage(memo.cage)});
      else {
        const mesh=part(node,i);
        if(mesh.faces.size<=50000&&mesh.renderIds.length<=200000)memo.cage=copyCage(mesh);
      }
    }
    // Only warn for the operation being edited, not earlier steps replayed
    // after the user has already packed the UVs.
    if(step===requestedStep)for(const {mesh} of changed.values())if(mesh?.temporaryUV)delete mesh.temporaryUV;
    if(step===requestedStep+1)temporaryUV=hasProvisionalCharts();
    applyFrames(step);
    measure?.start(step,op);
    if(rebind.has(step)){
      const anchors=rebindStep(op,step,part,rebind.get(step),!!capture,request.recoverSelection===true);
      if(capture){
        rebind.set(step,anchors);
        if(step===lastCapture)return;
      }
    }
    if(op.type==='geometryNodes'&&op.shared&&(op.display||op.disabled)&&
       (step<steps.length-1||op.display||frames.some(f=>f.at>step)))
      throw Error('共享实例需要统一显示，且不能停用被后续步骤引用的物体');
    if(modifiers.includes(op.type)&&(op.disabled||op.display?.[channel]===false)){
      const inputs=Array.from({length:primitiveCount(op.node)},(_,i)=>part(op.node,i));
      if(op.type==='subdivide'&&!op.disabled&&op.cageMoves)subdivideSlots(inputs,{...op,count:0});
      if(step===steps.length-1)selection={node:op.node,object:true};
      continue;
    }
    if(step===(insert>=0?insert:requestedStep))trace?.region?.(op,part,primitiveCount,insert<0?null:steps.slice(insert+1));
    if(assemblyTypes.has(op.type)){
      const result=assembleMesh(op,{file,doc,changed,hidden,part,primitiveCount,indexSelection,transform,reserveAtlas});
      if(step<steps.length-1&&op.type==='duplicateObjects'){
        for(const {from,node} of result.copies){
          if(materialFragments.has(from))materialFragments.set(node,new Map(materialFragments.get(from)));
        }
      }
      if((uvEdit||step<steps.length-1)&&op.type==='assignMaterial'){
        // Keep original slot identity for rig remaps without persisting a
        // second copy of the material plan in the model or the recipe.
        for(const {primitive,slot} of result.bindingFrames.fragments){
          if(!materialFragments.has(op.node))materialFragments.set(op.node,new Map());
          const aliases=materialFragments.get(op.node);
          aliases.set(slot,aliases.get(primitive)??primitive);
        }
      }
      if(step===steps.length-1){
        selection=result.selection;bindingFrames=result.bindingFrames;
        if(!uvEdit&&request.index==null){copies=result.copies;materialCopies=result.materialCopies;}
      }
      continue;
    }
    if(op.type==='loft'){
      const mesh=loftMesh(op);
      indexSelection(mesh);
      op.nodeName=appendGenerated(doc,op.node,changed,'曲线放样 '+op.node,mesh);
      if(step===steps.length-1)selection={node:op.node,object:true};
      continue;
    }
    if(op.type==='retopology'){
      op.nodeName=appendRetopology(doc,op,changed);
      if(step===steps.length-1)selection={node:op.node,object:true};
      continue;
    }
    if(op.type==='addPrimitive'&&op.editObject==null){
      op.nodeName=appendScenePrimitive(doc,templates,op);
      if(request.preview&&step===requestedStep)part(op.node,0);
      if(step===steps.length-1)selection={node:op.node,object:true};
      continue;
    }
    if(op.type==='addPrimitive'){
      const label=modelTemplates[op.shape];
      const templateKey=primitiveKey(op);
      if(!editableTemplates.has(templateKey))editableTemplates.set(templateKey,unpack(await primitiveGlb(op.shape,op.uvLayout===3,op)));
      const mesh=loadPart(editableTemplates.get(templateKey),0,0,false,true);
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
      const material=editableTemplates.get(templateKey).doc.materials[0],name=unique(mats,label+'材质');
      mesh.material=mats.push({...material,name,extras:{...material.extras,sourceMaterial:name}})-1;
      indexSelection(mesh);
      changed.set(op.node+':'+op.primitive,{node:op.node,i:op.primitive,mesh});
      if(step===steps.length-1)selection={node:op.node,primitive:op.primitive,added:op.editObject?'geometry':'object',triangles:[]};
      continue;
    }
    if(op.type==='transformGeometry'){
      selection=applyMixedTransform(op,{doc,part,hidden,primitiveCount,indexSelection},step===steps.length-1);
      continue;
    }
    if(op.type==='deleteObjects'||op.type==='deleteElements'||op.type==='editLooseEdges'){
      selection=deleteMeshParts(op,{doc,changed,hidden,part,primitiveCount,indexSelection});
      continue;
    }
    if(op.type==='weld'){
      const counting=step===requestedStep&&request.preview&&request.countOnly;
      const targets=op.targets??[op];
      const jobs=targets.map(t=>prepareWeld(part(t.node,t.primitive),{...op,vertices:t.vertices},counting));
      const plans=weldPlans(jobs);
      const count=plans.reduce((sum,plan)=>sum+plan.merges.length,0);
      if(counting)return {mergedCount:count,visibleParts:[]};
      if(step===requestedStep){
        mergedCount=count;
        if(!count&&!request.preview&&request.index==null){
          if(request.weldStart!=null)return {mergedCount:0};
          throw Error('当前距离内没有可合并的顶点');
        }
      }
      op.nodeName=doc.nodes[op.node].name;
      const parts=jobs.map((job,i)=>{
        const {node,primitive}=targets[i],{mesh}=job;
        const before=new Set(mesh.faces.values());
        const survivors=applyWeld(job,plans[i]);
        if(!mesh.faces.size)throw Error('合并后没有剩余面，请缩小距离');
        mesh.affected=new Set([...mesh.faces.values()].filter(face=>!before.has(face)));
        indexSelection(mesh);
        const vertices=[];
        mesh.renderIds.forEach((id,row)=>{if(survivors.delete(id))vertices.push(row);});
        return {node,primitive,vertices,triangles:[]};
      });
      if(step===steps.length-1)selection=op.targets?{node:op.node,parts}:parts[0];
      continue;
    }
    if(op.targets||op.type==='quadPatch'&&primitiveCount(op.node)>1){
      const parts=editAcrossMeshes(op.targets?op:{...op,targets:[op]},{doc,primitiveCount,part,transform,reserveAtlas,finishAtlas,indexSelection,
        onWidth:mm=>{if(step===requestedStep)bevelMm=Math.min(bevelMm??Infinity,mm);}});
      if(step===steps.length-1)selection={node:op.node,parts};
      continue;
    }
    if(op.type==='geometryNodes'&&(op.graph?.version===2||op.shared||binary&&request.gpuInstances&&request.preview&&
      step===steps.length-1&&!display&&!capture&&!frames.some(f=>f.at>step)&&[...changed.values()].every(p=>p.node===op.node))){
      const node=op.node,count=primitiveCount(node);
      const dirty=Array.from({length:count},(_,i)=>changed.has(node+':'+i));
      let inputs=Array.from({length:count},(_,i)=>part(node,i));
      const ctx={doc,primitiveCount,hidden,copyCage,transform,indexSelection,reserveAtlas,
        traceStep:rebind.size?step:null,inspect:request.preview&&step===requestedStep&&!capture,
        part:(n,i)=>changed.get(n+':'+i)?.mesh??loadPart(file,n,i)};
      const graph=op.graph?.version===2,viewing=graph&&ctx.inspect&&request.geometryViewer!=null;
      ctx.packInstances=binary&&request.gpuInstances&&request.preview&&!display&&!capture&&(viewing||
        step===steps.length-1&&!frames.some(f=>f.at>step)&&[...changed.values()].every(p=>p.node===node));
      let transforms,matrices;
      if(graph){
        if(inputs.some(m=>m.channelNames?.some(k=>k.startsWith('$morph_'))))throw Error('请先将形态键转换为静态副本');
        if(viewing)ctx.viewer=request.geometryViewer;
        if(cacheable&&ctx.inspect&&binary&&request.gpuInstances&&!trace&&step===steps.length-1&&
          [...changed.values()].every(p=>p.node===node)){
          const {graph,instanceCount,...settings}=op;
          ctx.cache=previewCache(session,bytes,JSON.stringify([steps.slice(0,step),settings,capacity]));
        }
        const result=await evaluateGraph(inputs,op,ctx);
        if(result.debug)geometryDebug=result.debug;
        transforms=result.transforms;matrices=result.matrices;
        // The GPU preview only reads the output. Leave cached cages untouched.
        if(ctx.cache&&!result.meshes.some(m=>m.atlasPlan))inputs=result.meshes;
        else if(result.meshes!==inputs){
          for(let i=count;i<result.meshes.length;i++)changed.set(node+':'+i,{node,i,mesh:result.meshes[i]});
          result.meshes.forEach((m,i)=>{
            dirty[i]=true;
            const output=i<count?Object.assign(inputs[i],m):m;
            finishAtlas(node,output);indexSelection(output);
          });
          const total=primitiveCount(node);
          for(let i=count;i<total;i++){inputs.push(part(node,i));dirty.push(true);}
        }
      }else transforms=planInstances(inputs,op,ctx);
      const instanceCount=matrices?matrices.length/16:transforms.length;
      if(!viewing&&op.shared&&(step<steps.length-1||frames.some(f=>f.at>step))&&op.instanceCount!==instanceCount)
        throw Error('共享实例数量变化会影响后续物体编号，请先处理后续步骤');
      if(!viewing&&op.shared)op.instanceCount=instanceCount;
      if(ctx.packInstances){
        if(!matrices){
          matrices=new Float32Array(instanceCount*16);
          transforms.forEach((t,i)=>matrixOf(t).toArray(matrices,i*16));
        }
        const visibleParts=inputs.map((mesh,primitive)=>({node,primitive,replaceNode:true,
          materialName:doc.materials?.[mesh.material]?.name,packed:{
            ...previewGeometry({...mesh,affected:null},true,true),matrices}}));
        return {steps,visibleParts,geometryDebug,isolatedUV,faceCount:inputs.reduce((n,m)=>n+m.faces.size,0)*instanceCount};
      }
      if(op.shared&&(!request.preview||step<steps.length-1||frames.some(f=>f.at>step))){
        if(step===steps.length-1)sharedFaces=inputs.reduce((n,m)=>n+m.faces.size,0)*transforms.length;
        // Keep pristine attributes (including tangents) and the original GLB
        // buffer for read-only slots. Only bake upstream edits.
        dirty.forEach((edited,i)=>{if(!edited)changed.delete(node+':'+i);});
        if(dirty.some(Boolean))makePrivate(file,node,changed,inputs.length);
        const created=shareInstances(doc,node,transforms);
        if(step===requestedStep)copies=created;
        if(step===steps.length-1)selection={node,object:true};
        continue;
      }
      if(graph){
        if(inputs.reduce((n,m)=>n+m.faces.size,0)*transforms.length>capacity.faces)throw Error('实体化超过面数预算');
        realizeInstances(inputs,transforms,ctx);
        inputs.forEach(indexSelection);
        if(step===steps.length-1)selection={node,object:true};
        continue;
      }
    }
    let loopEdges;
    let target=part(op.node,op.primitive);
    if(target.channelNames?.some(name=>name.startsWith('$morph_'))&&['curveDeform','geometryNodes'].includes(op.type))
      throw Error('该操作会改变形态键方向，请先转换为静态副本');
    if(target.channelNames?.length&&op.type==='replaceTriangles')
      throw Error('该操作暂不支持转移附加顶点属性，请保留原件并使用静态副本');
    const world=worldMatrix(doc,op.node);
    op.nodeName=doc.nodes[op.node].name;
    const firstFace=target.nextFace,beforeFaces=new Set(target.faces.values());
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
    target.legacyAtlas=![2,4].includes(op.uvLayout);
    if(['vertexBevel','gridFill','extrude','inset','bevel',...booleans].includes(op.type))reserveAtlas(op.node,op.primitive,target,op.uvLayout);
    if(step===steps.length-1&&op.triangles&&op.type!=='replaceTriangles')selectedFaces=new Set(op.triangles.map(i=>target.triFaces[i]));
    if(op.type==='bisect'||op.type==='knifeProject'){
      const inputs=Array.from({length:primitiveCount(op.node)},(_,i)=>part(op.node,i));
      let tools,matrix;
      if(op.type==='knifeProject'){
        if(!Number.isInteger(op.cutter)||op.cutter===op.node||doc.nodes[op.cutter]?.mesh==null)
          throw Error('请选择独立的投影物体');
        tools=Array.from({length:primitiveCount(op.cutter)},(_,i)=>changed.get(op.cutter+':'+i)?.mesh??loadPart(file,op.cutter,i));
        matrix=world.clone().invert().multiply(worldMatrix(doc,op.cutter));
      }
      cutMeshes(inputs,op,tools,matrix,world);
      for(const m of inputs)indexSelection(m);
      if(step===steps.length-1)selection={node:op.node,object:true};
      continue;
    }
    if(op.type==='vertexPatch'){
      selectedVertices=patchVertices(target,op.moves);
    }else if(op.type==='replaceTriangles'){
      replaceTriangles(target,op);
    }else if(op.type==='multires'){
      const inputs=Array.from({length:primitiveCount(op.node)},(_,i)=>part(op.node,i));
      trace?.subdivision?.(inputs,steps,step);
      applyLevels(inputs,op,indexSelection);
      for(const m of inputs)if(m!==target)indexSelection(m);
    }else if(op.type==='dynamic'){
      refineStroke(target,op);
    }else if(op.type==='quadPatch'){
      const ids=new Set(op.triangles.map(i=>target.triFaces[i]));
      quadPatch(target,ids);selectedFaces=ids;
    }else if(op.type==='voxel'||op.type==='autoQuad'){
      const auto=op.type==='autoQuad',count=primitiveCount(op.node);
      if(!auto&&count!==1)throw Error('体素重构需要单材质网格');
      const copies=auto&&count>1?Array.from({length:count},(_,i)=>copyCage(part(op.node,i))):null;
      const result=copies?joinMarkedParts(copies):auto?copyCage(target):{...target};
      const restore=!auto&&transferChannels(target);
      if(auto)autoQuad(result,op);else surfaceGeometry(result,op);
      if(restore)restore(result);
      // Skins address the skeleton in the original bind space. A world-space
      // offset would change every shape delta and invalidate inverse binds.
      const object=doc.nodes[op.node],baseMesh=doc.meshes[object.mesh];
      if(!auto&&(op.bindSpace||object.skin!=null||baseMesh.primitives.some(p=>p.targets))){
        indexSelection(result);
        appendGenerated(doc,op.output,changed,'体素重构 '+op.output,[result]);
        const clone=doc.nodes[op.output],outputMesh=doc.meshes[clone.mesh];
        for(const k of ['skin','translation','rotation','scale','matrix','weights'])
          if(object[k]!=null)clone[k]=structuredClone(object[k]);
        for(const k of ['weights','extras'])if(baseMesh[k]!=null)outputMesh[k]=structuredClone(baseMesh[k]);
        const parent=doc.nodes.find(n=>n.children?.includes(op.node));
        if(parent){
          const roots=doc.scenes[doc.scene??0].nodes;
          roots.splice(roots.indexOf(op.output),1);
          parent.children.push(op.output);
        }
        if(step===steps.length-1)selection={node:op.output,object:true};
        continue;
      }
      transform(result,world);
      let min=Infinity,max=-Infinity;
      for(const face of result.faces.values())for(const {p} of face){min=Math.min(min,p.x);max=Math.max(max,p.x);}
      transform(result,new Matrix4().makeTranslation((max-min)*1.15,0,0));
      if(copies)splitMaterialSlots(result,copies);
      for(const mesh of copies??[result])indexSelection(mesh);
      appendGenerated(doc,op.output,changed,(auto?'自动四边面 ':'体素重构 ')+op.output,copies??result);
      if(step===steps.length-1)selection={node:op.output,object:true};
      continue;
    }else if(surfaceModifiers.includes(op.type)){
      const value=applySurfaceModifier(op,{doc,primitiveCount,hidden,reserveAtlas,indexSelection,transform,traceStep:rebind.size?step:null,
        part:(n,i)=>n===op.node?part(n,i):changed.get(n+':'+i)?.mesh??loadPart(file,n,i)});
      if(step===requestedStep)bevelMm=value;
    }else if(op.type==='solidify'){
      const inputs=Array.from({length:primitiveCount(op.node)},(_,i)=>part(op.node,i));
      solidify(inputs,op,world);
      for(const input of inputs)indexSelection(input);
    }else if(op.type==='subdivide'||op.type==='weightedNormals'||op.type==='setNormals'){
      const inputs=op.type==='setNormals'?[target]:Array.from({length:primitiveCount(op.node)},(_,i)=>part(op.node,i));
      if(op.type==='subdivide'){
        trace?.subdivision?.(inputs,steps,step);
        const pack=!display&&request.preview&&(binary||request.previewEncoding==='indexed32')&&step===steps.length-1&&
          !capture&&changed.size===inputs.length&&!hidden.has(op.node)&&
          !frames.some(f=>f.at>step);
        const count=channel==='render'?op.count:op.viewportLevels??op.count;
        const inspect=display==='cage'&&step===steps.length-1;
        const result=subdivideSlots(inputs,{...op,count},pack,binary,inspect);
        if(result?.cage)return {faceCount:result.cage.indices.length/3,visibleParts:[{node:op.node,primitive:0,packed:result.cage}]};
        if(result)return {steps,faceCount:result.faceCount,visibleParts:Array.from(changed.values(),({mesh,i:primitive})=>({
          node:op.node,primitive,replaceNode:true,materialName:doc.materials?.[mesh.material]?.name,
          packed:result.packed[primitive]}))};
      }
      for(const input of inputs){
        if(op.type!=='subdivide')editNormals(input,op);
        indexSelection(input);
      }
    }else if(booleans.includes(op.type)){
      const gather=node=>Array.from({length:primitiveCount(node)},(_,i)=>part(node,i));
      const ids=op.cutters??[op.cutter],inputs=gather(op.node);
      const [{mesh:cutterMesh,matrix},...others]=ids.map(node=>{
        const cutter=doc.nodes[node];
        if(!Number.isInteger(node)||node===op.node||cutter?.children?.length||cutter?.mesh==null)
          throw Error('请选择独立实体和叶节点切割体');
        const parts=gather(node);
        return {mesh:parts.length===1?parts[0]:combinePrimitives(parts),
          matrix:world.clone().invert().multiply(worldMatrix(doc,node))};
      });
      op.cutterName=doc.nodes[op.cutter].name;
      const recoverChannels=inputs.map(transferChannels);
      if(inputs.length===1){
        await booleanMesh(target,cutterMesh,matrix,0,op.type,op.repair,others,op.tolerant);
        recoverChannels[0]?.(target);
      }
      else{
        const merged=combinePrimitives(inputs);
        merged.atlasPlan=target.atlasPlan;merged.materials=inputs.map(m=>m.material);merged.legacyAtlas=target.legacyAtlas;merged.reservedUv=target.reservedUv;merged.reservedCells=target.reservedCells;
        await booleanMesh(merged,cutterMesh,matrix,op.primitive,op.type,op.repair,others,op.tolerant);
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
          recoverChannels[old]?.(outputs[old]);
          finishAtlas(op.node,outputs[old]);indexSelection(outputs[old]);changed.set(op.node+':'+i,{node:op.node,i,mesh:outputs[old]});
        }
        target=outputs[survivors[0]];
      }
      for(const id of ids)hidden.add(id);
    }else if(['array','mirror'].includes(op.type)){
      const axis=['X','Y','Z'].indexOf(op.axis);if(axis<0)throw Error('局部轴无效');
      const scale=new Vector3().setFromMatrixColumn(world,axis).length();
      const count=primitiveCount(op.node);
      const copies=op.type==='mirror'?2:op.count;
      if(!Number.isInteger(copies)||copies<2||copies>128||op.uniqueMaterial&&count*copies>1024)
        throw Error('阵列数量或独立材质槽数量超出限制');
      let faceBudget=0;
      for(let i=0;i<count;i++)faceBudget+=part(op.node,i).faces.size*copies;
      if(faceBudget>capacity.faces)throw Error('阵列或镜像结果超过 本机 '+capacity.faces+' 面预算');
      const gpu=binary&&request.gpuInstances===true;
      if(!display&&request.preview&&(binary||request.previewEncoding==='indexed32')&&(count===1||gpu)&&changed.size===count&&
          step===steps.length-1&&!capture&&!op.clip&&!op.uniqueMaterial&&!hidden.has(op.node)&&!frames.some(f=>f.at>step)){
        const visibleParts=[];
        for(let primitive=0;primitive<count;primitive++){
          const input=part(op.node,primitive);
          const packed=repeatPreview(input,axis,op.mm/scale,copies,op.type==='mirror',binary,gpu);
          if(!packed)break;
          if(packed.instances)packed.stepPerMm=1/(scale*1000);
          visibleParts.push({node:op.node,primitive,replaceNode:true,materialName:doc.materials?.[input.material]?.name,packed});
        }
        if(visibleParts.length===count)return {steps,faceCount:faceBudget,visibleParts};
      }
      for(let i=0;i<count;i++){
        const input=part(op.node,i);
        const cloneSlot=copy=>{
          const base=doc.materials?.[input.material]??{},materials=doc.materials??=[];
          // Registration normalizes labels to 220 code points and mirrors
          // them into sourceMaterial. Match it before sealing the stack digest.
          const stem=Array.from(base.name||'材质');
          let label,suffix=0;
          do{
            const tail=' · '+op.materialStep+'-'+copy+(suffix?'.'+suffix:'');
            label=stem.slice(0,220-tail.length).join('')+tail;
            suffix++;
          }while(materials.some(m=>m.name===label));
          const clone=structuredClone(base);
          clone.name=label;clone.extras={...clone.extras,sourceMaterial:label};
          const material=materials.push(clone)-1;
          const mesh={faces:new Map(),nextFace:0,nextVertex:0,material},j=primitiveCount(op.node);
          changed.set(op.node+':'+j,{node:op.node,i:j,mesh});return mesh;
        };
        const mm=op.mm/scale;
        const record=step===requestedStep&&trace?.begin?.(input,i);
        const plane=op.type==='mirror'&&op.clip?clipMirror(input,'xyz'[axis],mm/1000,op.flip,op.clipAttributes,record):null;
        if(record)trace.finish(input,i);
        editMesh(input,{...op,mm,plane,traceStep:rebind.size?step:null},op.uniqueMaterial?cloneSlot:null);
      }
      for(const entry of changed.values())if(entry.node===op.node)indexSelection(entry.mesh);
    }else{
      const metric=world.clone().setPosition(0,0,0);
      const edit=metricEdit(op,metric);
      transform(target,metric);
      const result=editMesh(target,edit);
      if(op.type==='loop')loopEdges=result.get(0);
      if(op.type==='vertexBevel'&&step===steps.length-1)selectedVertices=result;
      if(step===requestedStep&&op.type==='bevel')bevelMm=result;
      transform(target,metric.invert());
    }
    finishAtlas(op.node,target);
    if(target.faces.size>capacity.faces)throw Error('结果超过 本机 '+capacity.faces+' 面预算');
    if(!booleans.includes(op.type))target.affected=new Set([...target.faces.values()].filter(face=>!beforeFaces.has(face)));
    indexSelection(target);
    if(step===steps.length-1){
      const selected=[];
      if(selectedFaces)target.triFaces.forEach((id,i)=>{if(selectedFaces.delete(id))selected.push(i);});
      selection={node:op.node,primitive:op.primitive,triangles:selected};
      if(op.type==='bevel'||op.type==='gridFill')Object.assign(selection,bevelSelection(target,firstFace));
      if(loopEdges)selection.edges=edgeRows(target,loopEdges);
      if(op.type==='dynamic'||op.type==='multires'||modifiers.includes(op.type)&&!op.edge)
        selection.object=true;
      if(selectedVertices){
        selection.vertices=[];
        target.renderIds.forEach((id,i)=>{if(selectedVertices.delete(id))selection.vertices.push(i);});
      }
    }
  }
  measure?.finish();
  applyFrames(steps.length);
  for(const [id,original] of borrowed)doc.nodes[id]=original;
  const faceCount=sharedFaces??[...changed.values()].filter(p=>p.node===selection?.node).reduce((n,p)=>n+(p.cachedPart?.faces??p.mesh.faces.size),0);
  const completeNodes=new Map();
  for(const {node} of changed.values())completeNodes.set(node,(completeNodes.get(node)??0)+1);
  const visibleParts=[...changed.values()].filter(p=>!hidden.has(p.node)).map(p=>p.cachedPart?structuredClone(p.cachedPart.info):({node:p.node,primitive:p.i,mesh:p.mesh,
    replaceNode:completeNodes.get(p.node)===primitiveCount(p.node),materialName:doc.materials?.[p.mesh.material]?.name}));
  if(display)return {faceCount,visibleParts:visibleParts.filter(p=>overrides.has(p.node)).map(p=>({...p,mesh:{...p.mesh,affected:null}}))};
  if(independent&&!hit)cacheIndependentParts(session,bytes,request,activeNode,visibleParts,selection);
  if(!uvEdit&&requestedStep===steps.length-1)temporaryUV=hasProvisionalCharts();
  if(request.preview)return {faceCount,mergedCount,geometryDebug,bevelMm,steps,selection,visibleParts,isolatedUV,temporaryUV};
  // Reject ambiguous alternate topologies before writing a project. A later
  // edit by row number must never silently address another vertex.
  for(const [i,s] of steps.entries()){
    if(!['viewport','edit'].some(k=>displayNodes([s],k).size))continue;
    if(s.uniqueMaterial||steps.slice(i+1).some(t=>t.cutter===s.node||t.cutters?.includes(s.node)||t.nodes?.includes(s.node)||t.targets?.some(a=>a.node===s.node)||
      t.node===s.node&&(!modifiers.includes(t.type)||t.edge||t.uniqueMaterial||t.cageMoves))||
      frames.some(f=>f.at>i&&f.changes.some(c=>c.node===s.node&&!c.matrix)))
      throw Error('后续操作依赖修改器拓扑，请先统一视口、编辑和渲染显示');
  }
  const out=writer(doc,file.bin),privateNodes=new Set();
  for(const {node,i,mesh} of changed.values()){
    const object=doc.nodes[node];
    if(!privateNodes.has(node)&&doc.nodes.some((n,j)=>j!==node&&n.mesh===object.mesh)){
      object.mesh=doc.meshes.push(structuredClone(doc.meshes[object.mesh]))-1;
    }
    privateNodes.add(node);
    trace?.encoded?.(node,i,mesh);
    const source=doc.meshes[object.mesh].primitives[i]??={},result=encodeMesh(mesh,out);
    if(steps.some(s=>s.type==='replaceTriangles'&&s.node===node&&s.primitive===i)&&source.extras){
      delete source.extras.arachneSharpEdges;
      delete source.extras.arachneSeams;
    }
    for(const name of Object.keys(source.attributes??{})){
      if(name==='TANGENT'&&mesh.staleTangent)continue;
      if(result.attributes[name]==null)throw Error('操作无法保留附加顶点属性：'+name);
    }
    Object.assign(source,result,{extras:{...source.extras,...result.extras}});
  }
  for(const scene of doc.scenes)if(scene.nodes)scene.nodes=scene.nodes.filter(n=>!hidden.has(n));
  for(const node of doc.nodes)if(node.children)node.children=node.children.filter(n=>!hidden.has(n));
  if(request[stackState]?.bake)return {bytes:out.finish(),faceCount,steps:[],selection};
  doc.asset.extras={...doc.asset.extras,[key]:{version:2,base:out.append(baseMetadata),binLength:baseBinLength,steps,frames}};
  const bytesOut=out.finish((doc,parts)=>{doc.asset.extras[key].digest=sceneDigest(doc,parts);});
  return {bytes:bytesOut,faceCount,mergedCount,steps,selection,visibleParts,transfer,copies,materialCopies,isolatedUV,temporaryUV,bindingFrames,materialFragments};
}

function solidify(inputs,op,world){
  // Older stacks offset in local space. Use only the linear basis so a distant
  // parent cannot round off small details, and weld using the original rows.
  const metric=op.worldThickness?new Matrix3().setFromMatrix4(world):null;
  const entries=[],points=[],lookup=new Map();
  const faces=[];
  for(const mesh of inputs){
    const attrs=op.copyTriangles?shellCornerData(mesh.channelNames):null;
    for(const [id,face] of mesh.faces){
      entries.push({mesh,id,face,attrs});
      faces.push(face.map(c=>{
        const key=c.p.toArray().join(',');
        if(!lookup.has(key))lookup.set(key,points.push((metric?c.p.clone().applyMatrix3(metric):c.p).toArray())-1);
        return lookup.get(key);
      }));
    }
  }
  if(entries.length*2>capacity.faces)throw Error('实体化超出网格编辑预算');
  const job=spawnSync(paintToolsExecutable(),['mesh-solidify'],{input:JSON.stringify({points,faces,distance:op.mm/1000,legacy:!metric}),
    encoding:'utf8',maxBuffer:128*1024*1024,windowsHide:true});
  if(job.error)throw job.error;
  if(job.status!==0)throw Error(job.stderr.trim()||'实体化失败');
  const [offsets,rims]=JSON.parse(job.stdout);
  if(metric){
    // A reflection flips the winding-derived normals, not the intended side.
    const sign=metric.determinant()<0?-1:1,offset=new Vector3();
    metric.invert().multiplyScalar(sign);
    for(const row of offsets)offset.fromArray(row).applyMatrix3(metric).toArray(row);
  }
  if(2*entries.length+(op.rim?rims.length:0)>capacity.faces)throw Error('封边超出网格编辑预算');
  const sides=new Map(),factor={in:0,both:.5,out:1}[op.direction];
  entries.forEach(({mesh,id,face,attrs},f)=>{
    if(!sides.has(mesh))sides.set(mesh,new Map());
    const ids=sides.get(mesh);
    const layer=inner=>face.map((c,i)=>{
      if(!ids.has(c.id))ids.set(c.id,mesh.nextVertex++);
      return {...c,id:inner?ids.get(c.id):c.id,n:inner?c.n?.clone().negate():c.n,
        extra:inner&&attrs?attrs.inside(c.extra):c.extra,
        p:c.p.clone().addScaledVector(new Vector3(...offsets[faces[f][i]]),factor-inner)};
    });
    const outer=layer(0),inside=layer(1);
    entries[f].inside=inside;entries[f].outer=outer;
    const back=[...inside].reverse();
    if(op.copyTriangles&&face.length>3){
      outer.sourceTriangles=face.sourceTriangles??triangles(face);
      back.sourceTriangles=outer.sourceTriangles.map(t=>t.map(k=>face.length-1-k).reverse());
    }
    mesh.faces.set(id,outer);mesh.faces.set(mesh.nextFace++,back);
  });
  for(const [mesh,ids] of sides)markerCopies(mesh)(ids);
  if(op.rim)for(const [f,i] of rims){
    const {mesh,inside,outer,attrs}=entries[f],j=(i+1)%outer.length;
    const rim=[outer[j],outer[i],inside[i],inside[j]].map((c,k)=>
      ({...c,n:null,uv:c.uv.clone().set(+(k===0||k===3),+(k>1))}));
    attrs?.rim(rim);
    mesh.faces.set(mesh.nextFace++,rim);
  }
}
