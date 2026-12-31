import {packSelection,unpackSelection,uvEditPicks,unpackEditSelection,remapPeerSelection,sameEditOwners,updateHiddenEditOwners} from './model-selection-history.mjs';
import {attachLooseEdges,bindLooseEdges,pickLooseEdges,wireSelection,wireDeformation,wireTransform,restoreMixedParts} from './model-loose-edges.mjs';
import {createMotionGuide} from './model-motion-guide.mjs';
import {mixedPick} from './model-mixed-pick.mjs';
import {gestureFrame} from './mesh-gesture-frame.mjs';
import {bindCage} from './model-subdivision-cage.mjs';
import {modelRaycast} from './model-picking.mjs';
import {transformValues} from './last-transform.mjs';
import {studio} from './studio-runtime.mjs';
import {recordedGesture,traceTransform} from './ui-gesture.mjs';
import * as THREE from 'three';
import {duplicatePreview} from './model-duplicate-preview.mjs';
import {createKnife} from './model-knife.mjs';
import {bindDisplay,displayNodes} from './modifier-display.mjs';
import {sculptTool,symmetricEdit,seamWeld} from './character-sculpt.mjs';
import {createDeformation,editIslands,proportionalPreview,slidePreview} from './model-deformation.mjs';
import {createGeometrySnap,snapLabels} from './model-snap-target.mjs';
import {arrangeObjects,clearObjectTransforms} from './model-arrange.mjs';
import {objectClickSelection} from './paint-object-selection.mjs';
import {splitOrigins,prepareOrigins,originSteps} from './model-origins.mjs';
import {orientationLabels,selectionOrientation,modelOrientation,numericModelDelta,createModelTransform,constraintSegment,worldAxes,modelPivotPoint,modelPivotLabels} from './paint-model-transform.mjs';
export {modelOrientation,numericModelDelta} from './paint-model-transform.mjs';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import {axisColors} from './viewport-colors.mjs';
import {createObjectOrigins,objectOriginCenter} from './viewport-origins.mjs';
import {itemTransform,itemTransformDelta,protectItemTransform} from './model-item-transform.mjs';
import {loadModelTopology,primitiveTopology,buildModelConnectivity,linkedEditGroups} from './paint-model-topology.mjs';
import {moveKernelReady,prepareMoveKernel,queryModelMarquee} from './image-move-kernel.mjs';
import {applyModelFrameMatrices,captureModelFrames,captureVertexPositions,disposeIndexedModelOverlay,indexedModelOverlay,rebuildModelGeometry,transformVertexPositions,updateModelWorldBounds,writeVertexPositions} from './model-edit-steps.mjs';
import {captureModelHistory,replayModelVertices} from './paint-model-state.mjs';
import {viewportCreaseEdges,viewportEdges,createModelEditSelection,extendModelVertexBounds,modelEditPivotGeometry,openModelAliases,openModelVertexDrag,openModelVisibility,queryNearestModelElement,recoverModelStepsGeometry,smoothModelTopology,weldModelPositions} from './uv-selection-geometry.mjs';

const elementNames = {vertex:'点',edge:'边',face:'面'};
const identity = new THREE.Matrix4();

