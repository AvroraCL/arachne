import * as THREE from 'three';
import {objectClickSelection} from './paint-object-selection.mjs';
import {modelOrientation,numericModelDelta,createModelTransform,constraintSegment,worldAxes,modelPivotPoint,modelPivotLabels} from './paint-model-transform.mjs';
export {modelOrientation,numericModelDelta} from './paint-model-transform.mjs';
import {TransformControls} from 'three/addons/controls/TransformControls.js';
import {axisColors} from './viewport-colors.mjs';
import {createObjectOrigins,objectOriginCenter} from './viewport-origins.mjs';
import {itemTransform,itemTransformDelta,protectItemTransform} from './model-item-transform.mjs';
import {loadModelTopology,primitiveTopology,buildModelConnectivity} from './paint-model-topology.mjs';
import {moveKernelReady,prepareMoveKernel,queryModelMarquee} from './image-move-kernel.mjs';
import {applyModelFrameMatrices,captureModelFrames,captureVertexPositions,disposeIndexedModelOverlay,indexedModelOverlay,rebuildModelGeometry,transformVertexPositions,updateModelWorldBounds,writeVertexPositions} from './model-edit-steps.mjs';
import {captureModelHistory,replayModelVertices} from './paint-model-state.mjs';
import {createModelEditSelection,extendModelVertexBounds,modelEditPivotGeometry,openModelAliases,openModelVertexDrag,openModelVisibility,queryNearestModelElement,recoverModelStepsGeometry,smoothModelTopology,weldModelPositions} from './uv-selection-geometry.mjs';

const elementNames = {vertex:'点',edge:'边',face:'面'};
const identity = new THREE.Matrix4();

export function createPaintModeling(report, project = {}) {
  let context, root, decorations, gizmo, pivot, origins, overlaysGroup, gizmoGroup, active = false;
  let showOverlays=true,showGizmo=true,showWire=false;
  let currentProject, storageKey, storageSnapshot, undo = [], redo = [], gesture = null, saving = false, error = '';
  let pendingOperation=null,queuedHistory=[];
  let mode = 'object', element = 'vertex', tool = 'translate', orientation = 'global', pivotMode = 'median', object = null;
  const selectedObjects = new Set(), objects = new Map(), meshes = [];
  const privateMeshes = new Set();
  let modelHistory=null;
  const selected = createModelEditSelection((index,kind,a,b)=>{
    const mesh=meshes[index];
    if(kind===0)return {mesh,indices:[a]};
    if(kind===1)return {mesh,indices:[a,b]};
    if(kind===2)return {mesh,polygon:a,indices:meshTopology(mesh).faces.get(a|0).triangles};
    const start=3*a;
    return {mesh,triangle:a,indices:mesh.geometry.index?.array.subarray(start,start+3)??[start,start+1,start+2]};
  });
  const welds = new WeakMap(), materialSlots = new WeakMap();
  const point = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  let helper, marker, sceneItems = [];
  let topologyState = 'idle', topologyMeta = null, topologyRequest = null, selectionVersion=0;
  let visibilityState = null, localCamera = null;
  let excludedNames = new Set(), unselectableNames = new Set();
  let primitiveCache = new WeakMap(), objectAliases = null;
  let linkedSelection=null;
  let restoreSelection=null;

  function notify() {
    const objectLabel = selectedObjects.size>1 ? '已选 '+selectedObjects.size+' 个物体' : object?.name;
    const modal=gesture?.keyboard?.describe();
    report({mode,element,tool,orientation,pivotMode,modal,dragging:!!gesture||saving||!!pendingOperation,sceneItems,binding:context?.binding,projectId:currentProject,selectionVersion,
      activeId:object?.userData.modelingId,selectedIds:[...selectedObjects].map(node=>node.userData.modelingId),elementCount:selected.size,
      hasTransformTarget:!!object&&(mode==='object'||selected.size>0),topologyState,localActive:!!visibilityState?.local,
      selectionKey:mode==='edit'?selected.key():[...selectedObjects].map(node=>node.id).join(',')+'|active:'+object?.id,
      visibility:new Map([...objects].map(([id,node])=>[id,visibilityState.status(node)])),
      hasHidden:!!visibilityState?.hasHidden,
      summary:error || modal?.error || modal?.label || (saving?'正在保存建模修改…'+(queuedHistory.length?' · 历史操作已排队':''):mode==='edit'&&topologyState==='loading'?'正在读取原拓扑…':object
        ? (mode === 'object' ? objectLabel : object.name+' · 已选 '+selected.size+' '+elementNames[element])
        : '点击模型选择物体')});
  }

  function resetOverlay(node,disposeMaterial=true) {
    node.removeFromParent();
    if(node.userData.indexedPosition)disposeIndexedModelOverlay(node.geometry);
    if(disposeMaterial)node.material.dispose();
  }

  function clearSelectionOverlay() {
    if(!marker)return;
    const material=marker.children[0]?.material;
    for(const overlay of [...marker.children])resetOverlay(overlay,false);
    material?.dispose();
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
      if (!mesh.isMesh || ownerOf(mesh)!==owner) return;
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
    linkedSelection?.connectivity.dispose();
    linkedSelection=null;
  }

  async function prepareTopology(projectId) {
    if (topologyState!=='idle') return;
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
          const {node,primitive,triangles,vertices}=restoreSelection;
          const owner=objects.get(node),mesh=meshes.find(m=>ownerOf(m)===owner&&Number(m.userData.original.userData.modelingPrimitive?.split(':')[1])===primitive);
          if(owner&&mesh){
            assignObjectSelection('assign',[owner],owner);
            if(restoreSelection.added==='geometry')applyElements(mesh,{},'add');
            else if(element==='vertex'&&vertices){
              const sources=meshTopology(mesh)?.vertices;
              for(const index of vertices){
                const source=sources?.[index];
                selected.pick(mesh.userData.modelingMesh,owner.id,0,index,0,source,
                  source>=0?undefined:welded(mesh)[index]);
              }
            }
            if(element==='face')for(const row of triangles){
              const polygon=meshTopology(mesh)?.polygonIds?.[row];
              selected.pick(mesh.userData.modelingMesh,owner.id,polygon==null?3:2,polygon??row,0,undefined,undefined,undefined,undefined,polygon??row);
            }
          }
        }
        restoreSelection=null;
        updateSelection();
      } else {context.request();notify();}
    }
  }

  function makeSelectionOverlay() {
    clearSelectionOverlay();
    if (!object || mode === 'object' || !selected.size) return;
    const runs = [];
    for (const {mesh,indices} of selected.values()) {
      let run = runs.at(-1);
      if(run?.mesh!==mesh)runs.push(run={mesh,groups:[],count:0});
      run.groups.push(indices);
      run.count+=indices.length;
    }
    if(!runs.length)return;
    const orange = 0xffa34f;
    let Overlay,material;
    if (element === 'vertex') {
      Overlay=THREE.Points;
      material=new THREE.PointsMaterial({color:orange,size:7,sizeAttenuation:false,depthTest:false});
    } else if (element === 'edge') {
      Overlay=THREE.LineSegments;
      material=new THREE.LineBasicMaterial({color:orange,depthTest:false});
    } else {
      Overlay=THREE.Mesh;
      material=new THREE.MeshBasicMaterial({
        color:orange,side:THREE.DoubleSide,transparent:true,opacity:.55,depthWrite:false,
        polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-2
      });
    }
    marker=new THREE.Group();
    for(const [order,{mesh,groups,count}] of runs.entries()){
      const indices=new Uint32Array(count);
      let start=0;
      for(const group of groups){indices.set(group,start);start+=group.length;}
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
    const vertexCount = alias.length;
    const threshold = Math.cos(thresholdDegrees * Math.PI / 180);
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
    if (!object || mode==='object') return;
    helper = new THREE.Group();
    object.traverseVisible(mesh => {
      if (!mesh.isMesh) return;
      const topology = meshTopology(mesh);
      const triCount = Math.floor((mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3);
      const hasFaceGroups = !!topology?.faces && topology.faces.size < triCount;
      const edgeIndices = hasFaceGroups ? topology.edgeIndices : (creaseEdgeIndices(mesh) ?? topology?.edgeIndices);
      let overlay;
      if (edgeIndices?.length) {
        const shape=indexedModelOverlay(mesh,edgeIndices);
        overlay = new THREE.LineSegments(shape,new THREE.LineBasicMaterial({
          color:0x252525,transparent:true,opacity:.5,depthWrite:false
        }));
        overlay.frustumCulled = false;
        overlay.userData.indexedPosition = true;
      } else {
        overlay = new THREE.Mesh(mesh.geometry,new THREE.MeshBasicMaterial({
          color:0x252525,wireframe:true,transparent:true,opacity:.5,depthWrite:false,
          polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1
        }));
      }
      overlay.userData.mesh = mesh;
      overlay.matrixAutoUpdate = false;
      helper.add(overlay);
      if (element === 'vertex') {
        const points = new THREE.Points(mesh.geometry,new THREE.PointsMaterial({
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
    if(!selected.size)return [];
    const selection=Array.from(selected.values(),({mesh,indices})=>({mesh:mesh.userData.modelingMesh,indices}));
    return sourceAliases(object).targets(selection);
  }

  function selectionCenter(kind=pivotMode) {
    if(kind==='cursor')return new THREE.Vector3(...(project.read?.()?.paint.sceneCursor||[0,0,0])).applyQuaternion(worldAxes);
    if (mode === 'object') {
      if(kind==='active'&&object)return object.getWorldPosition(new THREE.Vector3());
      if(kind==='bounds')return modelPivotPoint([...selectedObjects].map(node=>node.getWorldPosition(new THREE.Vector3())),kind);
      return objectOriginCenter(selectedObjects);
    }
    const entries=kind==='active'?[selected.last()]:selected.values();
    return new THREE.Vector3(...modelEditPivotGeometry(entries,mesh=>({
      world:mesh.matrixWorld,position:mesh.geometry.attributes.position,sources:meshTopology(mesh)?.vertices,
      weld:()=>welded(mesh),meshId:mesh.id,ownerId:ownerOf(mesh).id,
    }),kind==='bounds'));
  }

  function updateSelection() {
    if (!active) return;
    root.updateMatrixWorld(true);
    makeHelpers();
    makeSelectionOverlay();
    gizmo.detach();
    if (object && (mode === 'object' || selected.size)) {
      pivot.position.copy(selectionCenter());
      pivot.quaternion.copy(modelOrientation(object,orientation));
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
      return raycaster.intersectObject(root,true).find(hit=>context.pickVisible(hit.object,root)&&inLocalView(hit.object)&&isSelectable(hit.object));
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
  function pick(event, contextMenu=false) {
    if (!active || saving || (mode==='edit'&&topologyState==='loading')) return;
    // TransformControls can grab a tap over a nearby part before its handle moves.
    const handleTap=mode==='object'&&gizmo.dragging&&gesture&&!gesture.keyboard&&!gesture.moved;
    if ((gesture||gizmo.dragging)&&!handleTap) return;
    const {hit,cursor,camera,width,height}=hitAt(event,mode==='edit'&&element!=='face');
    if (handleTap) {
      if (!hit?.face) return;
      gizmo.pointerUp(null);
    }
    error = '';
    if (!hit?.face) {
      if(contextMenu)return false;
      if (mode === 'object' && !event.shiftKey) {
        object = null;
        selectedObjects.clear();
      }
      selected.clear();
      updateSelection();
      return;
    }
    const owner = ownerOf(hit.object);
    if (!owner) return;
    if (mode === 'object') {
      if(contextMenu&&selectedObjects.has(owner))return true;
      const material=hit.object.userData.original?.userData.viewportOriginalMaterials?.[hit.face.materialIndex];
      selectObject(owner.userData.modelingId,event.shiftKey,material?.userData.sourceMaterial||material?.name);
      return true;
    }
    if (object !== owner || !event.shiftKey) selected.clear();
    if (object !== owner) {
      selectedObjects.clear();
      selectedObjects.add(owner);
    }
    object = owner;
    if (mode === 'edit') {
      const mesh = hit.object, {a,b,c} = hit.face;
      const geometry = meshTopology(mesh);
      const polygonId = geometry?.polygonIds?.[hit.faceIndex];
      const polygon = geometry?.faces?.get(polygonId);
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
    updateSelection();
  }

  function applyElements(mesh,filter,action){
    const topology=meshTopology(mesh),sources=topology?.vertices;
    const weld=element!=='face'&&(!sources||sources.some(id=>!(id>=0)))?welded(mesh):undefined;
    selected.apply(mesh.geometry,topology,element,filter,action,mesh.userData.modelingMesh,object.id,
      element==='face'?undefined:sources,weld);
  }

  function canEditSelection(){
    return !!(active&&mode==='edit'&&object&&topologyState!=='loading'&&!gesture&&!saving&&!pendingOperation&&!gizmo.dragging);
  }
  function editMeshes(){
    return meshes.filter(mesh=>ownerOf(mesh)===object&&isVisible(mesh)&&inLocalView(mesh));
  }
  function selectLinked(event,subtract=false){
    if(!canEditSelection())return false;
    let seeds=selected.values();
    if(event){
      const {hit}=hitAt(event,true);
      if(!hit?.face||ownerOf(hit.object)!==object)return false;
      seeds=[{mesh:hit.object,indices:[hit.face.a,hit.face.b,hit.face.c]}];
    }else if(!selected.size)return false;
    const edit=editMeshes();
    if(linkedSelection?.object!==object||linkedSelection.meshes.length!==edit.length||
      edit.some((mesh,i)=>mesh!==linkedSelection.meshes[i])){
      const connectivity=buildModelConnectivity(edit,meshTopology,welded);
      if(!connectivity){error='无法加载关联选择计算';notify();return false;}
      clearLinkedSelection();
      linkedSelection={object,meshes:edit,connectivity};
    }
    const {connectivity}=linkedSelection;
    if(connectivity.select(Array.from(seeds,({mesh,indices})=>({mesh:mesh.userData.modelingMesh,indices}))))
      for(const mesh of edit)applyElements(mesh,{connectivity},subtract?'subtract':'extend');
    error='';selectionVersion++;updateSelection();return true;
  }

  function invertSelection(){
    if(!active||gesture||saving||pendingOperation||gizmo.dragging)return false;
    if(mode==='edit'){
      if(!canEditSelection())return false;
      selected.invert();
      try{for(const mesh of editMeshes())applyElements(mesh,{},'invert');}
      finally{selected.finishInvert();}
    }else{
      assignObjectSelection('invert');
    }
    error='';selectionVersion++;updateSelection();return true;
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
    if(!active||gesture||saving||gizmo.dragging||(mode==='edit'&&(!object||topologyState==='loading')))return false;
    if(!moveKernelReady()){error='无法加载框选计算';notify();return false;}
    const camera=context.getCamera();
    camera.updateMatrixWorld();
    root.updateMatrixWorld(true);
    const clip=new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    const transform=new THREE.Matrix4();
    if(action==='replace'&&mode==='edit')selected.clear();
    const hits=new Set();
    for(const mesh of meshes){
      if(!isVisible(mesh)||!inLocalView(mesh)||!isSelectable(mesh))continue;
      const owner=ownerOf(mesh);
      if(!owner||(mode==='edit'?owner!==object:hits.has(owner)))continue;
      const matrix=transform.multiplyMatrices(clip,mesh.matrixWorld);
      if(mode==='edit')applyElements(mesh,{hits:queryModelMarquee(mesh.geometry,meshTopology(mesh),element,matrix,rect)},action==='replace'||action==='extend'?'add':action);
      else if(queryModelMarquee(mesh.geometry,null,'object',matrix,rect))hits.add(owner);
    }
    if(mode==='object')assignObjectSelection(action,hits);
    else if(action==='toggle'||action==='intersect')selected.finishBox(action);
    error='';selectionVersion++;
    updateSelection();
    return true;
  }

  function selectAll(include=true){
    if(!active||gesture||saving||pendingOperation||gizmo.dragging)return false;
    if(mode==='edit'){
      if(!object||topologyState==='loading')return false;
      selected.clear();
      if(include)for(const mesh of editMeshes())applyElements(mesh,{},'add');
    }else{
      assignObjectSelection(include?'all':'assign');
    }
    error='';selectionVersion++;
    updateSelection();
    return true;
  }

  function selectObject(id, extend = false, materialName) {
    const node = objects.get(id);
    if (!active || gesture || saving || !node || !isVisible(node) || !inLocalView(node)) return;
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
    let pruned = false;
    for (const node of [...selectedObjects]) {
      if (!isSelectable(node)) { selectedObjects.delete(node); pruned = true; }
    }
    if (object && !selectedObjects.has(object)) {
      object = [...selectedObjects].at(-1) ?? null;
      selected.clear();
      pruned = true;
    }
    if (pruned) updateSelection();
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
    const previous=object;
    assignObjectSelection('prune');
    if(previous!==object)selected.clear();
    else if(selected.size)selected.retain(meshes.filter(isVisible).map(mesh=>mesh.userData.modelingMesh));
    error = '';
    updateSelection();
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
      for (const {mesh,indices} of selected.values()) {
        extendModelVertexBounds(bounds,mesh.geometry.attributes.position,indices,mesh.matrixWorld);
      }
    } else {
      root.updateMatrixWorld(true);
      boundSelectedObjects(selectedObjects,bounds);
    }
    return bounds.isEmpty()?null:bounds;
  }

  function frameSelection(id) {
    if (id !== undefined) return frameObjects([id]);
    const bounds=selectionBounds();
    if(!bounds)return false;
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
      setMeshGeometry(mesh,mesh.geometry.clone());
      privateMeshes.add(mesh);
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
  function capture(targets,live=false,protect=false) {
    root.updateMatrixWorld(true);
    const captured=captureModelFrames(targets.map(target => {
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
    }));
    captured.boundsRoots=captured.entries.map(({node,mesh})=>node??mesh);
    return captured;
  }

  function apply(captured, delta, finish = false, normals = true) {
    const matrices = applyModelFrameMatrices(captured,delta), local = new THREE.Matrix4();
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
        if (!finish) geometry.boundingBox.copy(entry.bounds);
        const {position}=geometry.attributes,bounds=finish?null:geometry.boundingBox;
        if(entry.drag){
          entry.drag.apply(position.array,local,bounds);
          position.needsUpdate=true;
        }else transformVertexPositions(position,entry.vertices,entry.start,local,bounds);
        if (finish) rebuildModelGeometry(geometry,{normals});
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
    for(const mesh of privateMeshes)releaseMeshGeometry(mesh);
    replayModelVertices(undo,vertices,index=>editMeshGeometry(meshes[index]).attributes.position);
    for(const mesh of privateMeshes)rebuildModelGeometry(mesh.geometry,{normals:true});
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
      project.read?.()?.source.format==='glb'&&!gesture&&!saving&&!pendingOperation;
  }

  async function smooth(options) {
    if (!canSmooth()) throw Error('请选择原生 GLB 工程中的网格元素');
    const primitives=meshes.filter(mesh=>ownerOf(mesh)===object).map(mesh=>({
      mesh:mesh.userData.modelingMesh,geometry:mesh.geometry,topology:meshTopology(mesh)
    }));
    const seeds=Array.from(selected.values(),({mesh,indices})=>({mesh:mesh.userData.modelingMesh,indices}));
    const step=smoothModelTopology(primitives,seeds,{...options,axes:[options.axes[0],options.axes[2],options.axes[1]]});
    if (!step.targets.length) throw Error('选中的顶点没有可平滑的位置');
    if (JSON.stringify(step).length>2*1024*1024) throw Error('平滑选区过大，请分批修改');
    applyVertexPositions(step.targets);
    const task=saveDraft([...undo,step],[],false);
    trackOperation(task);
    context.updateModelBounds(step.targets.map(({mesh})=>meshes[mesh]));updateSelection();
    if (!await task) throw Error(error||'平滑修改未保存');
  }

  function startTransform() {
    error = '';
    gesture = {targets:selectionTargets(),inverse:pivot.matrixWorld.clone().invert(),delta:identity.clone()};
    gesture.captured = capture(gesture.targets,true,true);
    context.setNavigation(false);
    notify();
  }

  function previewTransform() {
    if (!gesture) return;
    pivot.updateMatrixWorld(true);
    const delta = new THREE.Matrix4().multiplyMatrices(pivot.matrixWorld,gesture.inverse);
    if (!delta.elements.every(Number.isFinite) || Math.abs(delta.determinant()) < 1e-8) return;
    gesture.moved ||= delta.elements.some((n,i)=>Math.abs(n-identity.elements[i])>1e-7);
    gesture.delta = delta;
    apply(gesture.captured,delta);
    updateHelpers();
    context.request();
  }

  function finishTransform(cancel = false) {
    if (!gesture) return;
    if(gesture.keyboard&&!cancel)updateKeyboardTransform();
    const {targets,captured,delta,keyboard,events,guides=[]} = gesture;
    if(gesture.frame!=null)cancelAnimationFrame(gesture.frame);
    gesture = null;
    events?.abort();
    for(const guide of guides){guide.removeFromParent();guide.geometry.dispose();guide.material.dispose();}
    if(keyboard){keyboard.dispose();gizmo.enabled=showGizmo;}
    const changed = !cancel && delta.elements.some((n,i)=>Math.abs(n-identity.elements[i])>1e-7);
    try{apply(captured,changed?delta:identity,true,changed);}
    finally{
      for(const entry of captured.entries)entry.drag?.dispose();
      context.setNavigation(true);
    }
    if (changed) recordTransform(targets,delta,captured);
    else if (readDraft()) {
      error = '已同步另一个标签页的建模草稿';
      replay();
      return;
    }
    updateSelection();
  }

  function updateKeyboardTransform(){
    if(!gesture?.keyboard)return;
    if(gesture.frame!=null){cancelAnimationFrame(gesture.frame);gesture.frame=null;}
    const session=gesture.keyboard,delta=session.result(),state=session.describe();
    if(delta){gesture.delta=delta;apply(gesture.captured,delta);updateHelpers();}
    const key=[state.orientation,state.axis,state.exclude].join(':');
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

  function consumeFollowup(type){
    const stop=event=>{event.preventDefault();event.stopImmediatePropagation();clearTimeout(timer);};
    const timer=setTimeout(()=>window.removeEventListener(type,stop,true),1500);
    window.addEventListener(type,stop,{capture:true,once:true});
  }

  function transformKey(event,pointer){
    const next={g:'translate',r:'rotate',s:'scale'}[event.key.toLowerCase()];
    if(!next||event.repeat||event.ctrlKey||event.metaKey||event.altKey||!active||gesture||saving||pendingOperation||!object||
      mode==='edit'&&(!selected.size||topologyState==='loading'))return false;
    const rect=context.canvas.getBoundingClientRect();if(rect.width<1||rect.height<1)return false;
    tool=next;gizmo.setMode(next);startTransform();
    gesture.center=selectionCenter();gesture.guides=[];
    gesture.keyboard=createModelTransform({tool,pivot:gesture.center,orientation,localFrame:modelOrientation(object,'local'),camera:context.getCamera(),rect,pointer});
    const events=gesture.events=new AbortController(),signal=events.signal;
    gizmo.detach();gizmo.enabled=false;context.canvas.focus({preventScroll:true});
    const stop=event=>{event.preventDefault();event.stopImmediatePropagation();};
    window.addEventListener('pointermove',event=>{stop(event);gesture.keyboard.move(event);
      if(gesture.frame==null)gesture.frame=requestAnimationFrame(()=>{if(gesture?.keyboard)updateKeyboardTransform();});
    },{capture:true,signal});
    window.addEventListener('pointerdown',event=>{
      if(![0,2].includes(event.button))return;stop(event);consumeFollowup('pointerup');
      if(event.button===2){consumeFollowup('contextmenu');cancelTransform();}
      else if(gesture.keyboard.result())finishTransform();else updateKeyboardTransform();
    },{capture:true,signal});
    window.addEventListener('keydown',event=>{
      const key=event.key.toLowerCase(),session=gesture.keyboard;
      if(key==='escape'||(event.metaKey||event.ctrlKey)&&key==='z'){stop(event);cancelTransform();return;}
      if(key==='enter'){stop(event);if(session.result())finishTransform();else updateKeyboardTransform();return;}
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

  function recordTransform(targets, delta,captured) {
    const shared=[],steps=[];
    for(const [i,target] of targets.entries()){
      const entry=captured?.entries[i];
      if(!entry?.constraint){shared.push(target);continue;}
      const {parent,inverseWorld,start}=entry.constraint;
      if(entry.node.matrix.elements.every((v,j)=>Math.abs(v-start.elements[j])<1e-7))continue;
      const actual=parent.clone().multiply(entry.node.matrix).multiply(inverseWorld);
      steps.push({targets:[target],matrix:actual.toArray()});
    }
    if(shared.length)steps.push({targets:shared,matrix:delta.toArray()});
    if(!steps.length)return Promise.resolve(true);
    const task=saveDraft([...undo,...steps],[],false);trackOperation(task);return task;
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
    function collect(part){
      for(const material of part.userData.original?.userData.viewportOriginalMaterials||[]){
        const slot=context.inspectMaterial(material);
        if(slot)materials.set(slot.name,slot);
      }
      for(const child of part.children)if(child.userData.modelingId===undefined)collect(child);
    }
    if(includeMaterials)collect(node);
    const chosen=materialSlots.get(node);
    return {id,materials:[...materials.values()],materialSlot:materials.has(chosen)?chosen:null,label:node.userData.original.userData.modelingLabel||node.name||'未命名物体',position,rotation,scale,dimensions,visible:isVisible(node),binding:context.binding};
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
    const delta = numericModelDelta(tool,values,selectionCenter(),modelOrientation(object,orientation));
    if (!delta.elements.some((value,i)=>Math.abs(value-identity.elements[i])>1e-7)) return false;
    const targets = selectionTargets();
    const captured=capture(targets,false,true);
    apply(captured,delta,true);
    recordTransform(targets,delta,captured);
    updateSelection();
    return true;
  }

  function cancelTransform() {
    if (!gesture) return false;
    finishTransform(true);
    gizmo.pointerUp(null);
    return true;
  }

  function open(view, projectId) {
    if (!view || active) return;
    context = view;
    currentProject = projectId;
    const key = 'arachne-model-draft-v1:'+projectId+':'+view.binding;
    if (key !== storageKey) {
      storageKey = key;
      storageSnapshot = undefined;
      undo = [];
      redo = [];
      mode = 'object';
      element = 'vertex';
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
        hasOwner = true;
      }
      if (node.isMesh) {
        node.castShadow = original.castShadow;
        node.receiveShadow = original.receiveShadow;
        node.userData.modelingMesh = meshes.push(node)-1;
      }
      for (const child of original.children) node.add(cloneNode(child,hasOwner));
      return node;
    }
    root = cloneNode(view.model);
    modelHistory=captureModelHistory(root,node=>node.userData.modelingId);
    visibilityState = openModelVisibility(root);
    sceneItems = [...objects].map(([id,node])=>{
      const depth=visibilityState.modeledDepth(node),parentId=visibilityState.owner(node.parent)?.userData.modelingId??null;
      return {id,label:node.userData.original.userData.modelingLabel||node.name||'未命名物体',depth,parentId};
    });
    decorations = new THREE.Group();
    pivot = new THREE.Object3D();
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
    active = true;
    if (excludedNames.size) applyLocalView();
    if(restoreSelection?.object||restoreSelection?.added==='object'){
      if(restoreSelection.projectId===projectId&&restoreSelection.revision===project.read?.()?.revision){
        const added=objects.get(restoreSelection.node);
        if(added)assignObjectSelection('assign',[added],added);
      }
      restoreSelection=null;
    }
    if (!readDraft()) undo = recoverDraft(JSON.stringify(undo));
    if (undo.length) replay();
    else updateSelection();
    if (mode==='edit'||showWire) void prepareTopology(projectId);
  }

  function close() {
    if (!active) return;
    cancelTransform();
    leaveLocalView();
    active = false;
    topologyRequest?.abort();
    topologyRequest = null;
    topologyState = 'idle';
    topologyMeta = null;
    clearLinkedSelection();
    primitiveCache = new WeakMap();
    clearAliases();
    clearHelpers();
    context.setObjectOutline?.([]);
    gizmo.dispose();
    origins.dispose();
    context.canvas.removeEventListener('pointercancel',cancelTransform);
    decorations.removeFromParent();
    context.showModelingPreview(null);
    for (const mesh of privateMeshes) releaseMeshGeometry(mesh);
    modelHistory=null;
    meshes.length = 0;
    objects.clear();
    visibilityState = null;
    sceneItems = [];
    object = null;
    selected.dispose();
    selectedObjects.clear();
    error = '';
    queuedHistory=[];pendingOperation=null;
    root = context = decorations = gizmo = pivot = origins = null;
    notify();
  }

  function travel(direction) {
    if (!active || gesture || !['undo','redo'].includes(direction)) return;
    if(saving||pendingOperation){queuedHistory.push({direction,projectId:currentProject,binding:storageKey});notify();return;}
    if(project.travel){
      saving=true;gizmo.enabled=false;notify();
      trackOperation((async()=>{
        let saved=false;
        try{await project.travel(direction);error='';saved=true;}
        catch(failure){error=failure.message;}
        finally{saving=false;gizmo.enabled=showGizmo;readDraft();replay();}
        return saved;
      })());
      return;
    }
    if (direction === 'undo' && undo.length) trackOperation(saveDraft(undo.slice(0,-1),[...redo,undo.at(-1)],true));
    if (direction === 'redo' && redo.length) trackOperation(saveDraft([...undo,redo.at(-1)],redo.slice(0,-1),true));
  }

  return {
    reselectMesh(doc){restoreSelection={...doc.meshSelection,projectId:doc.id,revision:doc.revision};},
    deletion(ids){
      if(!active||gesture||saving||pendingOperation)return null;
      if(ids||mode==='object'){
        const nodes=ids??[...selectedObjects].map(item=>item.userData.modelingId);
        if(!nodes.length||nodes.some(id=>id<0||!objects.has(id)||!isSelectable(objects.get(id))))return null;
        return {type:'deleteObjects',nodes:[...nodes]};
      }
      if(!canEditSelection()||!selected.size||topologyState!=='ready')return null;
      const parts=[],byMesh=new Map();
      if(element==='vertex'){
        // Match transform selection across split UV seams and material slots.
        for(const target of selectionTargets())byMesh.set(meshes[target.mesh],{selected:target.vertices});
      }else for(const entry of selected.values()){
        if(!byMesh.has(entry.mesh))byMesh.set(entry.mesh,{selected:[],polygons:new Set()});
        const rows=byMesh.get(entry.mesh);
        if(element==='edge')rows.selected.push(...entry.indices);
        else if(entry.triangle!=null)rows.selected.push(entry.triangle);
        else rows.polygons.add(entry.polygon);
      }
      for(const mesh of editMeshes()){
        const primitive=Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]);
        if(!Number.isInteger(primitive))return null;
        const rows=byMesh.get(mesh);
        if(!rows)continue;
        if(element==='face'){
          meshTopology(mesh)?.polygonIds?.forEach((id,i)=>{if(rows.polygons.has(id))rows.selected.push(i);});
        }
        if(rows.selected.length)parts.push({primitive,selected:rows.selected});
      }
      return parts.length?{type:'deleteElements',node:object.userData.modelingId,mode:element,parts}:null;
    },
    meshOperation(type){
      if(!active||!object||gesture||saving||pendingOperation)return null;
      const node=object.userData.modelingId;
      if(node<0)return null;
      if(['mirror','array','difference'].includes(type)){
        const parts=meshes.filter(m=>ownerOf(m)===object);
        return mode==='object'&&parts.length>0?{type,node,primitive:0}:null;
      }
      const edge=type==='bevel'||type==='loop';
      if(mode!=='edit'||element!==(type==='weld'?'vertex':edge?'edge':'face')||!selected.size||topologyState!=='ready')return null;
      const entries=Array.from(selected.values()),mesh=entries[0].mesh;
      if(entries.some(e=>e.mesh!==mesh))return null;
      const primitive=Number(mesh.userData.original.userData.modelingPrimitive?.split(':')[1]);
      if(!Number.isInteger(primitive))return null;
      if(type==='weld')return {type,node,primitive,vertices:entries.map(entry=>entry.indices[0])};
      if(edge)return type==='bevel'||entries.length===1
        ?{type,node,primitive,edge:entries.flatMap(entry=>Array.from(entry.indices))}:null;
      const polygons=new Set(entries.map(e=>e.polygon)),rows=entries.flatMap(e=>e.triangle==null?[]:[e.triangle]);
      meshTopology(mesh)?.polygonIds?.forEach((id,i)=>{if(polygons.has(id))rows.push(i);});
      return rows.length?{type,node,primitive,triangles:rows}:null;
    },
    previewMesh(op,parts){
      const ghosts=[],hidden=new Map();
      for(const {node,primitive,positions,normals,uvs,indices,affected,encoding,materialName,replaceNode} of parts){
        const sources=meshes.filter(m=>ownerOf(m)?.userData.modelingId===node);
        if(replaceNode)for(const source of sources)hidden.set(source,source.visible);
        const sameSlot=m=>m.userData.original.userData.viewportOriginalMaterials?.some(mat=>(mat.userData.sourceMaterial||mat.name)===materialName);
        const byIndex=sources.find(m=>Number(m.userData.original.userData.modelingPrimitive?.split(':')[1])===primitive);
        const mesh=(byIndex&&sameSlot(byIndex)?byIndex:sources.find(sameSlot))??byIndex??sources[0];
        if(!mesh)continue;
        const decode=(value,Type)=>encoding==='indexed32'
          ?new Type((Uint8Array.fromBase64?Uint8Array.fromBase64(value):Uint8Array.from(atob(value),c=>c.charCodeAt(0))).buffer):Type.from(value);
        const geometry=new THREE.BufferGeometry();
        geometry.setAttribute('position',new THREE.BufferAttribute(decode(positions,Float32Array),3));
        geometry.setAttribute('uv',new THREE.BufferAttribute(decode(uvs,Float32Array),2));
        geometry.setAttribute('normal',new THREE.BufferAttribute(decode(normals,Float32Array),3));
        const index=indices?decode(indices,Uint32Array):null;
        if(index)geometry.setIndex(new THREE.BufferAttribute(index,1));
        const lit=mesh.userData.original.userData.viewportOriginalMaterials;
        const paintMaterial=lit?.find(mat=>(mat.userData.sourceMaterial||mat.name)===materialName)??lit?.[0]??mesh.material;
        const ghost=new THREE.Mesh(geometry,paintMaterial);
        ghost.layers.mask=mesh.layers.mask;
        ghost.userData.meshPaintPreview=true;
        if(Array.isArray(mesh.material))geometry.addGroup(0,index?.length??geometry.attributes.position.count,0);
        ghosts.push(ghost);
        const changed=decode(affected,Uint32Array);
        if(changed.length){
          const lines=new THREE.BufferGeometry(),edges=new Uint32Array(changed.length*6);
          changed.forEach((triangle,i)=>{
            const t=triangle*3,a=index?.[t]??t,b=index?.[t+1]??t+1,c=index?.[t+2]??t+2;
            edges.set([a,b,b,c,c,a],i*6);
          });
          lines.setAttribute('position',geometry.attributes.position);
          lines.setIndex(new THREE.BufferAttribute(edges,1));
          ghost.add(new THREE.LineSegments(lines,new THREE.LineBasicMaterial({color:0xe69a45,transparent:true,opacity:.45,depthWrite:false})));
        }
        ghost.matrix.copy(mesh.matrix);ghost.matrixAutoUpdate=false;mesh.parent.add(ghost);hidden.set(mesh,mesh.visible);
      }
      if(!ghosts.length)throw Error('当前视口没有可预览的物体');
      if(op.type==='difference')for(const m of meshes)if(ownerOf(m)?.userData.modelingId===op.cutter)hidden.set(m,m.visible);
      for(const m of hidden.keys())m.visible=false;
      context.request();
      return ()=>{for(const ghost of ghosts){ghost.removeFromParent();for(const line of ghost.children){line.geometry.dispose();line.material.dispose();}ghost.geometry.dispose();}
        for(const [m,v] of hidden)m.visible=v;context?.request();};
    },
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
    open,close,pick,boxSelect,selectAll,selectLinked,invertSelection,selectObject,frameSelection,frameObjects,setObjectVisibility,toggleVisibility,hideSelection,showAll,toggleLocalView,setSceneRestrictions,applyNumeric,inspectObject,inspectItem,beginItemField,transformObject,canSmooth,smooth,travel,cancelTransform,transformKey,isDragging:()=>!!gesture||saving||!!pendingOperation,
    setDisplayHelpers({overlays,transform,wire}){
      showOverlays=overlays;showGizmo=transform;showWire=wire;
      if(!active)return;
      if(showWire)void prepareTopology(currentProject);
      overlaysGroup.visible=showOverlays;gizmoGroup.visible=showGizmo;
      if(!saving&&!gesture)gizmo.enabled=showGizmo;
      context.request();
    },
    syncCamera(){ if (active) gizmo.camera = context.getCamera(); },
    syncPivot(){if(active&&pivotMode==='cursor'&&!gesture&&!saving)updateSelection();},
    selectionOrigin(){
      if(!active||!object||mode==='edit'&&!selected.size)return null;
      return selectionCenter('median').applyQuaternion(worldAxes.clone().invert()).toArray();
    },
    toggleMode(){ if (active) this.setMode(mode === 'object' ? 'edit' : 'object'); },
    setMode(next){
      if (!active || gesture || saving || next === mode) return;
      mode = next;
      selected.clear();
      updateSelection();
      if (mode==='edit') void prepareTopology(currentProject);
    },
    setElement(next){
      if (!active || gesture || saving || mode !== 'edit' || next === element) return;
      element = next;
      selected.clear();
      updateSelection();
    },
    setTool(next){
      if (!active || gesture || saving) return;
      tool = next;
      gizmo.setMode(next);
      notify();
    },
    setOrientation(next){
      if (!['global','local'].includes(next) || gesture || saving) return false;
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