export function createPaintModeling(report, project = {}) {
  let context, root, decorations, gizmo, pivot, origins, overlaysGroup, gizmoGroup, active = false;
  let showOverlays=true,showGizmo=true,showWire=false;
  let lastTransform,selectionKey;
  let currentProject, storageKey, storageSnapshot, undo = [], redo = [], gesture = null, saving = false, error = '';
  let pendingOperation=null,queuedHistory=[];
  let mode = 'object', element = 'vertex', tool = 'translate', orientation = 'global', pivotMode = 'median', object = null;
  let mixed=null;
  const kinds=()=>mixed??new Set([element]);
  const entryKind=indices=>indices.length===1?'vertex':indices.length===2?'edge':'face';
  function heterogeneous(kind=element){
    return !!mixed&&selected.runs().some(run=>run.kind!==kind);
  }
  const selectedObjects = new Set(), objects = new Map(), meshes = [], wireObjects=new Set();
  const privateMeshes = new Map();
  let modelHistory=null;
  const resolveSelection=(index,kind,a,b)=>{
    const mesh=meshes[index];
    if(kind===0)return {mesh,indices:[a]};
    if(kind===1)return {mesh,indices:[a,b]};
    if(kind===2)return {mesh,polygon:a,indices:meshTopology(mesh).faces.get(a|0).triangles};
    const start=3*a;
    return {mesh,triangle:a,indices:mesh.geometry.index?.array.subarray(start,start+3)??[start,start+1,start+2]};
  };
  const selected=createModelEditSelection(resolveSelection,resolveTargets,entryKind,meshes);
  const welds = new WeakMap(), materialSlots = new WeakMap();
  const point = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  let helper, marker, sceneItems = [], triangleCount = 0;
  let registeredMeshes=false;
  let topologyState = 'idle', topologyMeta = null, topologyRequest = null, selectionVersion=0;
  let visibilityState = null, localCamera = null;
  let excludedNames = new Set(), unselectableNames = new Set();
  let primitiveCache = new WeakMap(), objectAliases = null;
  const linkedSelection=new Map();
  let restoreSelection=null;
  // History restores geometry by content hash. Retain view state per exact
  // mesh within this editor, never by screen row or name alone.
  const selections=new Map(),lastEdit=new WeakMap();
  const hiddenEditOwners=new Set();
  let pendingElements;
  // A multi-object edit can be reopened with a different active object, or
  // only a subset of its meshes. Empty owners must forget their old picks.
  function rememberEditRows(){
    if(selectedObjects.size===1){lastEdit.set(object,packSelection(selected.packed(),4));return;}
    const groups=selected.size?selected.packedByOwner(meshes.map(ownerOf)):null;
    for(const node of selectedObjects)lastEdit.set(node,packSelection(groups?.get(node),4));
  }
  function rememberedEditRows(){
    const parts=[],modes=kinds();
    let length=0;
    for(const node of selectedObjects){
      const saved=unpackEditSelection(lastEdit.get(node),modes);
      if(!saved)continue;
      length+=saved.length;
      parts.push(saved);
    }
    if(parts.length<2)return parts[0]??null;
    const rows=new Uint32Array(length);
    let start=0;
    for(const part of parts){rows.set(part,start);start+=part.length;}
    return rows;
  }
  function peerParts(node){
    const parts=[];
    node.traverse(mesh=>{
      if(!mesh.isMesh||ownerOf(mesh)!==node)return;
      const data=topologyMeta?.[mesh.userData.original.userData.modelingPrimitive];
      parts.push({mesh:mesh.userData.modelingMesh,indices:mesh.geometry.index?.array,
        vertices:data?.vertices,polygons:data?.polygons});
    });
    return parts;
  }
  function hiddenPeers(checkTopology=false){
    return Array.from(hiddenEditOwners,node=>{
      const rows=lastEdit.get(node);
      return {id:node.userData.modelingId,rows,parts:checkTopology&&rows?peerParts(node):null};
    });
  }
  function restorePeers(peers){
    for(const {id,rows,parts} of peers??[]){
      const node=objects.get(id);
      if(!node||!isSelectable(node)||isVisible(node))continue;
      hiddenEditOwners.add(node);
      lastEdit.set(node,parts?remapPeerSelection(rows,parts,peerParts(node)):rows);
    }
  }
  function selectionLayout(){
    return JSON.stringify(meshes.map(mesh=>[ownerOf(mesh)?.userData.modelingId,
      mesh.userData.original.userData.modelingPrimitive,mesh.userData.wire?.edgeIndices.length??mesh.geometry.index?.count??mesh.geometry.attributes.position.count]));
  }
  function editModeSnapshot(){
    return mode==='edit'?{element,enabled:[...kinds()]}:null;
  }
  // Outside-local status masks the object's own hide flag.
  // A preview hides the source mesh while its replacement is on screen.
  // Preserve the user's visibility when snapshotting selection before reload.
  const hiddenObjectIds=()=>sceneItems.filter(it=>{
    const node=objects.get(it.id);
    return !(previewSources?.get(node)??node.visible);
  }).map(it=>it.id);
  const selectedObjectIds=()=>[...selectedObjects].map(o=>o.userData.modelingId);
  function uvSnapshot(state,toCorners){
    if(!state.layout)return state;
    const picks=rows=>uvEditPicks(rows,meshes,toCorners);
    return {...state,rows:picks(state.rows),peers:state.peers.map(peer=>({...peer,rows:picks(peer.rows)}))};
  }
  function rememberSelection(model=context.modelSha256,layout){
    if(!model)return;
    const key=currentProject+':'+model;
    const hidden=hiddenObjectIds();
    const rows=packSelection(mode==='edit'?selected.packed():rememberedEditRows(),4);
    selections.delete(key);
    selections.set(key,uvSnapshot({ids:selectedObjectIds(),id:object?.userData.modelingId,element,rows,hidden,peers:hiddenPeers(),layout,editMode:editModeSnapshot()},true));
    if(selections.size>16)selections.delete(selections.keys().next().value);
  }
  function recallElements(){
    const saved=pendingElements;pendingElements=null;
    if(!object||saved?.id!==object.userData.modelingId||!saved.rows||saved.element!==element||topologyState!=='ready')return;
    restoreEditRows(saved.rows);
  }
  // Conversions replay one owner's surface picks in a temporary selection.
  // Only restoring the live selection may enable additional edit modes.
  function restoreEditRows(rows,temporary){
    const picks=temporary??selected;
    for(let i=0;i<rows.length;){
      const start=i,index=rows[i],mesh=meshes[index],kind=rows[i+1];
      do{i+=4;}while(i<rows.length&&rows[i]===index&&rows[i+1]===kind);
      const owner=mesh&&ownerOf(mesh);
      if(!owner||!selectedObjects.has(owner)||temporary&&mesh.userData.wire)continue;
      const restored=kind===0?'vertex':kind===1?'edge':'face';
      if(!temporary&&restored!==element){mixed??=new Set([element]);mixed.add(restored);}
      const topology=meshTopology(mesh),sources=topology?.vertices;
      // Batch dense vertices and edges through the same kernel toggle.
      // Sparse picks should not have to copy a whole mesh's ID table.
      if(kind<2&&i-start>4&&sources&&i-start>=sources.length){
        let dense=true;
        for(let j=start;j<i;j+=4){
          if(!(sources[rows[j+2]]>=0)||kind&&!(sources[rows[j+3]]>=0)){dense=false;break;}
        }
        if(dense){
          picks.addRows(index,owner.id,restored,rows.subarray(start,i),topology,null,{restore:true});
          continue;
        }
      }
      for(let j=start;j<i;j+=4){
        const a=rows[j+2],b=rows[j+3];
        if(kind>=2){
          if(!temporary&&kind===2&&!topology?.faces.has(a|0))continue;
          picks.pick(index,owner.id,kind,a,0,undefined,undefined,undefined,undefined,a);
        }else{
          const x=sources?.[a],y=kind?sources?.[b]:undefined;
          picks.pick(index,owner.id,kind,a,b,x,x>=0?undefined:welded(mesh)[a],y,!kind||y>=0?undefined:welded(mesh)[b]);
        }
      }
    }
  }

  let cachedTarget;
  const targetKey=()=> 'arachne-edit-target:'+currentProject+':'+project.areaId;
  function rememberTarget(){
    if(!active||mode!=='edit'||!project.areaId||!context.modelSha256)return;
    const value=object?JSON.stringify({model:context.modelSha256,id:object.userData.modelingId,
      ids:[...selectedObjects].map(node=>node.userData.modelingId)}):'';
    if(value===cachedTarget)return;
    cachedTarget=value;
    try{if(value)sessionStorage.setItem(targetKey(),value);else sessionStorage.removeItem(targetKey());}catch{}
  }
  function notify() {
    rememberTarget();
    // Outliner navigation, hiding and viewport picks can all change the
    // transform targets without passing through the same selection command.
    const nextKey=mode==='edit'?selected.key():[...selectedObjects].map(node=>node.id).join(',')+'|active:'+object?.id;
    if(selectionKey!==nextKey)lastTransform=null;
    selectionKey=nextKey;
    const objectLabel = selectedObjects.size>1 ? '已选 '+selectedObjects.size+' 个物体' : object?.name;
    let modal=gesture?.knife?.describe()??gesture?.slide?.describe()??gesture?.keyboard?.describe();
    if(gesture?.captured?.proportional){
      modal={...(modal??{tool}),label:[modal?.label,gesture.captured.proportional.label].filter(Boolean).join('　')};
    }
    if(modal&&gesture.pickingBase)modal.label='指定吸附基点，'+snapLabels[gesture.pickingBase]+'，单击或 Enter 确认 / B 返回移动 / Esc 取消变换';
    if(modal&&gesture.duplicate)modal.label='复制　'+modal.label;
    const visibility=new Map(),blockedIds=new Set();
    for(const [id,node] of objects){
      visibility.set(id,visibilityState.status(node));
      if(!isSelectable(node))blockedIds.add(id);
    }
    report({mode,element,elements:[...kinds()],tool,orientation,pivotMode,modal,dragging:!!gesture||saving||!!pendingOperation,sceneItems,triangleCount,binding:context?.binding,projectId:currentProject,selectionVersion,
      sculptLevel:object&&context?.model?.userData?.sculptLevel?.node===object.userData.modelingId?context.model.userData.sculptLevel.count:null,
      activeId:object?.userData.modelingId,selectedIds:[...selectedObjects].map(node=>node.userData.modelingId),elementCount:selected.size,
      hasTransformTarget:!!object&&(mode==='object'||selected.size>0),topologyState,localActive:!!visibilityState?.local,
      selectionKey,
      visibility,blockedIds,
      hasHidden:!!visibilityState?.hasHidden,
      summary:error || (gesture?.keyboard?modal.label:modal?.error||modal?.label) || (saving?'正在保存建模修改…'+(queuedHistory.length?'　历史操作已排队':''):mode==='edit'&&topologyState==='loading'?'正在读取原拓扑…':object
        ? (mode === 'object' ? objectLabel : object.name+'　已选 '+selected.size+' '+(mixed?'个元素':elementNames[element]))
        : '点击模型选择物体')});
  }

  // The edit cage is rebuilt after every transform. Keep its fixed styles
  // alive until close() so the renderer can reuse their programs.
  let helperMaterials={};
  const selectionStyles=new Map();

  function resetOverlay(node) {
    node.removeFromParent();
    if(node.userData.indexedPosition)disposeIndexedModelOverlay(node.geometry);
  }

  function clearSelectionOverlay() {
    if(!marker)return;
    for(const overlay of [...marker.children])resetOverlay(overlay);
    marker.removeFromParent();
    marker=null;
  }

  function welded(mesh) {
    if (welds.has(mesh)) return welds.get(mesh);
    const original = mesh.userData.original.geometry.attributes.position;
    const result = weldModelPositions(original);
    welds.set(mesh,result);
    return result;
  }

  function ownerOf(mesh) {
    return visibilityState.owner(mesh);
  }

  function meshTopology(mesh) {
    if(mesh.userData.wire)return mesh.userData.wire;
    if (!topologyMeta) return null;
    if (!primitiveCache.has(mesh)) {
      const key = mesh.userData.original.userData.modelingPrimitive;
      primitiveCache.set(mesh,primitiveTopology(mesh.geometry,topologyMeta[key]));
    }
    return primitiveCache.get(mesh);
  }

  function sourceAliases(owner) {
    if (objectAliases?.owner===owner) return objectAliases.index;
    const parts = [];
    owner.traverse(mesh=>{
      if ((!mesh.isMesh&&!mesh.userData.wire) || ownerOf(mesh)!==owner) return;
      const source = meshTopology(mesh)?.vertices;
      const weld = !source||source.some(id=>id<0)?welded(mesh):null;
      parts.push({mesh:mesh.userData.modelingMesh,count:mesh.geometry.attributes.position.count,source,weld});
    });
    const index = openModelAliases(parts);
    clearAliases();
    objectAliases={owner,index};
    return index;
  }

  function clearAliases() {
    objectAliases?.index.dispose();
    objectAliases=null;
  }

  function clearLinkedSelection() {
    for(const entry of linkedSelection.values())entry.connectivity.dispose();
    linkedSelection.clear();
  }

  // Inspection, snapping and Edit mode can request the same topology.
  // A locate action must wait for an in-flight request before selecting rows.
  let topologyReady;
  function prepareTopology(projectId) {
    if(topologyState==='idle')topologyReady=prepareTopologyOnce(projectId);
    return topologyReady;
  }

  async function prepareTopologyOnce(projectId) {
    const request = new AbortController();
    topologyRequest = request;
    topologyState = 'loading';
    updateSelection();
    try {
      const [result] = await Promise.all([loadModelTopology(projectId,request.signal),prepareMoveKernel()]);
      if (request.signal.aborted) return;
      if (!moveKernelReady()) throw Error('无法加载原拓扑计算');
      clearAliases();
      topologyMeta = result.primitives;
      bindLooseEdges(wireObjects,ownerOf,meshTopology);
      clearLinkedSelection();
      topologyState = result.matchedPrimitives===result.expectedPrimitives?'ready':'partial';
    } catch {
      if (request.signal.aborted) return;
      topologyState = 'fallback';
    }
    if (topologyRequest===request) {
      topologyRequest = null;
      if (mode==='edit') {
        selected.clear();
        if(restoreSelection&&restoreSelection.projectId===currentProject&&restoreSelection.revision===project.read?.()?.revision){
          restorePeers(restoreSelection.editOwners?.peers);
          const primary=objects.get(restoreSelection.node);
          const restored=restoreSelection.parts??[restoreSelection];
          if(primary){
            const owners=new Set((restoreSelection.editOwners?.ids??[]).map(id=>objects.get(id)).filter(Boolean));
            for(const part of restored)owners.add(objects.get(part.node)??primary);
            assignObjectSelection('assign',[...owners],primary);
          }
          for(const {node,primitive,triangles=[],vertices,edges} of restored){
            const owner=objects.get(node)??primary;
            const mesh=meshes.find(m=>ownerOf(m)===owner&&Number(m.userData.original.userData.modelingPrimitive?.split(':')[1])===primitive);
            if(!owner||!mesh)continue;
            if(restoreSelection.added==='geometry')applyElements(mesh,{},'add');
            else if((element==='vertex'||mixed?.has('vertex'))&&vertices){
              const sources=meshTopology(mesh)?.vertices;
              for(const index of vertices){
                const source=sources?.[index];
                selected.pick(mesh.userData.modelingMesh,owner.id,0,index,0,source,
                  source>=0?undefined:welded(mesh)[index]);
              }
            }
            if((element==='edge'||mixed?.has('edge'))&&edges){
              const sources=meshTopology(mesh)?.vertices;
              for(let i=0;i<edges.length;i+=2){
                const a=edges[i],b=edges[i+1],x=sources?.[a],y=sources?.[b];
                selected.pick(mesh.userData.modelingMesh,owner.id,1,a,b,x,x>=0?undefined:welded(mesh)[a],y,y>=0?undefined:welded(mesh)[b]);
              }
            }
            const visited=new Set();
            if(element==='face'||mixed?.has('face'))for(const row of triangles){
              const polygon=meshTopology(mesh)?.polygonIds?.[row];
              if(polygon!=null&&visited.has(polygon))continue;
              visited.add(polygon);
              selected.pick(mesh.userData.modelingMesh,owner.id,polygon==null?3:2,polygon??row,0,undefined,undefined,undefined,undefined,polygon??row);
            }
          }
          if(restoreSelection.isolatedUV)error='UV 已满，新增面已分配独立材质';
          else if(restoreSelection.temporaryUV)error='UV 已满，新增面使用临时重叠 UV，绘制前请重新展开';
        }else{restorePeers(pendingElements?.peers);recallElements();}
        restoreSelection=null;pendingElements=null;
        updateSelection();
      } else {context.request();notify();}
    }
  }

  function makeSelectionOverlay() {
    clearSelectionOverlay();
    if (!object || mode === 'object' || !selected.size) return;
    const runs=selected.runs();
    if(!runs.length)return;
    const orange = 0xffa34f;
    function style(kind){
      if(selectionStyles.has(kind))return selectionStyles.get(kind);
      let Overlay,material;
      if (kind === 'vertex') {
        Overlay=THREE.Points;
        material=new THREE.PointsMaterial({color:orange,size:7,sizeAttenuation:false,depthTest:false,depthWrite:false,transparent:true,toneMapped:false});
      } else if (kind === 'edge') {
        Overlay=THREE.LineSegments;
        material=new THREE.LineBasicMaterial({color:orange,depthTest:false,depthWrite:false,transparent:true,toneMapped:false});
      } else {
        Overlay=THREE.Mesh;
        material=new THREE.MeshBasicMaterial({
          color:orange,side:THREE.DoubleSide,transparent:true,opacity:.55,depthWrite:false,
          polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2
        });
      }
      selectionStyles.set(kind,{Overlay,material});
      return selectionStyles.get(kind);
    }
    marker=new THREE.Group();
    for(const [order,{mesh,indices,kind}] of runs.entries()){
      const {Overlay,material}=style(kind);
      const overlay=new Overlay(indexedModelOverlay(mesh,indices),material);
      overlay.userData={mesh,indexedPosition:true};
      overlay.frustumCulled=false;
      overlay.matrixAutoUpdate=false;
      // Keep transparent face runs in the original selection order.
      overlay.renderOrder=5+order/runs.length;
      marker.add(overlay);
    }
    overlaysGroup.add(marker);
    updateOverlayMatrices(marker);
  }

  function updateOverlayMatrices(group) {
    for (const overlay of group?.children??[]) {
      const {mesh} = overlay.userData;
      overlay.matrix.copy(mesh.matrixWorld);
      overlay.matrixWorldNeedsUpdate = true;
    }
  }

  function updateHelpers() {
    origins?.update();
    updateOverlayMatrices(helper);
    updateOverlayMatrices(marker);
  }

  function clearHelpers() {
    clearSelectionOverlay();
    if (!helper) return;
    helper.removeFromParent();
    for (const overlay of [...helper.children]) resetOverlay(overlay);
    helper = null;
  }

  function creaseEdgeIndices(mesh, thresholdDegrees = 1) {
    const geometry = mesh.geometry;
    const position = geometry?.attributes?.position;
    if (!position || position.count < 3) return null;
    const index = geometry.index?.array;
    const triCount = Math.floor((index ? index.length : position.count) / 3);
    if (!triCount) return null;
    const alias = mesh.userData.original ? welded(mesh) : weldModelPositions(position);
    const threshold = Math.cos(thresholdDegrees * Math.PI / 180);
    const visible=viewportCreaseEdges(position,index,alias,threshold);
    if(visible!==undefined)return visible;
    const vertexCount = alias.length;
    const ax = new THREE.Vector3(), bx = new THREE.Vector3(), cx = new THREE.Vector3();
    const ab = new THREE.Vector3(), ac = new THREE.Vector3();
    const edges = new Map();
    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index[t * 3] : t * 3;
      const i1 = index ? index[t * 3 + 1] : t * 3 + 1;
      const i2 = index ? index[t * 3 + 2] : t * 3 + 2;
      ax.fromBufferAttribute(position, i0);
      bx.fromBufferAttribute(position, i1);
      cx.fromBufferAttribute(position, i2);
      ab.subVectors(bx, ax);
      ac.subVectors(cx, ax).cross(ab);
      const len = ac.length();
      const nx = len > 1e-12 ? ac.x / len : 0;
      const ny = len > 1e-12 ? ac.y / len : 0;
      const nz = len > 1e-12 ? ac.z / len : 0;
      const tri = [i0, i1, i2];
      for (let e = 0; e < 3; e++) {
        const ra = tri[e], rb = tri[(e + 1) % 3];
        const wa = alias[ra], wb = alias[rb];
        if (wa === wb) continue;
        const key = Math.min(wa, wb) * vertexCount + Math.max(wa, wb);
        const existing = edges.get(key);
        if (!existing) {
          edges.set(key, {ra, rb, nx, ny, nz, count: 1, keep: true});
        } else {
          existing.count++;
          if (existing.count === 2) {
            const dot = existing.nx * nx + existing.ny * ny + existing.nz * nz;
            existing.keep = dot < threshold;
          } else {
            existing.keep = true;
          }
        }
      }
    }
    const out = [];
    for (const entry of edges.values()) {
      if (entry.keep) out.push(entry.ra, entry.rb);
    }
    return out.length ? new Uint32Array(out) : null;
  }

  function makeHelpers() {
    clearHelpers();
    origins.setObjects(mode==='object'?[...selectedObjects]:object?[object]:[],object);
    context.setObjectOutline?.(mode==='object'?[...selectedObjects]:[],decorations,mode==='object'?object:null);
    for(const mesh of wireObjects){
      if(!isVisible(mesh)||!inLocalView(mesh))continue;
      const editing=mode==='edit'&&selectedObjects.has(ownerOf(mesh));
      const geometry=indexedModelOverlay(mesh,mesh.userData.wire.edgeIndices);
      const color=editing?0x101010:selectedObjects.has(ownerOf(mesh))?0xffad48:0x949494;
      const wire=new THREE.LineSegments(geometry,helperMaterials[color]??=new THREE.LineBasicMaterial({color,toneMapped:false}));
      wire.matrixAutoUpdate=false;wire.frustumCulled=false;wire.userData={mesh,indexedPosition:true};
      helper??=new THREE.Group();helper.add(wire);
      if(editing&&kinds().has('vertex')){
        const shape=indexedModelOverlay(mesh,Uint32Array.from(mesh.userData.wire.vertices,(_,i)=>i));
        const dots=new THREE.Points(shape,helperMaterials.dots??=new THREE.PointsMaterial({color:0x171717,size:5,sizeAttenuation:false}));
        dots.userData={mesh,indexedPosition:true};dots.matrixAutoUpdate=false;dots.frustumCulled=false;helper.add(dots);
      }
    }
    if (!object || mode==='object'||mode==='sculpt'){
      if(helper){overlaysGroup.add(helper);updateHelpers();}
      return;
    }
    helper??=new THREE.Group();
    for(const member of selectedObjects)member.traverseVisible(mesh => {
      if(context.model.userData.modifierDisplay?.some(s=>s.node===member.userData.modelingId&&s.display.cage===false))return;
      if (!mesh.isMesh||ownerOf(mesh)!==member) return;
      const topology = meshTopology(mesh);
      const triCount = Math.floor((mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3);
      const authored = mesh.userData.original?.geometry?.userData?.arachneFaceGroups;
      const hasFaceGroups = !!topology?.faces && (topology.faces.size < triCount || Array.isArray(authored));
      const edgeIndices = hasFaceGroups ? topology.edgeIndices : (creaseEdgeIndices(mesh) ?? topology?.edgeIndices);
      let overlay;
      if (edgeIndices?.length) {
        const shape=indexedModelOverlay(mesh,edgeIndices);
        overlay = new THREE.LineSegments(shape,helperMaterials.edge??=new THREE.LineBasicMaterial({
          color:0x252525,transparent:true,opacity:.5,depthWrite:false
        }));
        overlay.frustumCulled = false;
        overlay.userData.indexedPosition = true;
      } else {
        overlay = new THREE.Mesh(mesh.geometry,helperMaterials.wireframe??=new THREE.MeshBasicMaterial({
          color:0x252525,wireframe:true,transparent:true,opacity:.5,depthWrite:false,
          polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1
        }));
      }
      overlay.userData.mesh = mesh;
      overlay.matrixAutoUpdate = false;
      helper.add(overlay);
      const seams=mesh.userData.original?.geometry?.userData?.arachneSeams;
      if(Array.isArray(seams)&&seams.length&&seams.every(pair=>Array.isArray(pair)&&pair.length===2&&
          pair.every(i=>Number.isSafeInteger(i)&&i>=0&&i<mesh.geometry.attributes.position.count))){
        const marked=new THREE.LineSegments(indexedModelOverlay(mesh,new Uint32Array(seams.flat())),
          helperMaterials.seam??=new THREE.LineBasicMaterial({toneMapped:false,color:0xef3950,transparent:true,opacity:.96,depthWrite:false}));
        marked.frustumCulled=false;marked.matrixAutoUpdate=false;marked.renderOrder=3;
        marked.userData={mesh,indexedPosition:true};helper.add(marked);
      }
      if (mixed?.has('vertex')||element === 'vertex') {
        const points = new THREE.Points(mesh.geometry,helperMaterials.points??=new THREE.PointsMaterial({
          color:0x232323,size:3,sizeAttenuation:false,depthWrite:false
        }));
        points.userData.mesh = mesh;
        points.matrixAutoUpdate = false;
        helper.add(points);
      }
    });
    overlaysGroup.add(helper);
    updateHelpers();
  }

  function selectionTargets() {
    if (mode === 'object') {
      return visibilityState.hierarchyTargets(selectedObjects,false).map(node=>({id:node.userData.modelingId}));
    }
    return selected.size?selected.targets():[];
  }

  function resolveTargets(items) {
    const groups=Map.groupBy(items,item=>ownerOf(item.mesh));
    return Array.from(groups,([owner,items])=>sourceAliases(owner).targets(
      items.map(({mesh,indices})=>({mesh:mesh.userData.modelingMesh,indices})))).flat();
  }

  const savedAxes=values=>Array.isArray(values)&&values.length===4&&values.every(Number.isFinite)&&
    Math.abs(Math.hypot(...values)-1)<1e-5?new THREE.Quaternion().fromArray(values).normalize():null;
  let customAxes=savedAxes(project.axes?.custom),cursorAxes=savedAxes(project.axes?.cursor)??worldAxes.clone();
  function orientationFrame(space=orientation){
    if(space==='global')return worldAxes.clone();
    if(space==='view')return context.getCamera().getWorldQuaternion(new THREE.Quaternion());
    if(space==='cursor')return cursorAxes.clone();
    if(space==='custom'&&customAxes)return customAxes.clone();
    const local=modelOrientation(object,'local');
    return space==='local'||mode!=='edit'?local:selectionOrientation(selected.last(),local);
  }
  function selectionCenter(kind=pivotMode) {
    if(kind==='cursor')return new THREE.Vector3(...(project.read?.()?.paint.sceneCursor||[0,0,0])).applyQuaternion(worldAxes);
    if (mode === 'object') {
      if(kind==='active'&&object)return object.getWorldPosition(new THREE.Vector3());
      if(kind==='bounds')return modelPivotPoint([...selectedObjects].map(node=>node.getWorldPosition(new THREE.Vector3())),kind);
      return objectOriginCenter(selectedObjects);
    }
    const entries=kind==='active'?[selected.last()]:selected.vertexRuns();
    return new THREE.Vector3(...modelEditPivotGeometry(entries,mesh=>({
      world:mesh.matrixWorld,position:mesh.geometry.attributes.position,sources:meshTopology(mesh)?.vertices,
      weld:()=>welded(mesh),meshId:mesh.id,ownerId:ownerOf(mesh).id,
    }),kind==='bounds'));
  }

  function updateSelection({elementsOnly=false,restoredGeometry=false}={}) {
    if (!active) return;
    // Toggling off the last edge, for example, can leave only vertices.
    // Keep all enabled modes, but target the remaining kind for tools and menus.
    if(mode==='edit'&&mixed&&selected.size){
      const kind=entryKind(selected.last().indices);
      if(kind!==element&&!heterogeneous(kind))element=kind;
    }
    root.updateMatrixWorld(true);
    // Changing picked elements leaves the edit owners, cage and visible
    // element modes intact. Refresh the highlight without rebuilding edges.
    const reuse=mode==='edit'&&helper&&(elementsOnly||restoredGeometry);
    if(reuse)updateHelpers();
    else makeHelpers();
    if(!reuse||!restoredGeometry)makeSelectionOverlay();
    gizmo.detach();
    if (object && (mode === 'object' || selected.size)) {
      pivot.position.copy(selectionCenter());
      pivot.quaternion.copy(orientationFrame());
      pivot.scale.setScalar(1);
      pivot.updateMatrixWorld(true);
      gizmo.attach(pivot);
    }
    context.request();
    notify();
  }

  function hitAt(event,near=false){
    const {left,top,width,height} = context.canvas.getBoundingClientRect();
    if(!width||!height||event.clientX<left||event.clientX>=left+width||event.clientY<top||event.clientY>=top+height)return {};
    const camera = context.getCamera();
    const cursor = new THREE.Vector2(event.clientX-left,event.clientY-top);
    const ndc = new THREE.Vector2();
    const pickAt = (x,y) => {
      raycaster.setFromCamera(ndc.set(x/width*2-1,1-y/height*2),camera);
      return raycaster.intersectObject(root,true).find(hit=>!hit.object.userData.meshPaintPreview&&!hit.object.parent?.userData.meshPaintPreview&&context.pickVisible(hit.object,root)&&inLocalView(hit.object)&&isSelectable(hit.object));
    };
    let hit = pickAt(cursor.x,cursor.y);
    if (!hit && near) {
      for (const [dx,dy] of [[5,0],[-5,0],[0,5],[0,-5]]) {
        hit = pickAt(cursor.x+dx,cursor.y+dy);
        if (hit) break;
      }
    }
    return {hit,cursor,camera,width,height};
  }
  let previewSources;
  function hoverEdge(event){
    if(!previewSources)return findEdge(event);
    // Raycast the source mesh synchronously, without dropping the previous frame.
    for(const [m,v] of previewSources)m.visible=v;
    try{return findEdge(event);}
    finally{for(const m of previewSources.keys())m.visible=false;}
  }
  function findEdge(event,forPick=false){
    if(!event||!active||mode!=='edit'||topologyState!=='ready'||!object)return null;
    const {hit,cursor,camera,width,height}=hitAt(event,true);
    if(!hit?.face||!selectedObjects.has(ownerOf(hit.object)))return null;
    const mesh=hit.object,t=meshTopology(mesh),edges=t?.faces.get(t.polygonIds[hit.faceIndex])?.edges;
    if(!edges?.length)return null;
    const edge=Array.from(queryNearestModelElement(mesh.geometry.attributes.position,edges,true,mesh.matrixWorld,camera,cursor,width,height));
    const primitive=Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]);
    if(edge.length!==2||!Number.isInteger(primitive))return null;
    if(forPick)return {mesh,edge};
    const owner=ownerOf(mesh),target={node:owner.userData.modelingId,primitive,edge};
    const multi=meshes.some(m=>m!==mesh&&ownerOf(m)===owner);
    return {type:'loop',...target,...multi&&{targets:[target]}};

  }
  function pickLoop(event){
    if(!canEditSelection())return false;
    const hit=findEdge(event,true);
    if(!hit)return false;
    const {mesh,edge:[first,second]}=hit,owner=ownerOf(mesh),ids=meshTopology(mesh).vertices;
    const modes=kinds(),kind=modes.has('face')?'face':modes.has('edge')?'edge':'vertex';
    const parts=editMeshes().filter(m=>!m.userData.wire&&ownerOf(m)===owner)
      .map(m=>({mesh:m.userData.modelingMesh,topology:meshTopology(m)}));
    const action=event.ctrlKey||event.metaKey?'ring':'loop';
    const seed={a:ids[first],b:ids[second],toggle:event.shiftKey};
    const oldSize=selected.size,previous=object;
    if(!selected.neighborhood(parts,owner.id,kind,action,false,seed)){
      error=kind==='face'?'请选择相连四边面上的边':'需要完整的网格拓扑才能选择循环边';
      notify();return true;
    }
    if(!seed.toggle||selected.size>=oldSize){element=kind;object=owner;}
    error='';selectionVersion++;updateSelection({elementsOnly:previous===object});
    return true;
  }
  function pick(event, contextMenu=false) {
    if (!active || saving || (mode==='edit'&&topologyState==='loading')) return;
    // TransformControls can grab a tap over a nearby part before its handle moves.
    const handleTap=mode==='object'&&gizmo.dragging&&gesture&&!gesture.keyboard&&!gesture.moved;
    if ((gesture||gizmo.dragging)&&!handleTap) return;
    // Within one edit owner, picking only changes the highlighted rows.
    // Changing the active owner must refresh the origin and outline as well.
    const previous=object;
    const view=hitAt(event,mode==='edit'&&element!=='face');
    const {hit,cursor,camera,width,height}=view;
    if(wireObjects.size&&(mode==='object'||mode==='edit'&&(kinds().has('edge')||kinds().has('vertex')))){
      const visible=m=>isSelectable(m)&&isVisible(m)&&inLocalView(m)&&(mode==='object'||selectedObjects.has(ownerOf(m)));
      const vertex=mode==='edit'&&kinds().has('vertex');
      const wire=(vertex&&pickLooseEdges(wireObjects,visible,view,true))||
        ((mode==='object'||kinds().has('edge'))&&pickLooseEdges(wireObjects,visible,view,false));
      if(wire){
        if(handleTap)gizmo.pointerUp(null);
        const {mesh,indices}=wire,member=ownerOf(mesh);
        if(mode==='object'){
          if(!contextMenu||!selectedObjects.has(member))selectObject(member.userData.modelingId,event.shiftKey);
        }else{
          if(!event.shiftKey)selected.clear();
          object=member;element=indices.length===1?'vertex':'edge';
          const [a,b]=indices,ids=mesh.userData.wire.vertices;
          selected.pick(mesh.userData.modelingMesh,member.id,indices.length-1,a,b,ids[a],
            ids[a]<0?welded(mesh)[a]:undefined,ids[b],ids[b]<0?welded(mesh)[b]:undefined);
          error='';selectionVersion++;updateSelection({elementsOnly:previous===object});
        }
        return true;
      }
    }
    if (handleTap) {
      if (!hit?.face) return;
      gizmo.pointerUp(null);
    }
    const owner=hit?.face&&ownerOf(hit.object);
    // Only an empty Edit session can acquire its first mesh from the viewport.
    // A miss, including geometry outside the session, cannot retarget edits.
    const outside=mode==='edit'&&(selectedObjects.size||hiddenEditOwners.size)&&!selectedObjects.has(owner);
    if (!owner||outside) {
      if(contextMenu||event.shiftKey)return false;
      error='';
      if (mode === 'object') {
        object = null;
        selectedObjects.clear();
      }
      selected.clear();
      updateSelection({elementsOnly:true});
      return;
    }
    error='';
    if (mode === 'object') {
      if(contextMenu&&selectedObjects.has(owner))return true;
      const material=hit.object.userData.original?.userData.viewportOriginalMaterials?.[hit.face.materialIndex];
      selectObject(owner.userData.modelingId,event.shiftKey,material?.userData.sourceMaterial||material?.name);
      return true;
    }
    if (!event.shiftKey||!selectedObjects.has(owner)) selected.clear();
    if (!selectedObjects.has(owner)) {
      selectedObjects.clear();
      selectedObjects.add(owner);
    }
    object = owner;
    if (mode === 'edit') {
      const mesh = hit.object, {a,b,c} = hit.face;
      const geometry = meshTopology(mesh);
      const polygonId = geometry?.polygonIds?.[hit.faceIndex];
      const polygon = geometry?.faces?.get(polygonId);
      if(mixed)element=mixedPick(mesh,polygon,hit.face,camera,cursor,width,height,mixed);
      let indices = polygon?.triangles || [a,b,c];
      if (element !== 'face') {
        const edges = polygon?.edges;
        const edge=element==='edge';
        const candidates=edge?(edges?.length?edges:[a,b,b,c,c,a]):polygon?.vertices??[a,b,c];
        indices=queryNearestModelElement(mesh.geometry.attributes.position,candidates,edge,mesh.matrixWorld,camera,cursor,width,height);
      }
      if (indices.length) {
        const part=mesh.userData.modelingMesh;
        if(element==='face')selected.pick(part,owner.id,polygon?2:3,polygon?polygonId:hit.faceIndex,0,
          undefined,undefined,undefined,undefined,polygonId??hit.faceIndex);
        else{
          const [first,second]=indices,sourceA=geometry?.vertices[first],sourceB=geometry?.vertices[second];
          selected.pick(part,owner.id,element==='vertex'?0:1,first,second,
            sourceA,sourceA>=0?undefined:welded(mesh)[first],sourceB,
            second===undefined||sourceB>=0?undefined:welded(mesh)[second]);
        }
      }
    }
    updateSelection({elementsOnly:previous===object});
  }

  function applyElements(mesh,filter,action,kind=element){
    const topology=meshTopology(mesh),sources=topology?.vertices;
    const weld=kind!=='face'&&(!sources||sources.some(id=>!(id>=0)))?welded(mesh):undefined;
    selected.apply(mesh.geometry,topology,kind,filter,action,mesh.userData.modelingMesh,ownerOf(mesh).id,
      kind==='face'?undefined:sources,weld);
  }

  function canEditSelection(){
    return !!(active&&mode==='edit'&&object&&topologyState!=='loading'&&!gesture&&!saving&&!pendingOperation&&!gizmo.dragging);
  }
  function editMeshes(){
    return meshes.filter(mesh=>selectedObjects.has(ownerOf(mesh))&&isSelectable(mesh)&&isVisible(mesh)&&inLocalView(mesh));
  }
  function multipleOwners(){
    return selected.runs().some(item=>ownerOf(item.mesh)!==object);
  }
  function componentParts(includeOwners=false,kind=element,convert=false){
    // Destructive single-mesh operations still require a single owner.
    if(!includeOwners&&(multipleOwners()||!convert&&heterogeneous()))return null;
    const parts=[],byMesh=new Map();
    let entries=selected.values();
    if(convert&&kind!=='vertex'&&(kind!==element||heterogeneous())){
      const rows=convertedSelection(kind);
      entries=[];
      for(let i=0;i<(rows?.length??0);i+=4)entries.push(resolveSelection(...rows.subarray(i,i+4)));
    }
    if(kind==='vertex'){
      // Match transform selection across split UV seams and material slots.
      for(const target of selectionTargets())byMesh.set(meshes[target.mesh],{selected:target.vertices});
    }else for(const entry of entries){
      if(entryKind(entry.indices)!==kind)continue;
      if(!byMesh.has(entry.mesh))byMesh.set(entry.mesh,{selected:[],polygons:new Set()});
      const rows=byMesh.get(entry.mesh);
      if(kind==='edge')rows.selected.push(...entry.indices);
      else if(entry.triangle!=null)rows.selected.push(entry.triangle);
      else rows.polygons.add(entry.polygon);
    }
    for(const mesh of editMeshes()){
      const rows=byMesh.get(mesh);
      if(!rows)continue;
      const primitive=Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]);
      if(!Number.isInteger(primitive)||primitive<0)return null;
      if(kind==='face'){
        meshTopology(mesh)?.polygonIds?.forEach((id,i)=>{if(rows.polygons.has(id))rows.selected.push(i);});
      }
      if(rows.selected.length){
        const part={primitive,selected:rows.selected};
        if(includeOwners)part.node=ownerOf(mesh).userData.modelingId;
        parts.push(part);
      }
    }
    return parts;
  }
  // The native connectivity kernel namespaces source vertices within one object.
  // Convert each object's rows independently, then merge back using its actual owner.
  function convertedSelection(action,expand=false){
    const result=[];
    const linked=Array.from(wireObjects).some(m=>selectedObjects.has(ownerOf(m)));
    // A shared vertex can be represented by either the surface or the wire.
    // Resolve aliases before switching modes, then add (never toggle) shared
    // rows so the same endpoint cannot cancel itself out.
    const vertices=linked&&(action==='vertex'||element==='vertex'&&!mixed&&['edge','face'].includes(action))
      ?new Map(selectionTargets().map(t=>[meshes[t.mesh],t.vertices])):null;
    const addVertices=(temp,mesh,ids)=>{
      const topology=meshTopology(mesh);
      temp.addRows(mesh.userData.modelingMesh,ownerOf(mesh).id,'vertex',ids,topology,
        !topology?.vertices||topology.vertices.some(id=>id<0)?welded(mesh):null);
    };
    if(vertices&&action==='vertex'){
      const temp=createModelEditSelection(resolveSelection);
      try{
        for(const [mesh,ids] of vertices)addVertices(temp,mesh,ids);
        return temp.packed()??new Uint32Array();
      }finally{temp.dispose();}
    }
    if(linked){
      const byMesh=Map.groupBy(selected.values(),entry=>entry.mesh);
      for(const mesh of wireObjects){
        const entries=vertices?.has(mesh)?Array.from(vertices.get(mesh),i=>({mesh,indices:[i]})):byMesh.get(mesh);
        if(!entries?.length)continue;
        if(!['vertex','edge','face'].includes(action))return null;
        const stride=action==='edge'?2:1,ids=wireSelection(entries,action,expand);
        const block=new Uint32Array(ids.length/stride*4);
        for(let i=0;i<ids.length;i+=stride)block.set([mesh.userData.modelingMesh,stride-1,ids[i],stride===2?ids[i+1]:0],i/stride*4);
        result.push(block);
      }
    }
    const grouped=Map.groupBy(editMeshes().filter(m=>!m.userData.wire),ownerOf);
    // Preserve per-object order without scanning all picks for every owner.
    const picks=!vertices&&selected.size?selected.packedByOwner(meshes.map(ownerOf)):null;
    for(const [owner,parts] of grouped){
      const rows=picks?.get(owner);
      if(!vertices&&!rows&&action!=='boundary')continue;
      const temp=createModelEditSelection(resolveSelection);
      try{
        if(vertices){
          for(const mesh of parts)if(vertices.has(mesh))addVertices(temp,mesh,vertices.get(mesh));
        }else if(rows)restoreEditRows(rows,temp);
        if(!temp.size&&action!=='boundary')continue;
        if(!temp.neighborhood(parts.map(m=>({mesh:m.userData.modelingMesh,topology:meshTopology(m)})),owner.id,element,action,expand))return null;
        if(temp.size)result.push(temp.packed());
      }finally{temp.dispose();}
    }
    const output=new Uint32Array(result.reduce((n,r)=>n+r.length,0));
    let offset=0;
    for(const block of result){output.set(block,offset);offset+=block.length;}
    return output;
  }
  function selectNeighborhood(action,expand=false){
    if(!canEditSelection()||!selected.size&&action!=='boundary')return false;
    const hadVertices=kinds().has('vertex');
    const switching=['vertex','edge','face'].includes(action);
    // With a single surface owner the live handle already contains the
    // exact inputs for Rust. Conversion publishes only on a complete visit.
    const direct=switching&&selectedObjects.size===1&&selectedObjects.has(object)&&topologyState==='ready'&&
      !Array.from(wireObjects).some(mesh=>ownerOf(mesh)===object);
    const rows=direct?null:convertedSelection(action,expand);
    const parts=direct?editMeshes():null;
    const capacity=direct&&!mixed&&!expand&&selected.size===fullSelectionSize(parts,new Set([element]))
      ?fullSelectionSize(parts,new Set([action])):0;
    const ok=direct?selected.neighborhood(parts.map(m=>({
      mesh:m.userData.modelingMesh,topology:meshTopology(m)
    })),object.id,element,action,expand,null,capacity):!!rows;
    if(!ok){
      error='需要完整的网格拓扑才能调整选区';notify();return false;
    }
    if(switching){mixed=null;element=action;}
    if(direct)pendingElements=null;
    else{
      selected.clear();pendingElements={id:object.userData.modelingId,element,rows};recallElements();
    }
    // Edge and face modes share the same cage. A mode change only
    // changes the helpers when it adds or removes the vertex dots.
    error='';selectionVersion++;updateSelection({elementsOnly:hadVertices===kinds().has('vertex')});
    return true;
  }
  // Each GLB primitive is a mesh in the editing view. Always use its
  // source binding, even when shading or the preview replaces its material.
  function boundMaterial(mesh){
    const m=mesh?.userData.original?.userData.viewportOriginalMaterials?.[0];
    return m?.userData?.sourceMaterial||m?.name;
  }
  function selectSameMaterial(){
    if(!active||!object||gesture||saving||pendingOperation||gizmo.dragging)return false;
    if(mode==='edit'){
      if(!canEditSelection()||element!=='face'||!selected.size)return false;
      const names=new Set(selected.runs().map(item=>boundMaterial(item.mesh)).filter(Boolean));
      if(!names.size)return false;
      for(const mesh of editMeshes())if(names.has(boundMaterial(mesh)))applyElements(mesh,{},'extend');
    }else{
      const slot=materialSlots.get(object)||boundMaterial(meshes.find(m=>ownerOf(m)===object));
      if(!slot)return false;
      const targets=new Set();
      for(const mesh of meshes)if(boundMaterial(mesh)===slot){
        const node=ownerOf(mesh);
        if(node&&isSelectable(node))targets.add(node);
      }
      if(!targets.has(object))return false;
      assignObjectSelection('assign',[...targets],object);
    }
    error='';selectionVersion++;updateSelection({elementsOnly:true});return true;
  }
  function selectLinked(event,subtract=false){
    if(!canEditSelection())return false;
    let seeds;
    if(event){
      const {hit}=hitAt(event,true);
      if(!hit?.face||!selectedObjects.has(ownerOf(hit.object)))return false;
      seeds=[{mesh:hit.object,indices:[hit.face.a,hit.face.b,hit.face.c]}];
    }else{
      if(!selected.size)return false;
      // Connectivity uses the union of mesh-local vertices, independent
      // of the selected edge or face that first contributed each one.
      seeds=selected.vertexRuns();
    }
    const ready=[];
    for(const [owner,group] of linkedEditGroups(editMeshes(),seeds,ownerOf)){
      const edit=group.meshes;
      let cached=linkedSelection.get(owner);
      if(!cached||cached.meshes.length!==edit.length||edit.some((mesh,i)=>mesh!==cached.meshes[i])){
        const connectivity=buildModelConnectivity(edit,meshTopology,welded);
        if(!connectivity){error='无法加载关联选择计算';notify();return false;}
        cached?.connectivity.dispose();
        cached={meshes:edit,connectivity};
        linkedSelection.set(owner,cached);
      }
      if(cached.connectivity.select(group.seeds))ready.push(cached);
    }
    const action=subtract?'subtract':'extend';
    selected.batchBox(action,()=>{
      for(const {meshes,connectivity} of ready){
        for(const mesh of meshes)for(const kind of kinds())applyElements(mesh,{connectivity},action,kind);
      }
    });
    error='';selectionVersion++;updateSelection({elementsOnly:true});return true;
  }

  function invertSelection(){
    if(!active||gesture||saving||pendingOperation||gizmo.dragging)return false;
    if(mode==='edit'){
      if(!canEditSelection())return false;
      selected.invert();
      try{for(const mesh of editMeshes())for(const kind of kinds())applyElements(mesh,{},'invert',kind);}
      finally{selected.finishInvert();}
    }else{
      assignObjectSelection('invert');
    }
    error='';selectionVersion++;updateSelection({elementsOnly:true});return true;
  }

  function assignObjectSelection(action,targets=[],preferred=object){
    const plan=visibilityState.selection(action,selectedObjects,preferred,targets);
    selectedObjects.clear();
    for(const node of plan.selected){
      if(isSelectable(node))selectedObjects.add(node);
    }
    object=plan.active&&selectedObjects.has(plan.active)?plan.active:([...selectedObjects].at(-1)??null);
  }

  function boxSelect(rect,action){
    if(studio.extend&&action==='replace')action='extend';
    if(!active||gesture||saving||gizmo.dragging||(mode==='edit'&&(!object||topologyState==='loading')))return false;
    if(!moveKernelReady()){error='无法加载框选计算';notify();return false;}
    const camera=context.getCamera();
    camera.updateMatrixWorld();
    root.updateMatrixWorld(true);
    const clip=new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    const transform=new THREE.Matrix4();
    if(action==='replace'&&mode==='edit')selected.clear();
    const hits=new Set();
    const collect=()=>{
      for(const mesh of meshes){
        if(!isVisible(mesh)||!inLocalView(mesh)||!isSelectable(mesh))continue;
        const owner=ownerOf(mesh);
        if(!owner||(mode==='edit'?!selectedObjects.has(owner):hits.has(owner)))continue;
        const matrix=transform.multiplyMatrices(clip,mesh.matrixWorld);
        if(mode==='edit'){
          for(const kind of kinds())applyElements(mesh,{hits:queryModelMarquee(mesh.geometry,meshTopology(mesh),kind,matrix,rect)},
            action==='replace'||action==='extend'?'add':action,kind);
        }
        else if(queryModelMarquee(mesh.geometry,null,'object',matrix,rect))hits.add(owner);
      }
    };
    if(mode==='object'){collect();assignObjectSelection(action,hits);}
    else selected.batchBox(action,collect);
    error='';selectionVersion++;
    updateSelection({elementsOnly:true});
    return true;
  }

  // Count only distinct authored rows. At seams or unordered IDs let the
  // kernel grow on demand so repeated copies cannot inflate a reservation.
  function fullSelectionSize(parts,modes){
    const last=new Map();
    let count=0;
    for(const mesh of parts){
      const topology=meshTopology(mesh);
      if(modes.has('face')){
        if(!topology?.faces)return 0;
        count+=topology.faces.size;
      }
      if(!modes.has('vertex')&&!modes.has('edge'))continue;
      if(!topology?.vertices||mesh.userData.wire)return 0;
      const owner=ownerOf(mesh);
      let previous=last.get(owner)??-1;
      for(const id of topology.vertices){
        if(id!==(id|0)||id<=previous)return 0;
        previous=id;
      }
      last.set(owner,previous);
      if(modes.has('vertex'))count+=topology.vertices.length;
      if(modes.has('edge')){
        if(!topology.edgeIndices)return 0;
        count+=topology.edgeIndices.length/2;
      }
    }
    return count;
  }

  function selectAll(include=true){
    if(!active||gesture||saving||pendingOperation||gizmo.dragging)return false;
    if(mode==='edit'){
      if(!object||topologyState==='loading')return false;
      const parts=include?editMeshes():[],modes=kinds();
      selected.clear(fullSelectionSize(parts,modes));
      for(const mesh of parts)for(const kind of modes)applyElements(mesh,{},'add',kind);
    }else{
      assignObjectSelection(include?'all':'assign');
    }
    error='';selectionVersion++;
    updateSelection({elementsOnly:true});
    return true;
  }

  function selectObject(id, extend = false, materialName) {
    const node = objects.get(id);
    if (!active || gesture || saving || !node || !isSelectable(node) || !isVisible(node) || !inLocalView(node)) return;
    error = '';selectionVersion++;
    if (mode === 'object') {
      const next=objectClickSelection([...selectedObjects],object,node,extend);
      selectedObjects.clear();for(const item of next.selected)selectedObjects.add(item);
      object=next.active;
      if(object===node&&materialName)materialSlots.set(node,materialName);
    } else if (object !== node) {
      selected.clear();
      selectedObjects.clear();
      selectedObjects.add(node);
      object = node;
    }
    updateSelection();
  }

  function sourceNameOf(node) {
    return node?.userData?.original?.userData?.modelingLabel || node?.userData?.modelingLabel || node?.name || '';
  }

  function isExcluded(node) {
    if (!excludedNames.size) return false;
    const owner = ownerOf(node) || node;
    return excludedNames.has(sourceNameOf(owner));
  }

  function isSelectable(node) {
    if (isExcluded(node)) return false;
    if (!unselectableNames.size) return true;
    const owner = ownerOf(node) || node;
    return !unselectableNames.has(sourceNameOf(owner));
  }

  function isVisible(node) {
    return visibilityState.visible(node) && !isExcluded(node);
  }

  function inLocalView(node) {
    return visibilityState.inLocal(node) && !isExcluded(node);
  }

  function applyLocalView() {
    for (const mesh of meshes) {
      mesh.layers.mask = inLocalView(mesh) ? mesh.userData.originalLayers : 0;
    }
    context.request();
  }

  function setSceneRestrictions({excluded = [], unselectable = []} = {}) {
    const nextEx = new Set(excluded), nextUn = new Set(unselectable);
    const sameSet = (a, b) => a.size === b.size && [...a].every(v => b.has(v));
    if (sameSet(excludedNames, nextEx) && sameSet(unselectableNames, nextUn)) return;
    excludedNames = nextEx;
    unselectableNames = nextUn;
    if (!active) return;
    applyLocalView();
    if(hiddenEditOwners.size||[...selectedObjects].some(node=>!isSelectable(node)))visibilityChanged();
    else notify();
  }

  function leaveLocalView() {
    if (!visibilityState.local) return;
    const camera = localCamera;
    localCamera = null;
    visibilityState.update('leave');
    applyLocalView();
    if (camera) context.restoreCamera(camera);
  }

  function toggleLocalView() {
    if (!active || gesture || saving) return false;
    if (visibilityState.local) {
      leaveLocalView();
      updateSelection();
      return true;
    }
    if (!selectedObjects.size) return false;
    localCamera = context.readCamera();
    visibilityState.update('isolate',selectedObjects);
    applyLocalView();
    frameSelection();
    notify();
    return true;
  }

  function visibilityChanged() {
    const changes=mode==='edit'&&updateHiddenEditOwners(hiddenEditOwners,selectedObjects,isSelectable,
      node=>isVisible(node)&&inLocalView(node));
    if(changes?.removed&&topologyState==='ready')rememberEditRows();
    assignObjectSelection('prune');
    // An outliner lock can remove one owner while the others stay in Edit
    // mode. Keep exactly their components, even if the active owner changed.
    if(selected.size)selected.retain(editMeshes().map(mesh=>mesh.userData.modelingMesh));
    for(const node of changes?.shown??[]){
      selectedObjects.add(node);object??=node;
      if(topologyState==='ready'){
        const rows=unpackEditSelection(lastEdit.get(node),kinds());
        if(rows)restoreEditRows(rows);
      }
    }
    selectionVersion++;error = '';
    updateSelection();
  }

  // Query the rendered hierarchy without computing bounding boxes for every node.
  function viewportRows(names={}){
    const materials=new Map();
    for(const mesh of meshes){
      const owner=ownerOf(mesh);
      if(!materials.has(owner))materials.set(owner,new Set());
      for(const m of mesh.userData.original?.userData.viewportOriginalMaterials||[]){
        const name=m?.userData?.sourceMaterial||m?.name;
        if(name)materials.get(owner).add(name);
      }
    }
    return sceneItems.map(({id,label,parentId})=>{
      const node=objects.get(id);
      return {id,parentId,source:label,name:Object.hasOwn(names,label)?names[label]:label,
        materials:[...(materials.get(node)??[])],selected:selectedObjects.has(node),selectable:isSelectable(node),
        hidden:!visibilityState.visible(node),visibility:isExcluded(node)?'excluded':visibilityState.status(node)};
    });
  }

  function viewportInfo(){
    if(!active||!visibilityState)return null;
    const counts={visible:0,hidden:0,inherited:0,outside:0,excluded:0};
    for(const node of objects.values())counts[isExcluded(node)?'excluded':visibilityState.status(node)]++;
    return {model:context.modelSha256,total:objects.size,counts,local:visibilityState.local,
      selection:[...selectedObjects].map(node=>node.userData.modelingId),activeId:object?.userData.modelingId??null};
  }

  function applyViewport(action,ids){
    if(!active||mode!=='object'||gesture||saving||pendingOperation||gizmo.dragging)throw Error('物体模式不可用或操作尚未完成');
    const nodes=ids.map(id=>objects.get(id));
    if(nodes.includes(undefined))throw Error('视口物体已变化');
    switch(action){
      case 'frame':if(!frameObjects(ids))throw Error('无法聚焦空物体');return;
      case 'hide':case 'show':setObjectVisibility(ids,action==='show');return;
      case 'show-all':showAll();return;
      case 'exit-local':
        if(visibilityState.local){leaveLocalView();updateSelection();}
        return;
      case 'all':case 'clear':selectAll(action==='all');return;
      case 'invert':invertSelection();return;
      case 'isolate':
        // Replace the local roots without overwriting the original camera.
        if(visibilityState.local)visibilityState.update('leave');
        else localCamera=context.readCamera();
        visibilityState.update('isolate',nodes);
        applyLocalView();
        break;
    }
    selected.clear();
    const op=({add:'extend',remove:'subtract',toggle:'toggle'})[action]??'assign';
    assignObjectSelection(op,nodes,action==='remove'?object:nodes.at(-1));
    error='';selectionVersion++;
    if(action==='hide-unselected'){hideUnselected();return;}
    updateSelection();
    if(action==='isolate')frameSelection();
  }

  function toggleVisibility(id) {
    const node = objects.get(id);
    if (!active || gesture || saving || !node || !visibilityState.update('toggle',[node])) return;
    visibilityChanged();
  }

  function hideSelection() {
    if (!active || gesture || saving || !selectedObjects.size) return false;
    visibilityState.update('hide',selectedObjects);
    visibilityChanged();
    return true;
  }

  function hideUnselected(){
    if(!active||mode!=='object'||gesture||saving||!selectedObjects.size)return false;
    const keep=new Set();
    for(const item of selectedObjects)for(let node=item;node;node=node.parent)keep.add(node);
    const others=[...objects.values()].filter(node=>!keep.has(node)&&isVisible(node)&&inLocalView(node));
    if(others.length){visibilityState.update('hide',others);visibilityChanged();}
    else updateSelection();
    return true;
  }

  function revealHidden(){
    if(!active||mode!=='object'||gesture||saving||pendingOperation||gizmo.dragging)return false;
    const hidden=[...objects.values()].filter(node=>visibilityState.status(node)==='hidden');
    if(!hidden.length)return true;
    visibilityState.update('reset');
    assignObjectSelection('assign',[...selectedObjects,...hidden]);
    error='';updateSelection();
    return true;
  }

  function showAll() {
    if (!active || gesture || saving) return false;
    leaveLocalView();
    visibilityState.update('reset');
    visibilityChanged();
    return true;
  }

  function setObjectVisibility(ids,visible){
    if(!active||gesture||saving||pendingOperation)return false;
    const nodes=ids.map(id=>objects.get(id)).filter(Boolean);
    if(visible)leaveLocalView();
    visibilityState.update(visible?'show':'hide',nodes);
    visibilityChanged();return true;
  }
  function frameObjects(ids){
    if(!active||gesture||saving||pendingOperation)return false;
    root.updateMatrixWorld(true);const bounds=new THREE.Box3();
    boundSelectedObjects(ids.map(id=>objects.get(id)).filter(Boolean),bounds);
    if(bounds.isEmpty())return false;if(bounds.getSize(point).lengthSq()<.0001)bounds.expandByScalar(.05);
    context.frameBounds(bounds);return true;
  }

  function boundSelectedObjects(nodes,bounds){
    const parts=visibilityState.hierarchyTargets(nodes,true).filter(part=>part.geometry);
    updateModelWorldBounds(parts,bounds);
  }

  function selectionBounds() {
    if (!active || gesture || saving || !object) return null;
    const bounds = new THREE.Box3();
    if (mode === 'edit' && selected.size) {
      // Bounds depend on mesh-local vertices, not repeated edge and face corners.
      for (const {mesh,indices} of selected.vertexRuns()) {
        extendModelVertexBounds(bounds,mesh.geometry.attributes.position,indices,mesh.matrixWorld);
      }
    } else {
      root.updateMatrixWorld(true);
      boundSelectedObjects(selectedObjects,bounds);
    }
    return bounds.isEmpty()?null:bounds;
  }

  function frameSelection(id,keepContext=false) {
    if (id !== undefined) return frameObjects([id]);
    const bounds=selectionBounds();
    if(!bounds)return false;
    if(keepContext&&object){
      const part=new THREE.Box3();
      root.updateMatrixWorld(true);
      boundSelectedObjects([object],part);
      // Tiny seams often sit inside an assembly. Keep enough of the parent
      // part in view to recognize the defect, without changing normal focus.
      const padding=part.getSize(point).length()*.36;
      if(bounds.getSize(point).length()<padding*2)bounds.expandByScalar(padding);
    }
    if (bounds.getSize(point).lengthSq()<.0001) bounds.expandByScalar(.05);
    context.frameBounds(bounds);
    return true;
  }

  function setMeshGeometry(mesh,geometry) {
    mesh.geometry=geometry;
    for(const group of [helper,marker])for(const overlay of group?.children??[]){
      if(overlay.userData.mesh!==mesh)continue;
      if(overlay.userData.indexedPosition)overlay.geometry.setAttribute('position',geometry.attributes.position);
      else overlay.geometry=geometry;
    }
  }

  function editMeshGeometry(mesh) {
    if(!privateMeshes.has(mesh)){
      const source=mesh.geometry;
      setMeshGeometry(mesh,source.clone());
      privateMeshes.set(mesh,source);
    }
    return mesh.geometry;
  }

  function releaseMeshGeometry(mesh) {
    if(!privateMeshes.delete(mesh))return;
    const edited=mesh.geometry;
    setMeshGeometry(mesh,mesh.userData.original.geometry);
    edited.dispose();
  }

  function itemLockKey(id){return context.modelSha256+':'+id;}
  function itemLocks(id){return project.read?.()?.paint.sceneCollections?.transformLocks?.[itemLockKey(id)]??0;}
  async function objectLayout(host,kind='arrange'){
    if(!active||mode!=='object'||!object||gesture||saving||pendingOperation)throw Error('请先选择物体');
    const view=context,doc=project.read(),target=object,original=undo;
    const valid=()=>active&&view===context&&object===target&&original===undo&&doc.revision===project.read()?.revision;
    async function commit(steps){
      if(!valid())throw Error('工程已更新，请重新选择物体');
      if(!steps.length)throw Error('无需移动，请检查物体位置和变换锁');
      if(undo.length+steps.length>2000)throw Error('变换记录过多，请分批操作或应用变换');
      const task=saveDraft([...undo,...steps],[],true);trackOperation(task);
      if(!await task)throw Error(error||'变换未保存');
    }
    root.updateMatrixWorld(true);
    if(kind==='arrange'||kind==='ground'){
      return arrangeObjects({host,nodes:visibilityState.hierarchyTargets(selectedObjects,false),
        active:object,locks:itemLocks,redraw:()=>{root.updateMatrixWorld(true);updateHelpers();context.request();},
        valid,commit,signal:project.signal,focus:()=>view.canvas.focus({preventScroll:true}),
        cursor:doc.paint.sceneCursor??[0,0,0],ground:kind==='ground'});
    }
    return commit(clearObjectTransforms(root,selectedObjects,kind,itemLocks,project.rotationOrder?.()||'XYZ'));
  }
  function capture(targets,live=false,protect=false,origins=null) {
    root.updateMatrixWorld(true);
    const entries=targets.map(target => {
      if (target.id !== undefined) {
        const node = objects.get(target.id);
        const mask=protect&&itemLocks(target.id);
        const constraint=mask?{mask,order:project.rotationOrder?.()||'XYZ',start:node.matrix.clone(),parent:node.parent.matrixWorld.clone(),inverseWorld:node.matrixWorld.clone().invert()}:null;
        return {node,world:node.matrixWorld,basis:node.parent?.matrixWorld,constraint};
      }
      const mesh = meshes[target.mesh], geometry = mesh.geometry, position = geometry.attributes.position;
      if (!geometry.boundingBox) rebuildModelGeometry(geometry,{sphere:false});
      const drag=live?openModelVertexDrag(position,target.vertices):null;
      return {mesh,geometry,bounds:geometry.boundingBox.clone(),world:mesh.matrixWorld,basis:mesh.matrixWorld,
        vertices:target.vertices,drag,start:drag?null:captureVertexPositions(position,target.vertices)};
    });
    const offsets=origins&&prepareOrigins(entries,origins,selectionCenter());
    const captured=captureModelFrames(entries);
    captured.offsets=offsets;
    captured.boundsRoots=captured.entries.map(({node,mesh})=>node??mesh);
    return captured;
  }

  function apply(captured, delta, finish = false, normals = true) {
    if(captured.proportional){captured.proportional.move(delta);return;}
    const matrices = applyModelFrameMatrices(captured,delta), local = new THREE.Matrix4();
    const seen=captured.offsets?new Set():null;
    for (const [i,entry] of captured.entries.entries()) {
      local.fromArray(matrices,i*16);
      if (entry.node) {
        if(entry.constraint){
          const {start,mask,order}=entry.constraint;
          if(delta.equals(identity))local.copy(start);else protectItemTransform(start,local,mask,order);
        }
        entry.node.matrix.copy(local);
        entry.node.matrixWorldNeedsUpdate = true;
      } else {
        const {mesh}=entry;
        if(finish&&!normals&&entry.geometry===mesh.userData.original.geometry){releaseMeshGeometry(mesh);continue;}
        if(!privateMeshes.has(mesh)&&delta.equals(identity))continue;
        const geometry=editMeshGeometry(mesh);
        // The original box covers untouched vertices; expand it only with the
        // moved vertices during a gesture. Reset from the captured box each
        // frame so reversing a gesture does not retain its previous extent.
        if (!finish&&(!captured.offsets||!seen.has(mesh)))geometry.boundingBox.copy(entry.bounds);
        seen?.add(mesh);
        const {position}=geometry.attributes,bounds=finish?null:geometry.boundingBox;
        if(entry.drag){
          entry.drag.apply(position.array,local,bounds);
          position.needsUpdate=true;
        }else transformVertexPositions(position,entry.vertices,entry.start,local,bounds);
        if (finish) rebuildModelGeometry(geometry,{normals:normals&&!mesh.userData.wire});
        else geometry.boundingBox.getBoundingSphere(geometry.boundingSphere ||= new THREE.Sphere());
      }
    }
    context.updateModelBounds(captured.boundsRoots);
  }

  function replay() {
    const {nodes,frames}=modelHistory,{objects:transforms,vertices}=modelHistory.plan(undo,true);
    for(let row=1;row<nodes.length;row++){
      const node=nodes[row];
      node.matrix.fromArray(frames[row][2]);
      node.matrixWorldNeedsUpdate = true;
    }
    for(const [row,matrix] of transforms)nodes[row].matrix.fromArray(matrix);
    // updateSelection rebuilds both overlays synchronously below. Detach
    // them once instead of rebinding every overlay on each geometry swap.
    clearHelpers();
    const unused=new Set(privateMeshes.keys());
    replayModelVertices(undo,vertices,index=>{
      const mesh=meshes[index];
      if(unused.delete(mesh)){
        // A mesh can have several steps. Restore its original positions
        // once, preserving the other attributes and the live GPU buffers.
        const source=privateMeshes.get(mesh);
        if(source===mesh.userData.original.geometry)
          mesh.geometry.attributes.position.array.set(source.attributes.position.array);
        else releaseMeshGeometry(mesh);
      }
      return editMeshGeometry(mesh).attributes.position;
    });
    for(const mesh of unused)releaseMeshGeometry(mesh);
    for(const mesh of privateMeshes.keys())rebuildModelGeometry(mesh.geometry,{normals:true});
    context.updateModelBounds();
    updateSelection();
  }

  function recoverDraft(raw) {
    return recoverModelStepsGeometry(raw,[...objects.keys()],
      Array.from(meshes,mesh=>mesh?.geometry.attributes.position.count??0));
  }

  function readDraft() {
    let raw;
    // A missing modeling field is authoritative too: undoing the first
    // transform restores the original model. Never resurrect its stale cache.
    try { raw = project.save ? JSON.stringify(project.read?.()?.modeling?.steps || []) : localStorage.getItem(storageKey); }
    catch { return false; }
    if (storageSnapshot === raw) return false;
    storageSnapshot = raw;
    undo = recoverDraft(raw);
    redo = [];
    return true;
  }

  async function saveDraft(nextUndo, nextRedo, needsReplay) {
    const expectedRevision=project.read?.()?.revision,expectedProject=currentProject;
    saving = true;
    if (gizmo) gizmo.enabled = false;
    notify();
    const write = async () => {
      if (readDraft()) {
        error = project.save?'工程建模已更新，请基于新版本重试':'另一个标签页已更新建模草稿，请基于新版本重试';
        return false;
      }
      try {
        const raw = JSON.stringify(nextUndo);
        if (project.save) {
          const version=nextUndo.some(step=>step.type==='vertexPositions')?2:1;
          await project.save({version,binding:context.binding,modelSha256:context.modelSha256,steps:nextUndo},expectedRevision,expectedProject);
          // Local cache is optional after the authoritative project commit.
          try{localStorage.setItem(storageKey,raw);}catch{}
        }else localStorage.setItem(storageKey,raw);
        storageSnapshot = raw;
        undo = nextUndo;
        redo = nextRedo;
        error = '';
      } catch (failure) {
        error = failure.message || '建模修改保存失败';
        readDraft();
        return false;
      }
      return true;
    };
    let saved = false;
    try {
      saved = navigator.locks ? await navigator.locks.request(storageKey,write) : await write();
    } catch {
      error = '无法保存建模修改，请重试';
    } finally {
      saving = false;
      if (gizmo) gizmo.enabled = showGizmo;
      const updated = active && saved && readDraft();
      if (updated) error = '已同步另一个标签页的建模草稿';
      if (active && (!saved || needsReplay || updated)) replay();
      else notify();
    }
    return saved;
  }

  function trackOperation(task){
    pendingOperation=task;
    const settle=(saved,failure)=>{
      if(pendingOperation!==task)return;
      pendingOperation=null;
      if(!active){queuedHistory=[];return;}
      if(!saved){
        if(queuedHistory.length)error=(error||failure?.message||'修改未保存')+'，已取消排队的撤销／重做';
        else if(failure)error=failure.message||'历史操作失败';
        queuedHistory=[];notify();return;
      }
      const next=queuedHistory.shift();
      if(next&&next.projectId===currentProject&&next.binding===storageKey)travel(next.direction);
      else{queuedHistory=[];notify();}
    };
    void task.then(saved=>settle(saved),failure=>settle(false,failure));
  }

  window.addEventListener('storage',event=>{
    if (project.save || !active || gesture || saving || event.storageArea!==localStorage ||
        (event.key!==storageKey && event.key!==null) || !readDraft()) return;
    error = '已同步另一个标签页的建模草稿';
    replay();
  },{signal:project.signal});

  function applyVertexPositions(targets) {
    for (const target of targets) {
      const geometry=editMeshGeometry(meshes[target.mesh]);
      writeVertexPositions(geometry.attributes.position,target);
      rebuildModelGeometry(geometry,{normals:true});
    }
  }

  function canSmooth() {
    return active&&mode==='edit'&&topologyState==='ready'&&selected.size>0&&
      (!wireObjects.size||!selected.runs().some(row=>row.mesh.userData.wire))&&
      project.read?.()?.source.format==='glb'&&!gesture&&!saving&&!pendingOperation;
  }

  async function smooth(options) {
    if (!canSmooth()) throw Error('请选择原生 GLB 工程中的网格元素');
    const {primitives,seeds}=deformationInput();
    const args={...options,axes:[options.axes[0],options.axes[2],options.axes[1]]};
    const step={type:'vertexPositions',targets:editIslands(primitives,seeds).flatMap(group=>
      smoothModelTopology(group.primitives,group.seeds,args).targets)};
    if (!step.targets.length) throw Error('选中的顶点没有可平滑的位置');
    if (JSON.stringify(step).length>2*1024*1024) throw Error('平滑选区过大，请分批修改');
    applyVertexPositions(step.targets);
    const task=saveDraft([...undo,step],[],false);
    trackOperation(task);
    context.updateModelBounds(step.targets.map(({mesh})=>meshes[mesh]));updateSelection();
    if (!await task) throw Error(error||'平滑修改未保存');
  }

  function snapper(){
    return gesture.snapper??=createGeometrySnap({
      context,meshes,objects,topology:meshTopology,decorations,
      targets:gesture.targets??selectionTargets(),duplicate:!!gesture.duplicate,
      available:m=>context.pickVisible(m,root)&&inLocalView(m)&&isSelectable(m)
    });
  }

  function trackGizmo(event){
    if(!gesture||gesture.keyboard||!gesture.snap)return;
    const {snap}=gesture;
    gesture.pointer=event;
    const enabled=snap.enabled!==!!(event.ctrlKey||event.metaKey);
    gizmo.setRotationSnap(enabled?THREE.MathUtils.degToRad(snap.rotate):null);
    gizmo.setScaleSnap(enabled?snap.scale:null);
  }

  function deformationInput(kind){
    root.updateMatrixWorld(true);
    const primitives=editMeshes().map(mesh=>({
      owner:ownerOf(mesh),mesh:mesh.userData.modelingMesh,object:mesh,geometry:mesh.geometry,
      topology:mesh.userData.wire?wireDeformation(mesh):meshTopology(mesh)
    }));
    if(!primitives.length||!selected.size)throw Error('请先选择可见网格元素');
    // Only edge slide consumes pairs. Other deformations and smoothing
    // use the set of selected vertices, including material seam aliases.
    const rows=kind==='edgeSlide'?selected.values():selected.vertexRuns();
    const seeds=Array.from(rows,({mesh,indices})=>({mesh:mesh.userData.modelingMesh,indices}));
    return {primitives,seeds};
  }
  function deformation(kind,origins,center){
    return createDeformation({context,...deformationInput(kind),mode:kind,origins,center,edit:editMeshGeometry,release:releaseMeshGeometry});
  }
  function commitDeformation(step){
    if(!step)return;
    if(hasWire(step.targets)){saveWire(step.targets);return;}
    const doc=project.read?.(),clip=doc?.paint.animation;
    const weld=project.autoWeld?.()&&!clip?.bones?.length&&!clip?.shapes?.length&&
      seamWeld(step,meshes,ownerOf(meshes[step.targets[0].mesh])?.userData.modelingId);
    const task=saveDraft([...undo,step],[],false);
    trackOperation(weld?task.then(async ok=>{
      if(!ok||!active||currentProject!==doc.id)return ok;
      const next=project.read();
      if(next.revision===doc.revision+1)await project.weld(weld,next.revision);
      return true;
    }):task);
  }
  function beginSlide(pointer){
    if(!canSmooth()||heterogeneous()||selectedObjects.size>1||element==='face')return false;
    try{
      const edge=element==='edge',deform=deformation(edge?'edgeSlide':'vertexSlide');
      const slide=slidePreview({context,deform,pointer,edge,notify,finish:finishSlide,consumeFollowup});
      error='';gesture={slide};context.canvas.focus({preventScroll:true});
      context.setNavigation(false);gizmo.detach();gizmo.enabled=false;slide.update();
      return true;
    }catch(e){
      if(gesture?.slide)finishSlide(false);
      error=e.message;notify();return false;
    }
  }
  function finishSlide(accept){
    if(!gesture?.slide)return;
    const {slide}=gesture;gesture=null;
    context.setNavigation(true);gizmo.enabled=showGizmo;
    try{commitDeformation(slide.finish(accept));}catch(e){error=e.message;}
    updateSelection();
  }
  function captureEdit(targets,live){
    const settings=mode==='edit'&&project.proportional?.();
    const mirror=mode==='edit'&&project.symmetry?.();
    const symmetric=soft=>symmetricEdit({parts:editMeshes(),ownerOf,targets,edit:editMeshGeometry,context,soft});
    if(pivotMode==='individual'&&tool!=='translate'){
      const parts=mode==='object'?targets.map(({id})=>({id,origin:objects.get(id).getWorldPosition(new THREE.Vector3())})):
        splitOrigins(targets,selected.values(),meshes,meshTopology,ownerOf,welded);
      if(settings?.enabled||mirror){
        const center=selectionCenter();
        const kind=!settings?.enabled?'individualSelected':settings.connected?'individualConnected':'individual';
        const plan=deformation(kind,parts,center);
        const soft=settings?.enabled?proportionalPreview(context,plan,settings,center,tool):{
          move:delta=>plan.soften(delta,center,tool==='rotate',0,0),
          finish:accept=>({step:plan.finish(accept)})
        };
        return {proportional:mirror?symmetric(soft):soft};
      }
      if(parts.length+undo.length>2000)throw Error('独立变换记录过多，请分批操作或应用变换');
      targets.length=0;
      for(const {origin,...target} of parts)targets.push(target);
      return capture(targets,live,true,parts.map(p=>p.origin));
    }
    if(!settings?.enabled&&!mirror)return capture(targets,live,true);
    const plan=settings?.enabled&&deformation(settings.connected?'connected':'proportional');
    const soft=plan&&proportionalPreview(context,plan,settings,selectionCenter(),tool);
    return {proportional:mirror?symmetric(soft):soft};
  }
  function commitProportional(captured,accept){
    try{
      const {radius,step}=captured.proportional.finish(accept);
      if(radius&&accept)project.rememberRadius?.(radius);
      commitDeformation(step);
    }catch(e){error=e.message;}
  }
  function startTransform() {
    error = '';
    const snap=project.snapping?.();
    gizmo.setRotationSnap(snap?.enabled?THREE.MathUtils.degToRad(snap.rotate):null);
    gizmo.setScaleSnap(snap?.enabled?snap.scale:null);
    // A repeated axis can switch spaces after the preview has started.
    // F9 and the gesture need the same pre-transform local orientation.
    gesture = {targets:selectionTargets(),inverse:pivot.matrixWorld.clone().invert(),delta:identity.clone(),
      start:pivot.position.clone(),localFrame:orientationFrame(orientation==='global'?'local':orientation),snap};
    try{gesture.captured=captureEdit(gesture.targets,true);}
    catch(e){gesture=null;error=e.message;notify();return false;}
    if(gesture.captured.proportional?.wheel){
      const wheel=gesture.wheel=new AbortController();
      window.addEventListener('wheel',event=>{
        event.preventDefault();event.stopImmediatePropagation();
        const soft=gesture.captured.proportional;soft.wheel(event);soft.move(gesture.delta);
        updateHelpers();notify();context.request();
      },{capture:true,passive:false,signal:wheel.signal});
    }
    context.setNavigation(false);
    notify();
    return true;
  }

  function previewTransform() {
    if (!gesture) return;
    // Round the displacement in the same frame as G, preserving any initial
    // offset from the global grid. Three's default rounds absolute positions.
    const {snap,pointer}=gesture;
    if(tool==='translate'&&snap&&snap.enabled!==!!(pointer?.ctrlKey||pointer?.metaKey)){
      const increment=!snap.target||snap.target==='increment';
      const point=increment?pivot.position:snapper().find(pointer,snap.target);
      if(!increment)gesture.snapper.show(point);
      if(point){
        const offset=point.clone().sub(gesture.start).applyQuaternion(pivot.quaternion.clone().invert());
        if(increment)offset.divideScalar(snap.translate).round().multiplyScalar(snap.translate);
        for(const axis of 'XYZ')if(!gizmo.axis?.includes(axis))offset[axis.toLowerCase()]=0;
        pivot.position.copy(offset.applyQuaternion(pivot.quaternion)).add(gesture.start);
      }
    }else{
      gesture.snapper?.show(null);
    }
    pivot.updateMatrixWorld(true);
    const delta = new THREE.Matrix4().multiplyMatrices(pivot.matrixWorld,gesture.inverse);
    if (!delta.elements.every(Number.isFinite) || Math.abs(delta.determinant()) < 1e-8) return;
    gesture.moved ||= delta.elements.some((n,i)=>Math.abs(n-identity.elements[i])>1e-7);
    if(recordedGesture&&mode==='object')traceTransform(gesture,identity.elements,delta.elements);
    gesture.delta = delta;
    apply(gesture.captured,delta);
    updateHelpers();
    context.request();
  }

  function finishTransform(cancel = false) {
    if (!gesture) return;
    if(gesture.knife){finishKnife();return;}
    if(gesture.slide){finishSlide(false);return;}
    if(gesture.keyboard&&!cancel)updateKeyboardTransform();
    const {targets,captured,delta,keyboard,events,guides=[],duplicate,recording} = gesture;
    const {orientation:space=orientation,angles}=keyboard?.describe()??{};
    // Direct sidebar edits set an absolute property. They share the undo
    // transaction but have no viewport pivot or repeatable G/R/S operation.
    const frame=gesture.start&&{kind:tool,center:gesture.center??gesture.start,space,angles,
      basis:space!=='global'?gesture.localFrame:worldAxes};
    if(gesture.frame!=null)cancelAnimationFrame(gesture.frame);
    gesture.snapper?.dispose();
    gesture.wheel?.abort();
    gesture = null;
    events?.abort();
    for(const guide of guides){guide.removeFromParent();guide.geometry.dispose();guide.material.dispose();}
    if(keyboard){keyboard.dispose();gizmo.enabled=showGizmo;}
    if(duplicate){
      duplicate.preview.dispose();context.setNavigation(true);
      updateSelection();
      if(!cancel){
        const [x,y,z]=new THREE.Vector3().setFromMatrixPosition(delta).toArray();
        duplicate.confirm([x,-z,y]);
      }
      return;
    }
    const changed = !cancel && delta.elements.some((n,i)=>Math.abs(n-identity.elements[i])>1e-7);
    if(captured.proportional){
      context.setNavigation(true);commitProportional(captured,changed);updateSelection();return;
    }
    try{apply(captured,changed?delta:identity,true,changed);}
    finally{
      for(const entry of captured.entries)entry.drag?.dispose();
      context.setNavigation(true);
    }
    if (changed){
      if(recording)recordedGesture?.({op:'drag',target:'viewport.transform',writes:1,value:{
        kind:'objects',ids:targets.map(t=>t.id),model:context.modelSha256,path:recording.path
      }});
      recordTransform(targets,delta,captured,frame);
    }
    else if (readDraft()) {
      error = '已同步另一个标签页的建模草稿';
      replay();
      return;
    }
    // When cancelling a preview of the original mesh, setMeshGeometry
    // has already rebound both overlays to the unchanged source attributes.
    const restoredGeometry=!changed&&mode==='edit'&&captured.entries.every(
      ({mesh,geometry})=>mesh&&geometry===mesh.userData.original.geometry);
    updateSelection({restoredGeometry});
  }

  function updateKeyboardTransform(){
    if(!gesture?.keyboard)return;
    if(gesture.frame!=null){cancelAnimationFrame(gesture.frame);gesture.frame=null;}
    const session=gesture.keyboard;
    gesture.motionGuide(gesture.pointer??gesture.initialPointer);
    if(gesture.pickingBase){
      gesture.candidate=snapper().find(gesture.basePointer,gesture.pickingBase,true);
      gesture.snapper.show(gesture.candidate,true);
      context.request();notify();return;
    }
    const target=session.target;
    if(target||gesture.snapper){
      const point=target&&gesture.pointer?snapper().find(gesture.pointer,target):null;
      gesture.snapper?.show(point);
      session.snap(point?.clone().sub(gesture.base??gesture.center));
    }
    const delta=session.result(),state=session.describe();
    const key=[state.orientation,state.axis,state.exclude].join(':');
    // The pointer guide lives in the DOM. A fixed numeric or snapped delta
    // can update its guide and HUD without uploading or drawing the mesh.
    if(delta&&mode==='edit'&&!gesture.duplicate&&!gesture.snapper&&!gesture.captured.proportional&&
      gesture.guideKey===key&&gesture.delta.equals(delta)){
      notify();return;
    }
    if(delta){
      if(recordedGesture&&mode==='object'&&!gesture.duplicate)traceTransform(gesture,identity.elements,delta.elements);
      gesture.delta=delta;
      if(gesture.duplicate)gesture.duplicate.preview.update(delta);
      else{apply(gesture.captured,delta);updateHelpers();}
    }
    if(gesture.guideKey!==key){
      for(const guide of gesture.guides){guide.removeFromParent();guide.geometry.dispose();guide.material.dispose();}
      gesture.guideKey=key;gesture.guides=[];
      for(const {axis,direction} of session.guide()){
        const segment=constraintSegment(context.getCamera(),gesture.center,direction);if(!segment)continue;
        const geometry=new THREE.BufferGeometry().setFromPoints(segment);
        const guide=new THREE.Line(geometry,new THREE.LineBasicMaterial({color:axisColors[axis],transparent:true,opacity:.5,depthTest:false,depthWrite:false,toneMapped:false}));
        guide.name='Transform Constraint '+axis;guide.frustumCulled=false;
        guide.renderOrder=999999;overlaysGroup.add(guide);gesture.guides.push(guide);
      }
    }
    context.request();notify();
  }

  function beginSnapBase(target){
    gesture.pickingBase=target;
    // Keep the original transform pointer until a base is actually chosen.
    gesture.basePointer=gesture.pointer??gesture.initialPointer;
    gesture.delta=identity.clone();
    if(gesture.duplicate)gesture.duplicate.preview.update(identity);
    else{apply(gesture.captured,identity);updateHelpers();}
    root.updateMatrixWorld(true);
    updateKeyboardTransform();
  }

  function chooseSnapBase(event){
    if(event)gesture.basePointer=event;
    updateKeyboardTransform();
    if(!gesture.candidate)return;
    gesture.initialPointer=gesture.basePointer;
    gesture.keyboard.move(gesture.basePointer);
    gesture.base=gesture.candidate;
    gesture.basePointer=null;
    gesture.pickingBase=null;
    gesture.pointer=null;
    gesture.keyboard.rebase();
    updateKeyboardTransform();
    gesture.snapper.show(gesture.base,true);context.request();
  }

  function consumeFollowup(type){
    const stop=event=>{event.preventDefault();event.stopImmediatePropagation();clearTimeout(timer);};
    const timer=setTimeout(()=>window.removeEventListener(type,stop,true),1500);
    window.addEventListener(type,stop,{capture:true,once:true});
  }

  function transformKey(event,pointer){
    const next={g:'translate',r:'rotate',s:'scale'}[event.key.toLowerCase()];
    if(!next||event.repeat||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey&&next==='rotate'||!active||gesture||saving||pendingOperation||!object||
      mode==='edit'&&(!selected.size||topologyState==='loading'))return false;
    return beginKeyboard(next,pointer);
  }
  function beginKnife(pointer,confirm){
    if(!canEditSelection()||topologyState!=='ready')return false;
    const canvas=context.canvas;
    error='';canvas.focus({preventScroll:true});
    const knife=createKnife({canvas,hitAt,topology:meshTopology,meshes,getCamera:context.getCamera,
      available:mesh=>ownerOf(mesh)===object&&context.pickVisible(mesh,root)&&inLocalView(mesh)&&isSelectable(mesh),
      pointer,notify,consumeFollowup,finish:finishKnife});
    gesture={knife,confirm};gizmo.detach();gizmo.enabled=false;context.setNavigation(false);
    context.request();notify();return true;
  }
  function finishKnife(part){
    if(!gesture?.knife)return;
    const {knife,confirm}=gesture;
    gesture=null;knife.dispose();gizmo.enabled=showGizmo;context.setNavigation(true);
    updateSelection();
    if(part)confirm(part);
  }
  function beginDuplicate(operation,pointer,confirm){
    if(!active||!object||gesture||saving||pendingOperation)return false;
    return beginKeyboard('translate',pointer,{operation,confirm});
  }
  function beginKeyboard(next,pointer,duplicate){
    const rect=context.canvas.getBoundingClientRect();if(rect.width<1||rect.height<1)return false;
    if(duplicate){
      error='';
      root.updateMatrixWorld(true);
      duplicate.preview=duplicatePreview(context,meshes,ownerOf,duplicate.operation,decorations);
      gesture={duplicate,delta:identity.clone()};
      context.setNavigation(false);
    }else{
      tool=next;gizmo.setMode(next);if(!startTransform())return false;
    }
    gesture.center=selectionCenter();gesture.guides=[];gesture.initialPointer=pointer;
    gesture.keyboard=createModelTransform({tool:next,pivot:gesture.center,snap:project.snapping?.(),orientation,localFrame:gesture.localFrame??orientationFrame(orientation==='global'?'local':orientation),camera:context.getCamera(),rect,pointer});
    const events=gesture.events=new AbortController(),signal=events.signal;
    const guide=createMotionGuide(context.canvas.parentElement,signal);
    gesture.motionGuide=point=>{
      const pivot=(gesture.base??gesture.center).clone().project(context.getCamera());
      guide(next,{cx:rect.left+(1+pivot.x)*rect.width/2,cy:rect.top+(1-pivot.y)*rect.height/2},point);
    };
    gizmo.detach();gizmo.enabled=false;context.canvas.focus({preventScroll:true});
    const stop=event=>{event.preventDefault();event.stopImmediatePropagation();};
    window.addEventListener('pointermove',event=>{stop(event);
      if(gesture.pickingBase)gesture.basePointer=event;
      else{gesture.pointer=event;gesture.keyboard.move(event);}
      project.trackPointer?.(event);
      if(gesture.frame==null)gesture.frame=requestAnimationFrame(()=>{if(gesture?.keyboard)updateKeyboardTransform();});
    },{capture:true,signal});
    window.addEventListener('pointerdown',event=>{
      if(![0,2].includes(event.button))return;stop(event);consumeFollowup('pointerup');
      if(event.button===2){consumeFollowup('contextmenu');cancelTransform();}
      else if(gesture.pickingBase)chooseSnapBase(event);
      else if(gesture.keyboard.result())finishTransform();else updateKeyboardTransform();
    },{capture:true,signal});
    window.addEventListener('keydown',event=>{
      const key=event.key.toLowerCase(),session=gesture.keyboard;
      if(key==='g'&&!gesture.pickingBase&&!event.repeat&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&
         mode==='edit'&&element!=='face'&&!gesture.duplicate&&session.tool==='translate'){
        stop(event);const pointer=gesture.pointer??gesture.initialPointer;
        finishTransform(true);beginSlide(pointer);return;
      }
      if(key==='escape'||(event.metaKey||event.ctrlKey)&&key==='z'){stop(event);cancelTransform();return;}
      const confirm=key==='enter'||key===' ';
      const pickBase=key==='b'&&!event.repeat&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&!event.shiftKey;
      if(gesture.pickingBase){
        stop(event);
        if(confirm&&!event.repeat)chooseSnapBase();
        else if(pickBase){
          gesture.pickingBase=null;gesture.basePointer=null;gesture.candidate=null;
          updateKeyboardTransform();
        }
        return;
      }
      // Shift+Tab steps back through typed components. With no numeric
      // entry, Blender uses it to toggle snapping for the ongoing transform.
      if(key==='tab'&&event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&
         event.target===context.canvas&&!session.enteringNumber&&project.toggleTransformSnap){
        stop(event);
        if(!event.repeat){session.setSnapping(project.toggleTransformSnap(),event);updateKeyboardTransform();}
        return;
      }
      if(pickBase&&session.target){stop(event);beginSnapBase(session.target);return;}
      if(confirm){stop(event);if(session.result())finishTransform();else updateKeyboardTransform();return;}
      if(!event.metaKey&&(!event.ctrlKey||['control','shift'].includes(key))&&session.key(event)){
        stop(event);session.modifiers(event);updateKeyboardTransform();return;
      }
      if(['shift','control','meta'].includes(key)){stop(event);session.modifiers(event);updateKeyboardTransform();}
      else if(!event.metaKey&&!event.ctrlKey)stop(event);
    },{capture:true,signal});
    window.addEventListener('keyup',event=>{if(['Shift','Control','Meta'].includes(event.key)){stop(event);gesture.keyboard.modifiers(event);updateKeyboardTransform();}},{capture:true,signal});
    window.addEventListener('blur',cancelTransform,{signal});
    window.addEventListener('resize',cancelTransform,{signal});
    document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelTransform();},{signal});
    window.addEventListener('wheel',stop,{capture:true,passive:false,signal});
    updateKeyboardTransform();return true;
  }

  function rememberTransform(frame,step){
    if(!project.signal?.aborted)project.showTransform?.(frame.kind);
    lastTransform={...frame,step,selectionVersion,mode,key:storageKey,revision:project.read?.()?.revision};
  }
  function editableTransform(){
    const previous=lastTransform,doc=project.read?.();
    if(!previous||!active||saving||pendingOperation||gesture||mode!==previous.mode||
      previous.key!==storageKey||previous.step!==undo.at(-1)||previous.revision!==doc?.revision||
      previous.selectionVersion!==selectionVersion)return null;
    const {kind,space,center,basis,step}=previous;
    const values=transformValues(new THREE.Matrix4().fromArray(step.matrix),previous);
    if(!values)return null;
    return {kind,space,values,unit:['glb','gltf'].includes(doc?.source?.format)?' m':'',
      async replace(next){
        if(lastTransform!==previous||!editableTransform())throw Error('选择或工程已变化，请重新操作');
        if(next.every((v,i)=>Math.abs(v-values[i])<1e-8))return;
        const matrix=numericModelDelta(kind,next,center,basis).toArray();
        const replacement={...step,matrix};
        const task=saveDraft([...undo.slice(0,-1),replacement],[],true);
        trackOperation(task);
        if(!await task)throw Error(error||'变换未保存');
        rememberTransform(kind==='rotate'?{...previous,angles:next.slice()}:previous,replacement);
      }};
  }
  function hasWire(targets){
    return wireObjects.size&&targets.some(t=>meshes[t.mesh]?.userData.wire);
  }
  function saveWire(targets){
    const source=context;
    const persist=async()=>project.refine(wireTransform(targets,meshes,ownerOf,object));
    const task=persist().catch(e=>{
      // Rebuild from pre-gesture history, including unsquashed surface edits.
      if(active&&context===source){replay();context.request();}
      throw e;
    });
    trackOperation(task);
    return task;
  }

  function recordTransform(targets, delta,captured,frame) {
    if(hasWire(targets))return saveWire(targets);
    const shared=[],steps=[];
    const separate=captured?.offsets&&originSteps(targets,delta,captured.offsets);
    for(const [i,target] of targets.entries()){
      const entry=captured?.entries[i];
      if(!entry?.constraint){
        if(separate)steps.push(separate[i]);else shared.push(target);
        continue;
      }
      const {parent,inverseWorld,start}=entry.constraint;
      if(entry.node.matrix.elements.every((v,j)=>Math.abs(v-start.elements[j])<1e-7))continue;
      const actual=parent.clone().multiply(entry.node.matrix).multiply(inverseWorld);
      steps.push({targets:[target],matrix:actual.toArray()});
    }
    if(shared.length)steps.push({targets:shared,matrix:delta.toArray()});
    if(!steps.length)return Promise.resolve(true);
    const task=saveDraft([...undo,...steps],[],false);
    trackOperation(task);
    if(frame&&steps.length===1&&shared.length)void task.then(ok=>{
      if(ok&&undo.at(-1)===steps[0])rememberTransform(frame,steps[0]);
    });
    return task;
  }

  function inspectItem(id,order){
    const node=active&&objects.get(id);
    return node?{...itemTransform(node,order),id,lockKey:itemLockKey(id),locks:itemLocks(id),binding:context.binding,label:node.userData.original.userData.modelingLabel||node.name}:null;
  }
  function beginItemField(id,kind,index,order){
    if(!active||mode!=='object'||gesture||saving||pendingOperation||objects.get(id)!==object||!object)return null;
    const targets=[{id}],start=itemTransform(object,order),parent=object.parent.matrixWorld.clone();
    const transaction={targets,captured:capture(targets),delta:identity.clone()};
    gesture=transaction;
    context.setNavigation(false);
    return {
      preview(value){
        if(gesture!==transaction)return;
        transaction.delta=itemTransformDelta(start,parent,kind,index,value);
        apply(transaction.captured,transaction.delta);updateHelpers();context.request();
      },
      finish(cancel){if(gesture===transaction)finishTransform(cancel);}
    };
  }

  function inspectObject(id,{includeMaterials=true,rotationOrder='XYZ'}={}){
    if(!active)return null;const node=objects.get(id);if(!node)return null;
    node.updateWorldMatrix(true,true);
    const invAxes=worldAxes.clone().invert();
    const pos3=new THREE.Vector3(),quat3=new THREE.Quaternion(),scale3=new THREE.Vector3();
    node.matrixWorld.decompose(pos3,quat3,scale3);
    const position=pos3.applyQuaternion(invAxes).toArray();
    const blenderQuat=invAxes.clone().multiply(quat3.normalize()).multiply(worldAxes);
    const order=['XYZ','XZY','YXZ','YZX','ZXY','ZYX'].includes(rotationOrder)?rotationOrder:'XYZ';
    const euler=new THREE.Euler().setFromQuaternion(blenderQuat,order);
    const rotation=[THREE.MathUtils.radToDeg(euler.x),THREE.MathUtils.radToDeg(euler.y),THREE.MathUtils.radToDeg(euler.z)];
    const scale=[scale3.x,scale3.z,scale3.y];
    const box=new THREE.Box3().setFromObject(node);
    const size3=box.isEmpty()?new THREE.Vector3():box.getSize(new THREE.Vector3());
    const dimensions=[size3.x,size3.z,size3.y];
    const materials=new Map();
    let triangleCount=0;
    function collect(part){
      if(part.isMesh)triangleCount+=(part.geometry.index?.count??part.geometry.attributes.position.count)/3;
      for(const material of part.userData.original?.userData.viewportOriginalMaterials||[]){
        const slot=context.inspectMaterial(material);
        if(slot)materials.set(slot.name,slot);
      }
      for(const child of part.children)if(child.userData.modelingId===undefined)collect(child);
    }
    if(includeMaterials)collect(node);
    const chosen=materialSlots.get(node);
    return {id,triangleCount,materials:[...materials.values()],materialSlot:materials.has(chosen)?chosen:null,label:node.userData.original.userData.modelingLabel||node.name||'未命名物体',position,rotation,scale,dimensions,visible:isVisible(node),binding:context.binding};
  }

  async function replayTransform({model,ids,path},play,signal,issue){
    if(!active||mode!=='object'||saving||gesture||pendingOperation||model!==context.modelSha256||
       ids.some(id=>!objects.has(id)||!isVisible(objects.get(id))||itemLocks(id)))
      throw Error('模型、可见性或锁定状态不允许该物体变换');
    const targets=selectionTargets();
    if(targets.length!==ids.length||targets.some(t=>!ids.includes(t.id)))throw Error('物体选择与录制不符');
    const captured=captureEdit(targets,false),anchor=selectionCenter(),rev=project.read().revision;
    const matrix=i=>new THREE.Matrix4().fromArray(path[i],1);
    let issued=false;
    try{
      await play(i=>{
        const delta=matrix(i);
        apply(captured,delta);updateHelpers();context.request();
        const p=anchor.clone().applyMatrix4(delta).project(context.getCamera());
        const b=context.canvas.getBoundingClientRect();
        return [b.left+b.width*(1+p.x)/2,b.top+b.height*(1-p.y)/2];
      });
      signal.throwIfAborted();
      if(!active||project.read().revision!==rev||model!==context.modelSha256)throw Error('模型已变化');
      const delta=matrix(path.length-1);
      apply(captured,delta,true);
      issue();issued=true;
      if(!await recordTransform(targets,delta,captured))throw Error(error||'物体变换未保存');
    }finally{
      if(active&&!issued)apply(captured,identity,true,false);
      if(active)updateSelection();
    }
  }

  async function transformObject(id,kind,values,space='global'){
    if(!active||gesture||saving||pendingOperation)throw Error('请先完成当前建模操作');
    if(mode!=='object')throw Error('请先切换到物体模式');
    const node=objects.get(id);if(!node)throw Error('固定物体已不可用');
    if(!['global','local'].includes(space))throw Error('变换坐标系无效');
    root.updateMatrixWorld(true);
    const delta=numericModelDelta(kind,values,objectOriginCenter([node]),modelOrientation(node,space));
    if(!delta.elements.some((value,i)=>Math.abs(value-identity.elements[i])>1e-7))return true;
    const targets=[{id}];apply(capture(targets),delta,true);
    const task=recordTransform(targets,delta);updateSelection();
    if(!await task)throw Error(error||'建模修改未保存');return true;
  }

  function applyNumeric(values) {
    if (!active || gesture || saving || !object || (mode==='edit'&&!selected.size)) return false;
    const frame={kind:tool,center:selectionCenter(),space:orientation,basis:orientationFrame()};
    if(tool==='rotate')frame.angles=values.slice();
    const delta = numericModelDelta(tool,values,frame.center,frame.basis);
    if (!delta.elements.some((value,i)=>Math.abs(value-identity.elements[i])>1e-7)) return false;
    const targets = selectionTargets();
    const captured=captureEdit(targets,false);
    apply(captured,delta,true);
    if(captured.proportional)commitProportional(captured,true);
    else recordTransform(targets,delta,captured,frame);
    updateSelection();
    return true;
  }

  function cancelTransform() {
    if (!gesture) return false;
    finishTransform(true);
    gizmo.pointerUp(null);
    return true;
  }

  let displayVersion=0,clearDisplay,clearCage;
  function refreshDisplay(){
    root.userData.navigateSurface=mode==='object';
    const version=++displayVersion;
    clearCage?.();clearCage=null;
    clearDisplay?.();clearDisplay=null;
    const steps=context.model?.userData?.modifierDisplay;
    const channel=mode==='object'?'viewport':mode==='edit'?'edit':null;
    const node=context.model?.userData?.subdivisionCage;
    if(channel==='edit'&&node!=null&&object?.userData.modelingId===node){
      const target=meshes.filter(m=>!m.userData.wire&&ownerOf(m)===object);
      if(target.length)project.display('cage').then(({parts})=>{
        if(!active||version!==displayVersion||parts[0]?.node!==node)return;
        clearCage=bindCage(context,overlaysGroup,target[0],parts[0],
          ()=>!gesture&&!saving&&!pendingOperation&&object?.userData.modelingId===node&&isSelectable(object),
          (op,restore)=>trackOperation(project.refine(op).catch(e=>{if(active&&version===displayVersion)restore();throw e;})));
        context.request();
      }).catch(e=>{if(active&&version===displayVersion){error=e.message;notify();}});
    }
    if(!steps?.length||!channel||!displayNodes(steps,channel).size)return;
    project.display(channel).then(({parts})=>{
      if(!active||version!==displayVersion)return;
      clearDisplay=bindDisplay(root,meshes,ownerOf,parts,channel);
      context.request();
    }).catch(e=>{if(active&&version===displayVersion){error=e.message;notify();}});
  }

  function open(view, projectId, isolation, restoreEdit=false) {
    if (!view || active) return;
    context = view;
    currentProject = projectId;cachedTarget=undefined;
    const key = 'arachne-model-draft-v1:'+projectId+':'+view.binding;
    if (key !== storageKey) {
      storageKey = key;lastTransform=null;
      storageSnapshot = undefined;
      undo = [];
      redo = [];
      mode = 'object';
      mixed=null;element = 'vertex';
      tool = 'translate';
    }
    let index = 0;
    function cloneNode(original, hasOwner = false) {
      index++;
      const node = original.isMesh
        ? new THREE.Mesh(original.geometry,original.material) : new THREE.Group();
      node.userData = {original,originalLayers:original.layers.mask};
      node.layers.mask = original.layers.mask;
      node.name = original.name;
      node.visible = original.visible;
      node.matrix.copy(original.matrix);
      node.matrixAutoUpdate = false;
      if (original.userData.modelingObject !== undefined || (node.isMesh && !hasOwner)) {
        const id = original.userData.modelingObject ?? -index;
        node.userData.modelingId = id;
        objects.set(id,node);
        if(Array.isArray(original.userData.arachneLooseEdges))wireObjects.add(node);
        hasOwner = true;
      }
      if (node.isMesh) {
        triangleCount += Math.floor((node.geometry.index?.count ?? node.geometry.attributes.position?.count ?? 0) / 3);
        node.castShadow = original.castShadow;
        node.receiveShadow = original.receiveShadow;
        node.userData.modelingMesh = meshes.push(node)-1;
        node.raycast=modelRaycast;
      }
      for (const child of original.children) node.add(cloneNode(child,hasOwner));
      return node;
    }
    triangleCount = 0;
    root = cloneNode(view.model);
    // Append after all paintable meshes so replay never renumbers a GLB primitive.
    const owners=[...wireObjects];wireObjects.clear();
    for(const member of owners){
      const graph=attachLooseEdges(member,meshes);
      if(graph)wireObjects.add(graph);
    }
    modelHistory=captureModelHistory(root,node=>node.userData.modelingId);
    visibilityState = openModelVisibility(root);
    registeredMeshes=!wireObjects.size&&meshes.every(mesh=>
      ownerOf(mesh)?.userData.modelingId>=0&&/^\d+:\d+$/.test(mesh.userData.original.userData.modelingPrimitive));
    sceneItems = [...objects].map(([id,node])=>{
      const depth=visibilityState.modeledDepth(node),parentId=visibilityState.owner(node.parent)?.userData.modelingId??null;
      return {id,label:node.userData.original.userData.modelingLabel||node.name||'未命名物体',depth,parentId};
    });
    decorations = new THREE.Group();
    pivot = new THREE.Object3D();
    decorations.userData.modelingDecorations=true;
    decorations.add(pivot);
    gizmo = new TransformControls(view.getCamera(),view.canvas);
    gizmo.setColors(axisColors.X,axisColors.Y,axisColors.Z,'#ffffff');
    gizmo.setSize(.75);
    // The pivot supplies the chosen Blender frame, including Z-up mapping.
    // Three's native 'world' frame would swap Blender's Y/Z directions.
    gizmo.setSpace('local');
    gizmo.setMode(tool);
    gizmo.enabled=showGizmo;
    gizmoGroup = new THREE.Group();
    gizmoGroup.visible=showGizmo;
    gizmoGroup.add(gizmo.getHelper());
    overlaysGroup = new THREE.Group();
    overlaysGroup.visible=showOverlays;
    origins = createObjectOrigins();
    overlaysGroup.add(origins.group);
    decorations.add(gizmoGroup,overlaysGroup);
    view.scene.add(decorations);
    view.showModelingPreview(root,meshTopology);
    gizmo.addEventListener('change',view.request);
    gizmo.addEventListener('mouseDown',startTransform);
    gizmo.addEventListener('objectChange',previewTransform);
    gizmo.addEventListener('mouseUp',()=>finishTransform());
    view.canvas.addEventListener('pointercancel',cancelTransform);
    view.canvas.addEventListener('pointermove',trackGizmo,true);
    active = true;
    if(isolation?.projectId===projectId&&sameEditOwners(isolation.items,sceneItems)){
      localCamera=isolation.camera;
      visibilityState.update('isolate',isolation.ids.map(id=>objects.get(id)));
    }
    if (excludedNames.size||visibilityState.local) applyLocalView();
    const remembered=selections.get(projectId+':'+view.modelSha256);
    const prior=restoreSelection?.editOwners;
    // In-place edits can rebuild primitives but must preserve the object
    // list. Never carry sibling IDs across a replacement or hierarchy change.
    if(prior&&(restoreSelection.projectId!==projectId||restoreSelection.revision!==project.read?.()?.revision||
      !sameEditOwners(prior.items,sceneItems)))restoreSelection.editOwners=null;
    if(restoreSelection?.editOwners){
      if(prior.hidden.length)visibilityState.update('hide',prior.hidden.map(id=>objects.get(id)).filter(Boolean));
    }else if(remembered&&(!remembered.layout||remembered.layout===selectionLayout())){
      if(remembered.hidden.length)visibilityState.update('hide',remembered.hidden.map(id=>objects.get(id)).filter(Boolean));
      if(!restoreSelection){
        assignObjectSelection('assign',remembered.ids.map(id=>objects.get(id)).filter(Boolean),objects.get(remembered.id));
        const state=uvSnapshot(remembered,false);
        pendingElements={...state,rows:unpackSelection(state.rows)};
      }
    }
    if(restoreEdit&&!remembered&&!restoreSelection&&project.areaId&&view.modelSha256){
      let target;
      try{target=JSON.parse(sessionStorage.getItem(targetKey()));}catch{}
      if(target?.model===view.modelSha256&&Array.isArray(target.ids)&&target.ids.includes(target.id)&&objects.has(target.id))
        assignObjectSelection('assign',target.ids.map(id=>objects.get(id)).filter(Boolean),objects.get(target.id));
    }
    if(restoreSelection?.material&&restoreSelection.projectId===projectId&&
        restoreSelection.revision===project.read?.()?.revision&&objects.has(restoreSelection.node))
      materialSlots.set(objects.get(restoreSelection.node),restoreSelection.material);
    if(restoreSelection?.object||restoreSelection?.added==='object'){
      if(restoreSelection.projectId===projectId&&restoreSelection.revision===project.read?.()?.revision){
        const added=objects.get(restoreSelection.node);
        if(added)assignObjectSelection('assign',restoreSelection.nodes?.map(id=>objects.get(id)).filter(Boolean)??[added],added);
      }
      restoreSelection=null;
    }
    if (!readDraft()) undo = recoverDraft(JSON.stringify(undo));
    if (undo.length) replay();
    else updateSelection();
    refreshDisplay();
    if (mode==='edit'||showWire||['vertex','edge','midpoint'].includes(project.snapping?.()?.target)) void prepareTopology(projectId);
    // A mesh edit can only restore its elements once the new topology is ready.
    return {pendingEdit:!!restoreSelection&&restoreSelection.projectId===projectId&&
      restoreSelection.revision===project.read?.()?.revision&&objects.has(restoreSelection.node)};
  }

  let sculpt;
  function close() {
    if (!active) return;
    sculpt?.dispose();sculpt=null;
    cancelTransform();
    rememberSelection();
    hiddenEditOwners.clear();pendingElements=null;
    // Isolation belongs to this live viewport, not a mesh history entry.
    // A reload can carry it through, but redo must never re-enter after /.
    const isolation=visibilityState.local?{
      projectId:currentProject,items:sceneItems,camera:localCamera,
      ids:sceneItems.filter(it=>visibilityState.inLocal(objects.get(it.id))).map(it=>it.id)
    }:null;
    leaveLocalView();
    displayVersion++;clearCage?.();clearCage=null;clearDisplay?.();clearDisplay=null;
    active = false;
    topologyRequest?.abort();
    topologyRequest = null;
    topologyReady = null;
    topologyState = 'idle';
    topologyMeta = null;
    clearLinkedSelection();
    primitiveCache = new WeakMap();
    clearAliases();
    clearHelpers();
    for(const material of Object.values(helperMaterials))material.dispose();
    helperMaterials={};
    for(const {material} of selectionStyles.values())material.dispose();
    selectionStyles.clear();
    context.setObjectOutline?.([]);
    gizmo.dispose();
    origins.dispose();
    context.canvas.removeEventListener('pointercancel',cancelTransform);
    context.canvas.removeEventListener('pointermove',trackGizmo,true);
    decorations.removeFromParent();
    context.showModelingPreview(null);
    for (const mesh of privateMeshes.keys()) releaseMeshGeometry(mesh);
    modelHistory=null;
    meshes.length = 0;
    for(const graph of wireObjects)graph.geometry.dispose();
    objects.clear();wireObjects.clear();
    visibilityState = null;
    sceneItems = [];
    triangleCount = 0;
    object = null;
    selected.dispose();
    selectedObjects.clear();
    error = '';
    queuedHistory=[];pendingOperation=null;
    root = context = decorations = gizmo = pivot = origins = null;
    notify();
    return isolation;
  }

  function travel(direction) {
    if (!active || gesture || !['undo','redo'].includes(direction)) return;
    if(saving||pendingOperation){queuedHistory.push({direction,projectId:currentProject,binding:storageKey});notify();return;}
    if(project.travel){
      const source=context;
      saving=true;gizmo.enabled=false;notify();
      trackOperation((async()=>{
        let saved=false;
        try{await project.travel(direction);error='';saved=true;}
        catch(failure){error=failure.message;}
        finally{
          saving=false;
          if(active&&source===context){gizmo.enabled=showGizmo;readDraft();replay();}
        }
        return saved;
      })());
      return;
    }
    if (direction === 'undo' && undo.length) trackOperation(saveDraft(undo.slice(0,-1),[...redo,undo.at(-1)],true));
    if (direction === 'redo' && redo.length) trackOperation(saveDraft([...undo,redo.at(-1)],redo.slice(0,-1),true));
  }

  return {
    // Called only after a successful UV coordinate write and before model
    // reload. A seam split can change index ranges, so check the layout too.
    retainUVSelection(origin,doc){
      const before=project.read?.(),source=doc.source;
      if(!active||origin.id!==currentProject||doc.id!==currentProject||before?.id!==currentProject||
        before.revision!==origin.revision||doc.revision!==origin.revision+1||
        context.modelSha256!==before.source.files?.[before.source.reviewSource])return;
      const model=source?.files?.[source.reviewSource];
      if(model)rememberSelection(model,selectionLayout());
    },
    reselectMesh(doc){
      let result=doc.meshSelection;
      if(result?.remap&&mode==='edit'){
        result={...result,parts:restoreMixedParts(selected.values(),ownerOf,meshTopology,result.remap)};
      }else if(result?.primitive===-1&&result.vertices&&mode==='edit'){
        const entries=Array.from(selected.values());
        result={...result,vertices:entries.filter(e=>e.indices.length===1).flatMap(e=>e.indices),
          edges:entries.filter(e=>e.indices.length===2).flatMap(e=>e.indices)};
      }
      const editOwners=active&&mode==='edit'&&!result?.object&&result?.added!=='object'
        ?{items:sceneItems,ids:selectedObjectIds(),hidden:hiddenObjectIds(),peers:hiddenPeers(true)}:null;
      restoreSelection={...result,editOwners,editMode:result?.wireOnly?{element:'edge',enabled:['edge']}:editModeSnapshot(),isolatedUV:doc.isolatedUV,
        temporaryUV:doc.temporaryUV,projectId:doc.id,revision:doc.revision};
    },
    editableTransform,beginDuplicate,beginKnife,beginSlide,
    objectLayout,
    hideUnselected,
    activeFaceMaterial(){
      if(mode==='edit'&&element==='face'&&topologyState==='ready')return boundMaterial(selected.last()?.mesh);
    },
    readComponents(){
      if(mode!=='edit'||topologyState!=='ready')return null;
      return {node:object?.userData.modelingId,mode:element,material:boundMaterial(selected.last()?.mesh),parts:selected.size?componentParts(true):[]};
    },
    selectComponents({node,mode:next,parts}){
      if(!active||mode!=='edit'||gesture||saving||pendingOperation||gizmo.dragging||topologyState!=='ready')return false;
      if(!['vertex','edge','face'].includes(next))return false;
      const owner=objects.get(node),batch=[];
      if(parts.length&&(!owner||!isSelectable(owner)||!isVisible(owner)||!inLocalView(owner)))return false;
      for(const {node:partNode=node,primitive,selected:rows} of parts){
        const partOwner=objects.get(partNode);
        if(!partOwner||!isSelectable(partOwner))return false;
        if(partOwner!==owner&&(!selectedObjects.has(owner)||!selectedObjects.has(partOwner)))return false;
        const mesh=meshes.find(m=>ownerOf(m)===partOwner&&Number(m.userData.original.userData.modelingPrimitive?.split(':')[1])===primitive);
        if(!mesh||!isVisible(mesh)||!inLocalView(mesh))return false;
        const count=mesh.geometry.attributes.position.count;
        const limit=next==='face'?(mesh.geometry.index?.count??count)/3:count;
        if(rows.some(i=>!Number.isSafeInteger(i)||i<0||i>=limit)||next==='edge'&&rows.length%2)return false;
        const topology=meshTopology(mesh),sources=topology?.vertices;
        const weld=next!=='face'&&(!sources||sources.some(id=>id<0))?welded(mesh):null;
        batch.push({mesh,rows,topology,weld,partOwner});
      }
      if(parts.length&&owner!==object){
        if(selectedObjects.has(owner))object=owner;
        else assignObjectSelection('assign',[owner],owner);
      }
      if(parts.length&&object!==owner)return false;
      mixed=null;selected.clear();element=next;
      for(const {mesh,rows,topology,weld,partOwner} of batch)
        selected.addRows(mesh.userData.modelingMesh,partOwner.id,element,rows,topology,weld);
      error='';selectionVersion++;updateSelection();return true;
    },
    deletion(ids,kind){
      if(!active||gesture||saving||pendingOperation)return null;
      if(ids||mode==='object'){
        const nodes=ids??[...selectedObjects].map(item=>item.userData.modelingId);
        if(!nodes.length||nodes.some(id=>id<0||!objects.has(id)||!isSelectable(objects.get(id))))return null;
        return {type:'deleteObjects',nodes:[...nodes]};
      }
      if(!canEditSelection()||!selected.size||topologyState!=='ready')return null;
      if(wireObjects.size&&selected.runs().some(entry=>entry.mesh.userData.wire)){
        const entries=Array.from(selected.values()),mesh=entries[0].mesh;
        if(entries.some(entry=>entry.mesh!==mesh))throw Error('请分别选择松散边和表面网格');
        const mode=kind??element,ids=wireSelection(entries,mode);
        return ids.length?{type:'editLooseEdges',mode,node:ownerOf(mesh).userData.modelingId,selected:ids}:null;
      }
      const parts=componentParts(false,kind??element,!!kind);
      return parts?.length?{type:'deleteElements',node:object.userData.modelingId,mode:kind??element,parts}:null;
    },
    gestureFrame(op){
      const mesh=meshes.find(m=>ownerOf(m)?.userData.modelingId===op.node&&
        Number(m.userData.original.userData.modelingPrimitive?.split(':')[1])===op.primitive);
      if(!mesh)return null;
      const frame=gestureFrame(mesh,op,op.type==='loop'?null:selectionCenter('median'));
      return ()=>frame(context.getCamera(),context.canvas.getBoundingClientRect());
    },
    meshToolAvailable(type){
      // A registered triangle mesh has a primitive for every selected row.
      // Defer expanding UV aliases and polygon triangles until the tool runs.
      if(!canEditSelection()||!selected.size||topologyState!=='ready'||object.userData.modelingId<0)return false;
      if(!registeredMeshes||!['extrude','inset','bevel','weld'].includes(type))return !!this.meshOperation(type);
      if(type==='weld')return true;
      if(element!==(type==='bevel'?'edge':'face'))return false;
      if(!mixed)return true;
      return selected.runs().some(run=>run.kind===element);
    },
    meshOperation(type,implicit=false){
      if(!active||!object||gesture||saving||pendingOperation)return null;
      const node=object.userData.modelingId;
      if(node<0)return null;
      if(type==='voxel'&&mode==='sculpt')return {type,node,primitive:0};
      if(type==='subdivide'&&mode==='edit'&&element==='edge'){
        const op=this.meshOperation('bevel');
        return op&&(op.targets?.length??1)===1?{type,node:op.node,primitive:op.primitive,edge:op.edge}:null;
      }
      if(['bisect','knifeProject','autoBevel','decimate','curveDeform','geometryNodes','shrinkwrap','solidify','mirror','array','difference','union','intersection','subdivide','weightedNormals','voxel','autoQuad'].includes(type)){
        const parts=meshes.filter(m=>ownerOf(m)===object);
        const cutters=['difference','union','intersection'].includes(type)?
          [...selectedObjects].filter(m=>m!==object).map(m=>m.userData.modelingId):[];
        return mode==='object'&&parts.length>0?{type,node,primitive:0,...cutters.length&&{cutter:cutters[0],cutters}}:null;
      }
      if(!canEditSelection()||!selected.size||topologyState!=='ready')return null;
      if(type==='weld'){
        // Include every accessor row represented by the selection, including UV splits.
        const targets=[];
        for(const {mesh:index,vertices} of selectionTargets()){
          const mesh=meshes[index],node=ownerOf(mesh).userData.modelingId;
          const primitive=Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]);
          if(!Number.isInteger(primitive)||node<0)return null;
          if(vertices.length)targets.push({node,primitive,vertices});
        }
        return targets.length?{type,...targets[0],...targets.length>1&&{targets}}:null;
      }
      const edge=type==='bevel'||type==='loop'||type==='gridFill',vertex=type==='vertexBevel';
      let entries=Array.from(selected.values());
      if(implicit&&type==='bevel'&&(element!=='edge'||heterogeneous())){
        const rows=convertedSelection('edge');
        entries=[];
        for(let j=0;j<(rows?.length??0);j+=4)entries.push(resolveSelection(...rows.subarray(j,j+4)));
      }else if(element!==(vertex?'vertex':edge?'edge':'face'))return null;
      else if(mixed)entries=entries.filter(item=>entryKind(item.indices)===element);
      if(!entries.length||type==='loop'&&entries.length!==1)return null;
      const targets=[];
      for(const [mesh,items] of Map.groupBy(entries,item=>item.mesh)){
        const primitive=Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]);
        const node=ownerOf(mesh).userData.modelingId;
        if(!Number.isInteger(primitive)||node<0)return null;
        if(vertex)return items.length===entries.length?{type,node,primitive,vertices:items.map(e=>e.indices[0])}:null;
        if(edge)targets.push({node,primitive,edge:items.flatMap(e=>Array.from(e.indices))});
        else{
          const polygons=new Set(items.map(e=>e.polygon)),triangles=items.flatMap(e=>e.triangle==null?[]:[e.triangle]);
          meshTopology(mesh)?.polygonIds?.forEach((id,i)=>{if(polygons.has(id))triangles.push(i);});
          if(!triangles.length)return null;
          targets.push({node,primitive,triangles});
        }
      }
      const multi=targets.length>1||meshes.some(m=>ownerOf(m)===ownerOf(entries[0].mesh)&&m!==entries[0].mesh);
      if(type==='gridFill'&&targets.some(t=>t.node!==targets[0].node))return null;
      if(type==='setNormals'||type==='gridFill'&&targets.length===1)return targets.length===1?{type,...targets[0]}:null;
      return {type,...targets[0],...multi&&{targets}};
    },
    previewMesh(op,parts){
      const ghosts=[],hidden=new Map();
      const adjustments=[];
      for(const {node,primitive,positions,normals,uvs,indices,affected,instances,matrices,stepPerMm,cornerRows,encoding,materialName,replaceNode} of parts){
        const sources=meshes.filter(m=>ownerOf(m)?.userData.modelingId===node);
        if(replaceNode)for(const source of sources)hidden.set(source,source.visible);
        const sameSlot=m=>m.userData.original.userData.viewportOriginalMaterials?.some(mat=>(mat.userData.sourceMaterial||mat.name)===materialName);
        const byIndex=sources.find(m=>Number(m.userData.original.userData.modelingPrimitive?.split(':')[1])===primitive);
        const mesh=(byIndex&&sameSlot(byIndex)?byIndex:sources.find(sameSlot))??byIndex??sources[0];
        const generated=!mesh&&op.type==='loft'&&op.node==null;
        if(!mesh&&!generated)continue;
        const decode=(value,Type)=>value instanceof Type?value:encoding==='indexed32'
          ?new Type((Uint8Array.fromBase64?Uint8Array.fromBase64(value):Uint8Array.from(atob(value),c=>c.charCodeAt(0))).buffer):Type.from(value);
        const geometry=new THREE.BufferGeometry();
        geometry.setAttribute('position',new THREE.BufferAttribute(decode(positions,Float32Array),3));
        geometry.setAttribute('uv',new THREE.BufferAttribute(decode(uvs,Float32Array),2));
        geometry.setAttribute('normal',new THREE.BufferAttribute(decode(normals,Float32Array),3));
        const index=indices?decode(indices,Uint32Array):null;
        if(index)geometry.setIndex(new THREE.BufferAttribute(index,1));
        const lit=mesh?.userData.original.userData.viewportOriginalMaterials;
        const assigned=op.type==='geometryNodes'&&materialName?meshes.find(sameSlot)?.userData.original.userData.viewportOriginalMaterials:null;
        const paintMaterial=generated?new THREE.MeshNormalMaterial({side:THREE.DoubleSide}):lit?.find(mat=>(mat.userData.sourceMaterial||mat.name)===materialName)
          ??assigned?.find(mat=>(mat.userData.sourceMaterial||mat.name)===materialName)??lit?.[0]??mesh.material;
        const ghost=matrices?new THREE.InstancedMesh(geometry,paintMaterial,matrices.length/16):new THREE.Mesh(geometry,paintMaterial);
        if(matrices)ghost.instanceMatrix.array.set(matrices);
        if(generated){
          ghost.userData.meshPaintPreview=true;ghost.userData.generatedPreview=true;
          root.add(ghost);ghosts.push(ghost);continue;
        }
        ghost.layers.mask=mesh.layers.mask;
        ghost.userData.meshPaintPreview=true;
        if(Array.isArray(mesh.material))geometry.addGroup(0,index?.length??geometry.attributes.position.count,0);
        ghosts.push(ghost);
        const changed=decode(affected,Uint32Array);
        if(instances){
          // Share positions and edge indices. Negative instance transforms are
          // unsupported in THREE, so mirror at the object level for culling.
          const {axis,step,copies,mirror}=instances;
          const position=geometry.attributes.position;
          const ids=cornerRows?weldModelPositions(position):null;
          const edges=viewportEdges(ids?index.map(i=>ids[i]):index,position.count);
          const lines=new THREE.BufferGeometry();
          lines.setAttribute('position',geometry.attributes.position);
          lines.setIndex(new THREE.BufferAttribute(edges,1));
          const ink=new THREE.LineBasicMaterial({color:0xe69a45,transparent:true,opacity:.45,depthWrite:false});
          const batch=mirror?new THREE.Mesh(geometry,paintMaterial):new THREE.InstancedMesh(geometry,paintMaterial,copies-1);
          batch.layers.mask=mesh.layers.mask;batch.userData.meshPaintPreview=true;
          const transform=new THREE.Matrix4();
          for(let j=1;j<copies;j++){
            transform.elements[12+axis]=step*(mirror?2:j);
            if(mirror){
              transform.elements[5*axis]=-1;
              batch.matrix.copy(transform);batch.matrixAutoUpdate=false;
            }else batch.setMatrixAt(j-1,transform);
            const wire=new THREE.LineSegments(lines,ink);wire.userData.copyWire=true;
            if(!mirror){wire.matrix.copy(transform);wire.matrixAutoUpdate=false;}
            batch.add(wire);
          }
          ghost.add(batch);
          if(op.node===node&&op.type===(mirror?'mirror':'array')&&
             op.axis==='XYZ'[axis]&&Number.isFinite(stepPerMm)&&stepPerMm>0){
            const shape=({mm,...rest})=>JSON.stringify(rest);
            const key=shape(op);
            adjustments.push(next=>{
              if(previewSources!==hidden||shape(next)!==key)return false;
              const distance=next.mm*stepPerMm;
              if(!Number.isFinite(distance)||Math.abs(distance)>1e4||
                 (Math.abs(distance)<1e-9&&!(mirror&&distance===0)))return false;
              for(let j=1;j<copies;j++){
                transform.elements[12+axis]=distance*(mirror?2:j);
                if(!mirror)batch.setMatrixAt(j-1,transform);
                const object=mirror?batch:batch.children[j-1];
                object.matrix.copy(transform);object.matrixWorldNeedsUpdate=true;
              }
              if(!mirror){batch.instanceMatrix.needsUpdate=true;batch.boundingSphere=batch.boundingBox=null;}
              return true;
            });
          }
        }else if(changed.length){
          const lines=new THREE.BufferGeometry(),edges=viewportEdges(index,geometry.attributes.position.count,changed);
          lines.setAttribute('position',geometry.attributes.position);
          lines.setIndex(new THREE.BufferAttribute(edges,1));
          ghost.add(new THREE.LineSegments(lines,new THREE.LineBasicMaterial({color:0xe69a45,transparent:true,opacity:.45,depthWrite:false})));
        }
        ghost.matrix.copy(mesh.matrix);ghost.matrixAutoUpdate=false;mesh.parent.add(ghost);hidden.set(mesh,mesh.visible);
      }
      if(!ghosts.length)throw Error('当前视口没有可预览的物体');
      if(!op.disabled&&['difference','union','intersection'].includes(op.type))for(const m of meshes)if(ownerOf(m)?.userData.modelingId===op.cutter||op.cutters?.includes(ownerOf(m)?.userData.modelingId))hidden.set(m,m.visible);
      previewSources=hidden;
      for(const m of hidden.keys())m.visible=false;
      context.request();
      const adjustable=adjustments.length===parts.length;
      const interactive=adjustable?context.prepareAdjustment?.(ghosts):null;
      // Upload the full indices on first display. Otherwise the first
      // pointer release pays for the largest GPU allocation mid-interaction.
      const release=()=>{
        interactive?.release();
        if(previewSources===hidden)previewSources=null;
        for(const ghost of ghosts){
          ghost.removeFromParent();
          if(ghost.isInstancedMesh)ghost.dispose();
          if(ghost.userData.generatedPreview)ghost.material.dispose();
          for(const child of ghost.children){
            if(child.isInstancedMesh)child.dispose();
            const line=child.isLineSegments?child:child.children[0];
            line.geometry.dispose();line.material.dispose();
          }
          ghost.geometry.dispose();
        }
        for(const [m,v] of hidden)m.visible=v;
        context?.request();
      };
      if(adjustable)release.update=next=>{
        if(!adjustments.every(apply=>apply(next)))return false;
        interactive?.touch();
        context.request();return true;
      };
      return release;
    },
    viewportRows,viewportInfo,applyViewport,
    syncDocument(){if(active&&!gesture&&!saving&&readDraft()){error='已同步工程建模修改';replay();}},
    setObjectSelection(ids,activeId,materialName){
      if(!active||gesture||saving)return;
      selected.clear();
      const target=objects.get(activeId)??null;
      assignObjectSelection('assign',ids.map(id=>objects.get(id)).filter(Boolean),target);
      if(object&&object===target&&materialName)materialSlots.set(object,materialName);
      updateSelection();
    },
    setMaterialSlot(id,name){
      const node=objects.get(id);
      if(active&&node&&!gesture&&!saving&&!pendingOperation){materialSlots.set(node,name);notify();}
    },
    selectionCenter:()=>selectionBounds()?.getCenter(new THREE.Vector3()),
    retopoContext:()=>({context,hitAt}),
    sculptSettings(options){
      if(!active||mode!=='sculpt')return;
      sculpt??=sculptTool({context,hitAt,partsFor(mesh){
        const owner=ownerOf(mesh);
        if(!owner)throw Error('请选择可编辑网格');
        if(owner!==object)selectObject(owner.userData.modelingId);
        return {object:owner,multires:context.model.userData.sculptLevel?.node===owner.userData.modelingId,parts:editMeshes().filter(m=>!m.userData.wire&&ownerOf(m)===owner)};
      },edit:editMeshGeometry,busy:()=>saving||pendingOperation||gesture,save:commitDeformation,
      refine(step,radius,restore){
        const target=step.targets[0],mesh=meshes[target.mesh],node=ownerOf(mesh).userData.modelingId;
        const primitive=Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]);
        let operation={type:'dynamic',node,primitive,vertices:target.vertices,positions:target.positions,mm:radius*250};
        const levels=context.model.userData.sculptLevel;
        if(levels?.node===node)operation={type:'multires',node,count:levels.count,
          targets:step.targets.map(({mesh,vertices,positions})=>({
            primitive:Number(meshes[mesh].userData.original.userData.modelingPrimitive?.split(':')[1]),vertices,positions
          }))};
        trackOperation(project.refine(operation).catch(e=>{if(active){restore();context.request();}throw e;}));
      },
        report:e=>{error=e.message;notify();}});
      Object.assign(sculpt.settings,options);
    },
    clearSculptMask:()=>sculpt?.clear(),
    replayTransform,open,close,pick,pickLoop,hoverEdge,boxSelect,selectAll,selectLinked,selectNeighborhood,selectSameMaterial,invertSelection,selectObject,frameSelection,frameObjects,setObjectVisibility,toggleVisibility,hideSelection,revealHidden,showAll,toggleLocalView,setSceneRestrictions,applyNumeric,inspectObject,inspectItem,beginItemField,transformObject,canSmooth,smooth,travel,cancelTransform,transformKey,isDragging:()=>!!sculpt?.active()||!!gesture||saving||!!pendingOperation,
    setDisplayHelpers({overlays,transform,wire}){
      showOverlays=overlays;showGizmo=transform;showWire=wire;
      if(!active)return;
      if(showWire)void prepareTopology(currentProject);
      overlaysGroup.visible=showOverlays;gizmoGroup.visible=showGizmo;
      if(!saving&&!gesture)gizmo.enabled=showGizmo;
      context.request();
    },
    syncCamera(){
      if(!active)return;
      gizmo.camera=context.getCamera();
      if(orientation==='view'&&!gesture)pivot.quaternion.copy(orientationFrame());
    },
    axes:()=>({custom:customAxes?.toArray(),cursor:cursorAxes.toArray()}),
    alignCursor(reset=false){
      if(!active||gesture||saving)return;
      cursorAxes=reset?worldAxes.clone():orientationFrame('normal');
      if(orientation==='cursor')updateSelection();
    },
    syncPivot(){if(active&&pivotMode==='cursor'&&!gesture&&!saving)updateSelection();},
    prepareEditTopology:()=>prepareTopology(currentProject),
    prepareSnap(){if(active)void prepareTopology(currentProject);},
    selectionOrigin(){
      if(!active||!object||mode==='edit'&&!selected.size)return null;
      return selectionCenter('median').applyQuaternion(worldAxes.clone().invert()).toArray();
    },
    toggleMode(){ if (active) this.setMode(mode === 'object' ? 'edit' : 'object'); },
    setMode(next,requestedElement){
      if (!active || gesture || saving || next === mode) return;
      sculpt?.dispose();sculpt=null;
      if(mode==='edit'&&object&&topologyState==='ready')rememberEditRows();
      if(mode==='edit')clearLinkedSelection();
      hiddenEditOwners.clear();
      if(next==='edit'){
        // Modes with zero picks cannot be inferred from the packed rows.
        // Restore the matching mesh snapshot before topology starts loading.
        const restored=restoreSelection?.projectId===currentProject&&restoreSelection.revision===project.read?.()?.revision
          ?restoreSelection.editMode
          :pendingElements?.id===object?.userData.modelingId&&pendingElements?.editMode;
        if(restored){
          element=restored.element;mixed=restored.enabled.length>1?new Set(restored.enabled):null;
        }else if(requestedElement&&!kinds().has(requestedElement)){
          element=requestedElement;mixed=null;
        }
      }
      mode=next;refreshDisplay();
      selected.clear();
      if(next==='edit'){
        if(object&&!pendingElements)pendingElements={id:object.userData.modelingId,element,rows:rememberedEditRows()};
        if(topologyState==='ready')recallElements();
      }else pendingElements=null;
      selectionVersion++;updateSelection();
      if(mode==='edit')void prepareTopology(currentProject);
    },
    setElement(next,toggle=false,expand=false){
      if(!active||gesture||saving||mode!=='edit')return;
      const hadVertices=kinds().has('vertex');
      const refresh=()=>updateSelection({elementsOnly:hadVertices===kinds().has('vertex')});
      if(toggle){
        const modes=kinds();
        if(!modes.has(next)){
          modes.add(next);mixed=modes;
          if(!selected.size)element=next;
          refresh();return;
        }
        if(modes.size===1)return;
        const remaining=[...modes].filter(k=>k!==next);
        const target=next===element?remaining.at(-1):element;
        if(selected.size&&topologyState==='ready'){
          // Keep independent picks of the remaining modes when leaving a triple selection.
          // Shift toggles modes, even with Ctrl held. Expanding is only
          // meaningful when directly switching to another selection kind.
          if(remaining.length===1){selectNeighborhood(target);return;}
          const rows=selected.packed();let end=0;
          for(let i=0;i<rows.length;i+=4){
            const k=rows[i+1]===0?'vertex':rows[i+1]===1?'edge':'face';
            if(k!==next){rows.copyWithin(end,i,i+4);end+=4;}
          }
          selected.clear();element=target;mixed=new Set(remaining);
          pendingElements={id:object.userData.modelingId,element,rows:rows.subarray(0,end)};
          recallElements();selectionVersion++;
        }
        element=target;mixed=remaining.length>1?new Set(remaining):null;
        refresh();return;
      }
      if(next===element&&!mixed)return;
      if(selected.size&&topologyState==='ready')return selectNeighborhood(next,expand);
      mixed=null;element=next;selected.clear();refresh();
    },
    setTool(next){
      if (!active || gesture || saving) return;
      tool = next;
      gizmo.setMode(next);
      notify();
    },
    setOrientation(next){
      if(gesture||saving)return false;
      if(next==='capture'){
        if(!object||mode==='edit'&&!selected.size)return false;
        customAxes=orientationFrame('normal');next='custom';
      }
      if(!Object.hasOwn(orientationLabels,next))return false;
      if(next==='custom'&&!customAxes)customAxes=orientationFrame('normal');
      orientation=next;
      if(active)updateSelection();
      return true;
    },
    setPivot(next){
      if(!Object.hasOwn(modelPivotLabels,next)||gesture||saving)return false;
      if(next===pivotMode)return true;
      pivotMode=next;
      if(active)updateSelection();
      return true;
    }
  };
}
