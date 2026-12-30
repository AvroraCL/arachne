import {readTextureCatalogue,projectDocument} from './material-focus.mjs';
import {retainedSourceChannels,matchesOriginalPaint,needsSourceChannels} from './source-uv-channels.mjs';
import {instanceBatches} from './viewport-instances.mjs';
import {simulationPlayer} from './animation-simulation.mjs';
import {checkRenderedFrame} from './render-validation.mjs';
import {decalChart,projectorCutoff} from './chromove-decal-chart.mjs';
import {proxyBudget,underPressure} from './texture-resources.mjs';
import {bindResourceRenderer,onResourceBudgetChange} from './resource-budget.mjs';
import {materialPager} from './texture-pager.mjs';
import {materialToolSurfaces} from './material-components.mjs';
import {slotColorShape,slotCoverage,nextSlotDetail,readSlotDetail,flatSlotInfo,
  shareSlotDetails,slotGroups,detachSlotMaps,slotColorReserve,slotColorRecovery,shrinkSlotProxies} from './viewport-slot-detail.mjs';
import {proxySize,textureLayout} from './texture-layout.mjs';
import {paintSampler,paintSamplerKey,bindPaintSampler} from './paint-sampler.mjs';
import {bindOcclusionView,syncOcclusionView} from './paint-occlusion.mjs';
import {reduceMaterial} from './uv-selection-geometry.mjs';
import {manageWeights} from './skin-weights.mjs';
import {automaticWeights} from './character-rig.mjs';
import {bindingBounds,vertexBrush,attachBindings,bindMeshes} from './animation-skin.mjs';
import {wakeHistory} from './wake-history.mjs';
import {hullObjects} from './ocean.mjs';
import {createToonPass} from './toon-pass.mjs';
import {motionTools,aimPoint} from './animation-tools.mjs';
import {renderLightingDefaults} from './render-lighting.mjs';
import {createGpuPlayback} from './animation-gpu.mjs';
import {createMattePass} from './animation-matte.mjs';
import {animatedLights,drawPose,unpackCamera} from './animation-view.mjs';
import {materialImageSources} from './image-documents.mjs';
import {prepareMoveKernel} from './image-move-kernel.mjs';
import {createLiveView} from './paint-live-view.mjs';
import {channelSpecs,activePaintChannels} from './paint-channels.mjs';
import {renderChannel} from './paint-live-raster.mjs';
import {applyModelState} from './paint-model-state.mjs';
import {createNavigation} from './model-navigation.mjs';
import {viewportClock} from './viewport-clock.mjs';
import {createMeshShading} from './mesh-shading.mjs';
import {createViewportOverlap} from './viewport-overlap.mjs';
import {glassSurfaces} from './material-graph.mjs';
import {createViewportBounds,updateModelWorldBounds} from './model-edit-steps.mjs';
import {fitModelBoundsGeometry} from './uv-selection-geometry.mjs';
import {configureNavigation,setOrbitDistanceLimits,attachOrbitInput,useOrbitPivot,alignedCamera,projectionCamera,movedCamera} from './viewport-navigation.mjs';
import {compositeSurfaceMark,sameSurfaceMarkPixels,inspectSourceChannel,applySourceFactors,scalarInspectionComponent,installScalarInspection,createUnlitMaterial,updateLivePaintTextures,fillLivePaintTextures,patchLivePaintProxy,prepareLivePaintProxy,prepareLiveColor,importedMaterialInputs,glassMaterial,glassIndexTexture} from './viewport-materials.mjs';
import {layerIsVisible} from './paint-layer-tree.mjs';
import {touchingPaintBounds,installPaintContactFilter} from './viewport-uv-contact.mjs';
import {createViewportEnvironment} from './viewport-environment.mjs';
import {createSolidMaterial,createSolidOutline} from './viewport-solid.mjs';
import {createViewportSceneHelpers,sceneElementFrameBounds} from './viewport-scene-helpers.mjs';
import {createElementGizmo} from './viewport-element-gizmo.mjs';
import {sceneOptions} from './scene-options.mjs';
import {createObjectOutline} from './viewport-selection.mjs';
import {createViewportWireframe} from './viewport-wireframe.mjs';
import {createSceneCursor} from './viewport-cursor.mjs';
import {createAxisGizmo} from './viewport-gizmo.mjs';
import {createViewportPathTracer} from './viewport-path-tracer.mjs';
import {watchViewportColor} from './viewport-display-color.mjs';
import {watchViewportScale} from './viewport-display-scale.mjs';
import {createMipPreview,maxMipBytes} from './viewport-mipmaps.mjs';
import {createViewportAdapters,viewportChannels,channelMetadata} from './viewport-adapters.mjs';
import {drawComparedPreview} from './viewport-compare.mjs';
import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {createViewportModelLoader} from './viewport-model-loader.mjs';
import {vehicleTextureSources} from './vehicle-texture-source.mjs';

// This module displays registered UV color only; it never pretends the 2D board is already baked.
export function createViewport({host,viewportCache,axisRoot,onAxisAlign,onStatus=()=>{},onMaterials=()=>{},onSelect=()=>{},onRenderPreviewStatus=()=>{},onModelingPick,selectionCenter,animateAxes=false,localUI=false,previewOnly=false,onPreviewPick,clipRange=null,orbitLocked=false}){
  let manualClip=clipRange?.near>0&&Number.isFinite(clipRange.far)&&clipRange.far>clipRange.near?{near:clipRange.near,far:clipRange.far}:null;
  let perspectiveFov=38;
  function readViewSettings(){
    const aspect=host.clientWidth/Math.max(1,host.clientHeight);
    const fov=camera?.isPerspectiveCamera?camera.getEffectiveFOV():perspectiveFov;
    // Blender's free perspective view uses a 36 mm sensor, auto fit, and 2x view zoom.
    const lens=36/(Math.max(1,aspect)*Math.tan(THREE.MathUtils.degToRad(fov)/2));
    return {lens,near:manualClip?.near??camera?.near,far:manualClip?.far??camera?.far,manualClip,orbitLocked};
  }
  function setViewSetting(key,value){
    if(!camera)return;
    if(key==='orbitLock'){orbitLocked=value===true;controls.enableRotate=!orbitLocked;return;}
    if(key==='autoClip')manualClip=null;
    else if(key==='lens'){
      if(!Number.isFinite(value)||value<1||value>2500)throw Error('焦距范围为 1 至 2500 mm');
      if(!camera.isPerspectiveCamera)return;
      camera.zoom=1;camera.fov=perspectiveFov=THREE.MathUtils.radToDeg(2*Math.atan(36/(value*Math.max(1,camera.aspect))));
      camera.updateProjectionMatrix();
    }else{
      const range={near:camera.near,far:camera.far,...manualClip,[key]:value};
      if(!Number.isFinite(value)||range.near<=0||range.far<=range.near)throw Error('裁剪起始须大于零，并小于结束距离');
      manualClip=range;
    }
    updateDepthRange();request();
  }
  const modelKernel = prepareMoveKernel();
  let colorWatcher,displayColorPreference='auto';
  let contextLost=false,contextGeneration=0;
  let resizeObserver,stopWatchingScale,pixelRatio=1;let disposed=false,sceneCursor=null,cursorMark=null;
  let renderer,scene,camera,controls,model,previewModel,manifest,doc,sequence=0,active=false,frame=null,sceneChanged=true;
  let textureSources=new Map(),shaderInputs=new Map(),secondaryUvSlots=null;
  let meshNamesByNode=[];
  const meshName=id=>meshNamesByNode[id];
  const viewportSize=new THREE.Vector2();
  let viewWidth=0,viewHeight=0,bufferResize=null;
  let scalarTextures={},texture,maskPreview=null,textureOverride=null,textureSequence=0,wireframe=false,unlit=false,orthographic=false,solo=false,selected=null,pickedObject=null;
  let livePaint=null,interimPaint=null,paintFrame=null,axisMotion=null,liveUsageKey='';
  let inspectionMap=null,inspectionChannel='';
  let radius=1,center=new THREE.Vector3(),topUp=new THREE.Vector3(0,0,-1),frameCount=0;
 const modelBounds=new THREE.Box3(),depthForward=new THREE.Vector3();
 let worldBounds=null,boundsRoot=null;
 let objectOutline=null,showOverlays=true,outlineCount=0,displayMode=null,xray=false;
 const solidMaterial=createSolidMaterial(),solidFlatMaterial=createSolidMaterial(true);
 let solidOutline=null;
 let faceOrientation=false;
 // Diagnostic only: gl_FrontFacing follows winding, even on meshes without
 // normals. Never replace a material in the saved scene or exported GLB.
 const faceMaterial=new THREE.ShaderMaterial({
   side:THREE.DoubleSide,toneMapped:false,uniforms:{alpha:{value:1}},
   vertexShader:`varying vec3 vPosition;
     void main(){vec4 p=modelViewMatrix*vec4(position,1.);vPosition=p.xyz;gl_Position=projectionMatrix*p;}`,
   fragmentShader:`varying vec3 vPosition;
     uniform float alpha;
     void main(){
       vec3 n=normalize(cross(dFdx(vPosition),dFdy(vPosition)));
       float light=0.45+0.55*max(0.,dot(n,normalize(vec3(-0.35,0.6,1.))));
       vec3 faceColor=gl_FrontFacing?vec3(0.055,0.18,0.95):vec3(0.95,0.055,0.085);
       gl_FragColor=vec4(faceColor*light,alpha);
       #include <colorspace_fragment>
     }`
 });
 const wireDisplay=createViewportWireframe();
 let wireCreases=false,wireTopology=null;
 const displayArrays=new WeakMap(),flatDisplayArrays=new WeakMap();
 function setOutlineStatus(){
   const count=showOverlays?outlineCount:0;
   host.dataset.objectSelectionStyle=count?'silhouette':'none';host.dataset.outlinedObjects=String(count);
 }
 function syncEnvironment(){environment?.set({...displaySettings,grid:showOverlays&&displaySettings.grid});}
 function setOverlays(value){
   if(showOverlays===value)return;
   showOverlays=value;tools3D?.setOverlays(value);sceneHelpers?.setVisible(showOverlays);refreshSceneHelpers();setOutlineStatus();syncEnvironment();request();
 }
 let toonPass,animationLook,batches;
 function refreshBatches(root){
   batches?.dispose();
   batches=instanceBatches(root);
 }
 function drawMaterialScene(){
   if(doc?.paint.renderLighting?.world&&!unlit&&!inspectionChannel&&!maskPreview)environment.drawWorld(camera);
   else renderer.render(scene,camera);
 }
 function drawRealtime(){
   environment?.followHull(previewModel||model,trail);
   if(!animationLook?.enabled||!toonPass||(!sequenceActive&&(unlit||inspectionChannel||maskPreview))){
     if(batches&&!unlit&&!inspectionChannel&&!maskPreview)batches.draw(scene,drawMaterialScene,doc?.paint.renderLighting?.world?null:camera);
     else drawMaterialScene();
     return;
   }
   const focus=animationLook.focus||camera.position.distanceTo(controls.target);
   toonPass.draw(renderer,scene,camera,previewModel||model,pose,{...animationLook,focus,world:doc?.paint.renderLighting?.world});
 }
 function renderScene(){
   if(!unlit&&(displayMode==='wire'||(!displayMode&&wireframe))){
     wireDisplay.render(previewModel||model,{xray,creases:wireCreases,overlays:showOverlays,topology:wireTopology},
       ()=>environment.drawWireframe(xray,()=>renderer.render(scene,camera)));
     return;
   }
   const solid=!unlit&&displayMode==='solid';
   const orient=showOverlays&&faceOrientation&&!unlit&&!!previewModel&&(solid||displayMode==='material');
   if(!solid&&!orient){drawRealtime();return;}
   const saved=[];
   (previewModel||model)?.traverseVisible(object=>{
     if(!object.isMesh||object.userData.meshPaintPreview)return;
     const original=object.material;
     const noNormals=!object.geometry?.attributes?.normal;
     saved.push([object,original]);
     if(orient){object.material=faceMaterial;return;}
     if(Array.isArray(original)){
       const cache=noNormals?flatDisplayArrays:displayArrays;
       let slots=cache.get(original);
       if(!slots){slots=original.map(m=>noNormals||m?.flatShading?solidFlatMaterial:solidMaterial);cache.set(original,slots);}
       object.material=slots;
     }else object.material=noNormals||original?.flatShading?solidFlatMaterial:solidMaterial;
   });
   try{
     if(solid)environment.drawSolid(()=>{
       renderer.render(scene,camera);
       if(showOverlays&&!orient&&!xray&&saved.length){
         solidOutline??=createSolidOutline();
         solidOutline.render(renderer,previewModel||model,camera);
       }
     });
     else renderer.render(scene,camera);
   }finally{for(const [object,original] of saved)object.material=original;}
 }
 function drawOutline(){if(showOverlays)objectOutline?.render(camera);}

 let environment=null,sceneHelpers=null,elementGizmo=null,sceneHelperArgs=null,displaySettings=sceneOptions(),cameraSignature='',pathTracer=null;
 const lastView=new THREE.Matrix4(),lastProjection=new THREE.Matrix4();
 function notifyCamera(){
   // Slider drags and progressive samples usually reuse the entire pose.
   if(cameraSignature&&lastView.equals(camera.matrixWorld)&&lastProjection.equals(camera.projectionMatrix))return;
   lastView.copy(camera.matrixWorld);lastProjection.copy(camera.projectionMatrix);
   const data=lastView.elements.concat(lastProjection.elements).map(n=>n.toPrecision(12)).join(',');
   if(data===cameraSignature)return;
   cameraSignature=data;
   const projection=camera.isOrthographicCamera?'orthographic':'perspective';
   if(host.dataset.projection!==projection)host.dataset.projection=projection;
   host.dispatchEvent(new CustomEvent('viewport-camera'));
 }

  const materialState=new WeakMap(), contactMaterials=new WeakSet(),sourceChannels=new Set();
  const glassVariants=new Map(),glassMaps=new Map();
  let glass=new Map(),glassDraft=false;
  const markedMaps=new Map();
  let sourcePreview=null;
  const mipPreview=createMipPreview();
  let previewSplit;
  function resetAdapter(error){
    previewSplit=undefined;
    host.removeAttribute('data-trace-reference');
    delete host.dataset.previewBackend;
    if(!disposed)host.dispatchEvent(new CustomEvent('viewport-adapter-clear',{detail:error}));
  }
  const adapters=createViewportAdapters({request:()=>scheduleFrame(false),fallback:resetAdapter});
  function clearAdapter(){
    adapters.clear();
    resetAdapter();
  }
  const renderRaster=()=>renderer.render(scene,camera);
  function renderAdapter(){
    if(batches)batches.draw(scene,renderRaster,camera);
    else renderRaster();
  }
  function channelBindings(material){
    let source=materialState.get(material);
    if(!source&&glassVariants.size){
      for(const [base,variant] of glassVariants)if(variant===material){source=materialState.get(base);break;}
    }
    return viewportChannels(material,source);
  }
  const materials=new Map(),materialUsers=new Map(),loader=createViewportModelLoader(),gizmoState={instance:null};
  const state=(text,kind='info')=>onStatus(text,kind);
  function drawAxis(){
    const root=axisRoot??host.querySelector('.vp-axis');
    if(!root||!camera)return;
    gizmoState.instance??=createAxisGizmo({
      root,getCamera:()=>camera,frameAxis,isMoving:()=>!!axisMotion,
      beginOrbit(){
        if(orbitLocked)return;
        if(axisMotion)applyCamera(cameraState());
        useOrbitPivot(controls,selectionCenter);
        controls.update();
        controls.dispatchEvent({type:'start'});
      },
      orbit(dx,dy){
        if(orbitLocked)return;
        const pose=movedCamera(cameraState(),'orbitDrag',[dx,dy],host.clientHeight);
        camera.position.fromArray(pose.eye);
        controls.update();
      },
      endOrbit(){controls.dispatchEvent({type:'end'});}
    });
    gizmoState.instance.draw();
  }
  function updateViewLabel(){
    if(!camera||!controls)return;
    let label=host.querySelector('.studio-view-label');
    if(!label){
      label=document.createElement('div');
      label.className='studio-view-label';host.append(label);
    }
    let view='user',text='用户';
    if(sceneHelperArgs?.inCameraView){view='camera';text='相机视图';}
    else if(!axisMotion){
      const direction=camera.position.clone().sub(controls.target).normalize();
      if(direction.y>.9999){view='top';text='顶视';}
      else if(direction.y<-.9999){view='bottom';text='底视';}
      else if(direction.dot(topUp)>.9999){view='front';text='前视';}
      else if(direction.dot(topUp)<-.9999){view='back';text='后视';}
      else if(direction.x>.9999){view='side';text='右视';}
      else if(direction.x<-.9999){view='left';text='左视';}
    }
    if(host.dataset.cameraView!==view)host.dataset.cameraView=view;
    const projection=camera.isOrthographicCamera?'orthographic':'perspective';
    if(host.dataset.projection!==projection)host.dataset.projection=projection;
    const title=text+' '+(camera.isOrthographicCamera?'正交':'透视')+(selected?'　'+selected:'');
    if(label.textContent!==title)label.textContent=title;
    (localUI?host:document).querySelectorAll('[data-camera]').forEach(button=>{
      const pressed=String(button.dataset.camera===view);
      if(button.getAttribute('aria-pressed')!==pressed)button.setAttribute('aria-pressed',pressed);
    });
  }
  function clearRenderedPaint(){
    delete host.dataset.renderedPaintRevision;
    delete host.dataset.renderedPaintResolution;
    delete host.dataset.renderedPaintDraft;
  }
  function drawTracedGrid(){
    if(!showOverlays||!displaySettings.grid)return;
    const colorWrite=new Map();
    const background=scene.background,autoClear=renderer.autoClear;
    (previewModel||model)?.traverseVisible(object=>{
      if(!object.isMesh)return;
      for(const material of [object.material].flat())if(!colorWrite.has(material)){
        colorWrite.set(material,material.colorWrite);material.colorWrite=false;
      }
    });
    scene.background=null;renderer.autoClear=false;
    try{
      renderer.clearDepth();
      environment.drawRenderOverlays(()=>renderer.render(scene,camera));
    }finally{
      for(const [material,enabled] of colorWrite)material.colorWrite=enabled;
      scene.background=background;renderer.autoClear=autoClear;
    }
  }
  function includedInRender(node,overrides=doc?.paint?.renderVisibility){
    const source=node.userData.original||node,name=source.userData.modelingLabel||source.name;
    return (Object.hasOwn(overrides||{},name)?overrides[name]:manifest?.metadata?.render_visibility?.[name])!==false;
  }
  function pickVisible(node,root,checkRender=pathTracer?.enabled(),overrides=doc?.paint?.renderVisibility){
    for(;node;node=node.parent){
      if(!node.visible||checkRender&&!includedInRender(node,overrides))return false;
      if(node===root)break;
    }
    return true;
  }
  const shading=createMeshShading(),navigation=createNavigation(()=>scheduleFrame(false));
  const overlap=createViewportOverlap(()=>scheduleFrame(false),detail=>host.dispatchEvent(new CustomEvent('viewport-overlap',{detail})));
  let pose=null,animationPaint=null,savedPaint=null;
  let tools3D,sequenceActive=false,playingMotion=false,renderOptions,priorCamera;
  function animationTools(spec){
    if(!spec||!renderer||!camera||disposed){
      tools3D?.sync(null);return;
    }
    if(!tools3D&&(spec.tool||spec.trail||['bone','ik'].includes(spec.current.kind)))tools3D=motionTools({scene,canvas:renderer.domElement,getCamera:()=>camera,navigate:on=>{controls.enabled=on;},request});
    tools3D?.setOverlays(showOverlays);
    tools3D?.sync(spec,previewModel||model,modelBounds);
  }
  let worldSeconds=0,trail=null,simulationSettings;
  const simulation=simulationPlayer(host,request);
  function prepareSimulation(clip){
    simulationSettings=clip?.simulation;
    if(!simulationSettings){simulation.clear();return;}
    const root=previewModel||model;
    if(!root||host.dataset.state!=='ready')return;
    const ready=simulation.prepare(root,scene,simulationSettings,node=>pickVisible(node,root,false));
    simulation.setTime(worldSeconds);
    return ready;
  }
  function animationFrame(next,playing=false,clip,frame=clip?.start){
    worldSeconds=clip?(frame-clip.start)/clip.fps:0;
    prepareSimulation(clip);
    trail=wakeHistory(doc?.paint.renderLighting?.world?.ocean,previewModel||model,modelBounds,clip,frame);
    environment?.setWorldTime(worldSeconds);
    animationLook=clip?.toon;
    next=attachBindings(next,clip);
    // Keep fast pause/resume, but return GPU memory after playback stops.
    if(playingMotion!==playing){
      clearTimeout(releaseTimer);
      if(!playing&&gpuPlayback)releaseTimer=setTimeout(releasePlayback,8000);
    }
    playingMotion=playing;
    pose=next;
    if(disposed||!renderer||!camera)return;
    const shot=pose?.find(p=>p.kind==='camera');
    if(!shot&&priorCamera){
      applyCamera(priorCamera);priorCamera=null;
    }
    if(shot){
      priorCamera??=cameraState();
      const c=unpackCamera(shot.values);
      if(shot.aim&&model){
        const p=aimPoint(previewModel||model,modelBounds,pose,shot.aim);
        if(p&&p.distanceToSquared(new THREE.Vector3().fromArray(c.eye))>1e-10)c.target=p.toArray();
      }
      if(Boolean(camera.isOrthographicCamera)!==Boolean(shot.values[11]))applyCamera(c);
      axisMotion=null;
      camera.position.fromArray(c.eye);camera.up.fromArray(c.up).normalize();
      controls.target.fromArray(c.target);camera.zoom=1;
      setOrbitDistanceLimits(controls,radius);
      perspectiveFov=camera.fov=c.fov;camera.userData.half=c.orthoHeight/2;
      camera.lookAt(controls.target);camera.updateMatrixWorld(true);syncProjection();
    }
    environment?.setCustomLighting(animatedLights(sceneHelperArgs?.lighting||doc?.paint.renderLighting,pose));
    request();
  }
  function setAnimationPaint(pixels,size){
    if(disposed)return;
    if(pixels){
      animationPaint=true;applyLivePaint(pixels,size,null,{revision:doc.revision,draft:true});
    }else if(animationPaint){
      animationPaint=false;
      if(savedPaint)applyLivePaint(...savedPaint);
      else applyLivePaint(null);
    }
  }
  // Only enter and leave the export drawing buffer once, even on cancel.
  function beginAnimationExport(width,height,options,cancelled){
    if(!model||host.dataset.state!=='ready'||sequenceActive)throw Error('请等待模型载入');
    const generation=contextGeneration;
    function checkContext(){
      if(contextLost||contextGeneration!==generation||renderer.getContext().isContextLost())throw Error('图形设备连接中断，请重新导出');
    }
    checkContext();
    if(options.neural){
      if(!options.trace||!options.oidn||!options.guides||!options.temporal||options.transparent||options.resume||
          (options.blur??1)!==1||(options.upscale||'native')!=='native')throw Error('神经重建需要连续、不透明的原生路径追踪和 OIDN 细节通道');
      if(options.neural.water&&!doc.paint.renderLighting?.world?.ocean)throw Error('工程未启用海面，请取消海面重建');
      const unknown=options.neural.materials.find(name=>!materials.has(name));
      if(unknown)throw Error('未找到材质「'+unknown+'」，可选材质 '+Array.from(materials.keys()).slice(0,32).join('、'));
    }
    const original=renderer.getSize(new THREE.Vector2()),ratio=renderer.getPixelRatio();
    const overlays=showOverlays,root=previewModel||model,background=scene.background;
    const tracer=options.trace?createViewportPathTracer({renderer,host:document.createElement('div'),request(){},onStatus(){}}):null;
    const matte=options.matte?createMattePass(renderer,width,height):null;
    const hidden=[],hide=o=>{if(o.visible){hidden.push(o);o.visible=false;}};
    let ready=false,pagesReady=false,sceneKey,lightKey,sequenceDepth,backdrop;
    function close(){
      sequenceActive=false;
      matte?.dispose();tracer?.dispose();
      if(disposed)return;
      pager.setExporting(false);
      for(const o of hidden)o.visible=true;
      scene.background=background;
      renderer.setDrawingBufferSize(original.x,original.y,ratio);syncProjection();
      setOverlays(overlays);sceneHelpers?.setSuppressed(false);refreshSceneHelpers();request();
    }
    sequenceActive=true;
    try{
      pager.setExporting(true);
      restoreTextureDetail();
      renderer.setDrawingBufferSize(width,height,1);
      setOverlays(false);sceneHelpers?.setSuppressed(true);
      for(const o of scene.children)if(o.userData.modelingDecorations||o.userData.isSceneHelper)hide(o);
      root.traverseVisible(o=>{if(!includedInRender(o))hide(o);});
    }catch(e){close();throw e;}
    return {close,finishMatte:()=>{checkContext();return matte.finish();},neuralReport:()=>tracer?.neuralReport(),textureSampling:()=>tracer?.textureSampling(),async draw(canvas,samples=options.samples,reset=false,poseIndex=0,poseCount=1){
      if(disposed||root!==(previewModel||model)||cancelled())throw Error('已停止导出');
      checkContext();
      // Resume may skip the entire frame range. Only wait on the first
      // uncached draw, before either renderer builds a material snapshot.
      if(!pagesReady){
        await pager.ready(()=>cancelled()||root!==(previewModel||model));
        checkContext();pagesReady=true;
      }
      if(tracer&&!ready){await tracer.prepareSequence(options);ready=true;}
      syncProjection(width,height);
      const project={seconds:worldSeconds,trail,lighting:animatedLights(doc.paint.renderLighting||renderLightingDefaults,pose),
        appearance:doc.paint.renderAppearance,transparent:options.transparent,optics:doc.paint.renderOptics,focusTarget:controls.target.toArray()};
      // IK targets have already been resolved to bone matrices. Light-only
      // frames can update GPU uniforms without traversing or reskinning the model.
      if(matte){
        drawPose(root,materials,modelBounds,pose,()=>{
          updateDepthRange(poseDepth());
          matte.draw(root,camera,project,poseIndex,poseCount);
        });
        return;
      }
      const nextKey=tracer&&(simulationSettings?worldSeconds+'|':'')+JSON.stringify(pose?.filter(t=>!['camera','light','ik'].includes(t.kind))||[]);
      const lights=tracer&&JSON.stringify(project.lighting.lights);
      if(tracer&&sceneKey===nextKey){
        updateDepthRange(sequenceDepth);
        if(lights!==lightKey)tracer.sequenceLights(camera,project,modelBounds,displaySettings);
        else tracer.sequenceCamera(camera,project);
      }else{
        drawPose(root,materials,modelBounds,pose,()=>{
          sequenceDepth=poseDepth();
          updateDepthRange(sequenceDepth);
          return shading.draw(root,doc.paint.objectShading,()=>{
            if(tracer)tracer.sequenceScene(root,camera,modelBounds,displaySettings,project,renderOptions?.restrictions);
            else if(options.transparent)environment.drawTransparent(drawRealtime);
            else drawRealtime();
          });
        });
        sceneKey=nextKey;
      }
      lightKey=lights;
      if(tracer)await tracer.sequenceRender({...options,samples},cancelled,reset);
      checkContext();
      checkRenderedFrame(renderer);
      const ctx=canvas.getContext('2d'),settings=environment.get();
      if(!options.transparent&&!tracer&&settings.background==='gradient'){
        // Freeze the canvas gradient once. Browser gradient dithering can
        // otherwise depend on the number of frames drawn before a resume.
        if(!backdrop){
          const ramp=ctx.createLinearGradient(0,0,0,height);
          ramp.addColorStop(0,settings.backgroundTop);ramp.addColorStop(1,settings.backgroundColor);
          ctx.fillStyle=ramp;ctx.fillRect(0,0,width,height);
          backdrop=ctx.getImageData(0,0,width,height);
        }else ctx.putImageData(backdrop,0,0);
      }else ctx.clearRect(0,0,width,height);
      ctx.drawImage(renderer.domElement,0,0);
    }};
  }
  let vertexOverlay,gpuPlayback,releaseTimer;
  function releasePlayback(){
    clearTimeout(releaseTimer);
    gpuPlayback?.dispose();gpuPlayback=null;
  }
  function overlay(next){vertexOverlay=next;request();}
  function renderOverlay(){
    const saved=[];
    try{
      for(const [mesh,color] of vertexOverlay.attributes){
        const g=mesh.geometry;
        saved.push([mesh,mesh.material,g,g.attributes.color]);
        g.setAttribute('color',color);mesh.material=vertexOverlay.material;
      }
      renderer.render(scene,camera);
    }finally{
      for(const [mesh,material,g,color] of saved){
        mesh.material=material;
        if(color)g.setAttribute('color',color);else g.deleteAttribute('color');
      }
    }
  }
  function renderObserved(scanScene=true,interactive=false){
    if(contextLost)throw Error('等待图形设备恢复');
    const draw=previewModel?.userData.drawModifiers;
    const render=()=>renderGeometry(scanScene,interactive);
    const frame=interactive&&!overlap.active&&previewModel?.userData.navigateSurface&&!sequenceActive&&!pose?.length&&
      !pathTracer?.enabled()&&!vertexOverlay&&displayMode!=='wire'&&(displayMode||!wireframe)
      ?()=>navigation.draw(previewModel,render):render;
    return draw&&!sequenceActive?draw(frame):frame();
  }
  function renderGeometry(scanScene,interactive){
    const wire=!pathTracer?.enabled()&&(displayMode==='wire'||(!displayMode&&wireframe));
    const settings=vertexOverlay||wire?undefined:doc?.paint?.objectShading;
    const gpu=playingMotion&&!vertexOverlay&&!wire&&!sequenceActive&&pose?.some(p=>p.binding)
      ?gpuPlayback??=createGpuPlayback(renderer):undefined;
    return drawPose(previewModel||model,materials,modelBounds,pose,()=>{
      const count=String(gpu?.count??0);
      if(host.dataset.gpuMeshes!==count)host.dataset.gpuMeshes=count;
      const depth=poseDepth();
      if(depth)updateDepthRange(depth);
      if(vertexOverlay)return renderOverlay();
      if(wire)return renderShadedScene(scanScene);
      const root=previewModel||model;
      return shading.draw(root,settings,()=>{
        if(interactive&&displayMode==='adapter'&&adapters.ready&&root&&!sequenceActive&&!unlit&&
          !maskPreview&&!inspectionChannel&&(!pathTracer?.enabled()||Number.isFinite(previewSplit))){
          const {width,height}=renderer.domElement;
          const trace=!!pathTracer?.enabled();
          let traced=false;
          const reference=trace?()=>{traced=renderShadedScene(scanScene,true);}:drawRealtime;
          if(drawComparedPreview(renderer,previewSplit,reference,()=>adapters.draw({
            scene,root,camera,width,height,render:renderAdapter,
            revision:doc?.revision,project:doc?.id,channels:channelBindings}),trace)){
            host.toggleAttribute('data-trace-reference',traced);
            if(host.dataset.previewBackend!==adapters.id)host.dataset.previewBackend=adapters.id;
            drawOutline();return;
          }
        }
        // Apply temporary colors after subdivision so geometry and UVs match material mode.
        if(interactive&&displayMode==='mipmap'&&mipPreview.active&&!sequenceActive&&!unlit){
          mipPreview.draw(root,()=>renderer.render(scene,camera));
          drawOutline();return;
        }
        // Only the interactive viewport sees the diagnostic meshes and depth bias.
        if(interactive&&overlap.active&&!sequenceActive&&!playingMotion&&!pathTracer?.enabled()&&!unlit&&!xray&&
          (displayMode==='solid'||displayMode==='material')){
          return overlap.draw(root,scene,()=>renderShadedScene(scanScene));
        }
        return renderShadedScene(scanScene);
      });
    },settings,gpu);
  }
  function renderShadedScene(scanScene,comparison=false){
    if(!pathTracer?.enabled()||playingMotion){renderScene();if(!comparison)drawOutline();return false;}
    const root=previewModel||model,hidden=[];
    if(doc?.paint?.renderVisibility||manifest?.metadata?.render_visibility)root?.traverseVisible(object=>{
      if(!includedInRender(object)){object.visible=false;hidden.push(object);}
    });
    try{
      const traced=pathTracer.render(root,camera,modelBounds,displaySettings,scene.children.filter(object=>object.isDirectionalLight),scanScene,!!axisMotion,!manualClip,
        pose?.some(o=>o.kind==='light')?animatedLights(doc.paint.renderLighting,pose):null,worldSeconds,trail);
      const paused=pathTracer.state().phase==='paused';
      if(!traced||comparison&&paused)renderScene();
      else if(paused)return false;
      else drawTracedGrid();
      if(!comparison)drawOutline();
      return traced&&!paused;
    }finally{for(const object of hidden)object.visible=true;}
  }
  let excludedObjects=new Set();
  let slotView=null,slotRoot=null;
  const slotMasks=new WeakMap();
  function setTextureView(next){
    const root=previewModel||model;
    if(slotView===next&&slotRoot===root)return;
    slotView=next;slotRoot=root;
    root?.traverse(mesh=>{
      if(!mesh.isMesh)return;
      const source=mesh.userData.original??mesh;
      const slots=source.userData.viewportOriginalMaterials??[source.material].flat();
      // The GLB loader creates a mesh for each material primitive. Filtering
      // its camera layers preserves differently textured descendants.
      const hide=next&&slots.length&&slots.every(material=>{
        const name=material.userData.sourceMaterial||material.name;
        return next.hidden.has(name);
      });
      if(hide&&!slotMasks.has(mesh)){slotMasks.set(mesh,mesh.layers.mask);mesh.layers.disableAll();}
      else if(!hide&&slotMasks.has(mesh)){mesh.layers.mask=slotMasks.get(mesh);slotMasks.delete(mesh);}
    });
    request();
  }
  function applyExcludedObjects(){
    if(!model)return;
    model.traverse(node=>{
      if(!node.isMesh)return;
      let excluded=false;
      for(let cursor=node;cursor&&cursor!==model;cursor=cursor.parent){
        const label=cursor.userData?.modelingLabel||cursor.name;
        if(label&&excludedObjects.has(label)){excluded=true;break;}
      }
      if(node.userData.baseVisible===undefined)node.userData.baseVisible=node.visible;
      node.visible=excluded?false:node.userData.baseVisible;
    });
    request();
  }
  function setExcludedObjects(names=[]){
    const next=new Set(names);
    if(next.size===excludedObjects.size&&[...next].every(v=>excludedObjects.has(v)))return;
    excludedObjects=next;
    applyExcludedObjects();
  }
  let warmTimer,warmIdle,warmedModel;
  function cancelWarm(){
    clearTimeout(warmTimer);warmTimer=null;
    if(warmIdle!=null)globalThis.cancelIdleCallback?.(warmIdle);
    warmIdle=null;
  }
  function ensureTracer(){
    return pathTracer??=createViewportPathTracer({renderer,host,request,accumulate:()=>scheduleFrame(false),onStatus:onRenderPreviewStatus});
  }
  function tryWarm(){
    warmIdle=null;
    if(!renderOptions?.warm||renderOptions.enabled||!active||!renderer||!model||!camera||
      disposed||contextLost||sequenceActive||playingMotion||navigation.interacting()||
      document.hidden||underPressure()||warmedModel===model)return;
    warmedModel=model;
    void ensureTracer().prewarm(model,camera,displaySettings,renderOptions.project);
  }
  function setRenderPreview(options,retry){
    if(renderOptions?.enabled&&!options.enabled&&options.warm&&active&&!contextLost){
      // Let rapid comparisons reuse the already resident full-size PBR maps.
      // Pending proxy work is still cancelled by edits, disposal and re-entry.
      holdDetailUntil=performance.now()+5000;
    }
    renderOptions=options;
    if(contextLost)return;
    if(options.enabled||!options.warm)cancelWarm();
    if(options.enabled&&renderer){warmedModel=model;ensureTracer();}
    else if(options.warm&&model&&warmedModel!==model&&warmTimer==null&&warmIdle==null){
      warmTimer=setTimeout(()=>{
        warmTimer=null;
        if(globalThis.requestIdleCallback)warmIdle=requestIdleCallback(tryWarm);
        else tryWarm();
      },1200);
    }
    pathTracer?.setOptions(options,retry);
    if(options.enabled)restoreTextureDetail();
    else if(!options.warm||underPressure())pathTracer?.discardCache();
  }
  function request(){scheduleFrame(true);}
  function scheduleFrame(scanScene){
    sceneChanged||=scanScene;
    if(contextLost||sequenceActive||!renderer||frame!==null||!active)return;
    const interactive=(navigation.interacting()||!!axisMotion)&&!playingMotion&&!pathTracer?.enabled();
    frame=viewportClock.request(renderFrame,interactive);
  }
  let observedMaterial=null;
  function reportMaterialFrame(text){
    const observation=observedMaterial;observedMaterial=null;observation?.update(text);
  }
  function observeMaterialFrame(receipt,update){
    observedMaterial={...receipt,update};request();
  }
  let applyingShot=false;
  function renderFrame(now,settleBuffer=false){
    frame=null;
    if(contextLost||sequenceActive||!active)return;
    const width=host.clientWidth,height=host.clientHeight;
    if(width<2||height<2)return;
    resizeViewport(width,height,settleBuffer);
    if(axisMotion)advanceAxisMotion(now);
    else{
      // A camera track updates OrbitControls inside the current draw. Its
      // change notification must not enqueue the same pose a second time.
      applyingShot=playingMotion&&!!priorCamera;
      try{controls.update();}finally{applyingShot=false;}
    }
    updateDepthRange();notifyCamera();updateTextureDemand(height);
    sceneHelpers?.prepareFrame(camera,width,height);
    const rescan=sceneChanged;sceneChanged=false;
    renderObserved(rescan,true);
    if(observedMaterial){
      const {project,slot,revision}=observedMaterial;
      const entry=slotTextures.get(slot),primary=slot===doc?.source.material;
      if(doc?.id!==project||doc.revision>revision||!model||['solid','wire'].includes(displayMode)||unlit||inspectionChannel||maskPreview||host.dataset.materialInspection||pathTracer?.enabled()){
        reportMaterialFrame('');
      }else if(primary?paintFrame?.revision===revision&&!paintFrame.draft:entry?.revision===revision){
        reportMaterialFrame('材质视口已更新');
      }
    }
    if(livePaint&&paintFrame){
      host.dataset.renderedPaintRevision=String(paintFrame.revision??'');
      host.dataset.renderedPaintResolution=String(paintFrame.size);
      host.dataset.renderedPaintDraft=String(paintFrame.draft);
    }else clearRenderedPaint();
    drawAxis();updateSceneCursor();updateViewLabel();
    renderer.domElement.dataset.frames=String(++frameCount);
    if(axisMotion)scheduleFrame(false);
  }
  function bufferNeedsResize(width,height){
    const current=renderer.getSize(viewportSize);
    return current.x!==width||current.y!==height||renderer.getPixelRatio()!==pixelRatio;
  }
  function syncProjection(width=host.clientWidth,height=host.clientHeight){
    if(width<2||height<2)return;
    const aspect=width/height;
    if(camera.isPerspectiveCamera)camera.aspect=aspect;
    else{const half=camera.userData.half||radius;camera.left=-half*aspect;camera.right=half*aspect;camera.top=half;camera.bottom=-half;}
    camera.updateProjectionMatrix();
  }
  function syncDrawingBuffer(width,height){
    if(!bufferNeedsResize(width,height))return;
    renderer.setDrawingBufferSize(width,height,pixelRatio);
    host.dataset.pixelRatio=String(pixelRatio);
    syncProjection(width,height);
  }
  function resizeViewport(width,height,settleBuffer){
    const initial=viewWidth===0;
    const changed=width!==viewWidth||height!==viewHeight;
    if(changed){
      viewWidth=width;viewHeight=height;
      syncProjection(width,height);
      clearTimeout(bufferResize);bufferResize=null;
    }
    if(initial||renderer.getPixelRatio()!==pixelRatio||settleBuffer&&!changed){
      syncDrawingBuffer(width,height);
    }else if(bufferResize===null&&bufferNeedsResize(width,height)){
      // Reproject at the current panel aspect using the existing framebuffer.
      // Reallocate once the dimensions settle, then draw before presenting it.
      bufferResize=setTimeout(()=>{
        bufferResize=null;
        drawResizedFrame(true);
      },90);
    }
  }
  function flushPlayback(){
    if(playingMotion&&frame!==null&&active&&!sequenceActive&&!disposed)drawResizedFrame();
  }
  function drawResizedFrame(settleBuffer=false){
    if(frame!==null)viewportClock.cancel(frame);
    renderFrame(performance.now(),settleBuffer);
  }
  function onResize(){
    if(!active)return;
    const width=host.clientWidth,height=host.clientHeight;
    if(width<2||height<2||(width===viewWidth&&height===viewHeight))return;
    // ResizeObserver can run after the animation callback. Update the projection
    // before the browser presents the canvas at the new CSS size.
    drawResizedFrame();
  }
  function bindControls(target=center){controls?.dispose();controls=new OrbitControls(camera,renderer.domElement);configureNavigation(controls);controls.enableRotate=!orbitLocked;controls.dampingFactor=.08;controls.target.copy(target);setOrbitDistanceLimits(controls,radius);controls.addEventListener('change',()=>{if(!applyingShot)scheduleFrame(false);});controls.addEventListener('start',()=>navigation.start());controls.addEventListener('end',()=>navigation.end());controls.addEventListener('start',()=>host.dispatchEvent(new CustomEvent('viewport-interaction',{detail:{active:true}})));controls.addEventListener('end',()=>host.dispatchEvent(new CustomEvent('viewport-interaction',{detail:{active:false}})));controls.update();}
  function init(){if(renderer)return;renderer=new THREE.WebGLRenderer({antialias:true,alpha:true});
    host.dataset.gpuBackend=bindResourceRenderer(renderer);
    colorWatcher=watchViewportColor(renderer,displayColorPreference,space=>{
      host.dataset.displayColorSpace=space;
      host.dispatchEvent(new Event('viewport-display-color'));
      scheduleFrame(false);
    });renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1;renderer.domElement.tabIndex=0;renderer.domElement.setAttribute('aria-label','三维模型视口，中键旋转，Shift中键平移，滚轮缩放，F 聚焦选择');host.append(renderer.domElement);scene=new THREE.Scene();objectOutline=createObjectOutline({renderer,scene});scene.add(new THREE.HemisphereLight(0xffffff,0x444444,2));for(const [pos,power] of [[[4,6,3],2.8],[[-3,2,-4],1.2]]){const light=new THREE.DirectionalLight(0xffffff,power);light.position.set(...pos);scene.add(light);}environment=createViewportEnvironment({renderer,scene,host,bounds:modelBounds,request,getTarget:()=>controls?.target});sceneHelpers=createViewportSceneHelpers(scene);sceneHelpers.setVisible(showOverlays);elementGizmo=createElementGizmo({scene,domElement:renderer.domElement,getCamera:()=>camera,setNavigation:enabled=>{if(controls)controls.enabled=enabled;},request,onLivePreview:(spec,draft)=>{
  if(!sceneHelperArgs)return;
  if(spec.kind==='light'&&sceneHelperArgs.lighting?.preset==='custom'){
    const lighting={...sceneHelperArgs.lighting,lights:sceneHelperArgs.lighting.lights.map(l=>l.id===spec.id?{...l,position:draft.position}:l)};
    environment?.setCustomLighting(lighting);
    sceneHelpers?.update({...sceneHelperArgs,lighting,currentCamera:cameraState(),bounds:modelBounds,aspect:sceneHelperArgs.aspect||(host.clientWidth/Math.max(host.clientHeight,1))});
  }else if(spec.kind==='camera'&&draft.camera){
    const renderCamera=spec.id==='main'?draft.camera:sceneHelperArgs.renderCamera;
    const bookmarks=(sceneHelperArgs.bookmarks||[]).map(b=>b.id===spec.id?{...b,camera:draft.camera}:b);
    sceneHelpers?.update({...sceneHelperArgs,renderCamera,bookmarks,currentCamera:cameraState(),bounds:modelBounds,aspect:sceneHelperArgs.aspect||(host.clientWidth/Math.max(host.clientHeight,1))});
  }
},onCommit:(spec,data)=>{sceneHelperArgs?.onCommitElementTransform?.(spec,data);}});syncEnvironment();camera=new THREE.PerspectiveCamera(38,1,.001,100000);camera.position.set(2,1.5,2);bindControls();resizeObserver=new ResizeObserver(onResize);resizeObserver.observe(host);stopWatchingScale=watchViewportScale(window,next=>{pixelRatio=next;scheduleFrame(false);});attachOrbitInput(renderer.domElement,()=>controls,selectionCenter,e=>model&&pickModel(e,model)?.point);
    let down;
    renderer.domElement.addEventListener('pointerdown',e=>{
      down=e.button===0&&!e.altKey?{x:e.clientX,y:e.clientY,id:e.pointerId,uuid:model?.uuid}:null;
    });
    renderer.domElement.addEventListener('pointercancel',()=>{down=null;});
    renderer.domElement.addEventListener('pointerup',e=>{
      const start=down;down=null;
      if(!model||start?.uuid!==model.uuid||start.id!==e.pointerId||Math.hypot(e.clientX-start.x,e.clientY-start.y)>4)return;
      if(previewOnly){
        if(host.dataset.state==='ready')onPreviewPick?.(pickModel(e,model)?.object);
      }else if(!onModelingPick?.(e))selectMaterialAt(e);
    });
    renderer.domElement.addEventListener('webglcontextlost',e=>{
      if(disposed)return;
      e.preventDefault();
      contextLost=true;contextGeneration++;
      if(frame!==null){viewportClock.cancel(frame);frame=null;}
      clearTimeout(bufferResize);bufferResize=null;
      reportMaterialFrame('');
      clearAdapter();
      pathTracer?.setOptions({enabled:false});
      pathTracer?.dispose();pathTracer=null;
      state('图形设备连接中断，等待视口恢复','error');
    });
    renderer.domElement.addEventListener('webglcontextrestored',()=>{
      if(disposed||!contextLost)return;
      // Three has recreated its context. Rebuild derived GPU data without
      // loading a new scene or discarding the current camera and paint.
      try{
        host.dataset.gpuBackend=bindResourceRenderer(renderer);
        colorWatcher.setPreference(displayColorPreference);
        environment.restore();
        contextLost=false;
        if(renderOptions?.enabled)setRenderPreview(renderOptions,true);
        if(host.dataset.state==='ready'){
          state('三维视口已恢复','restored');
          textureStatus();
        }
        request();
      }catch(error){
        state('视口恢复失败，请重新打开视口。'+error.message,'error');
      }
    });syncProjection();request();}
  function selectMaterialAt(event) {
    if(!manifest||host.dataset.state!=='ready')return;
    const hit = pickModel(event, model);
    const node=modelingOwner(hit?.object);
    const material = hit && (Array.isArray(hit.object.material)
      ? hit.object.material[hit.face.materialIndex] : hit.object.material);
    select(material ? material.userData.sourceMaterial || material.name : null,node?.userData.modelingLabel||hit?.object.name,node?.userData.modelingObject);
    onSelect(selected);
  }
  function modelingOwner(node){
    while(node&&node.userData.modelingObject===undefined)node=node.parent;
    return node;
  }
  function pickSceneHelper(event){
    if(!showOverlays||!sceneHelpers||!renderer||!camera)return null;
    const rect=renderer.domElement.getBoundingClientRect();
    return sceneHelpers.pickAtScreen(event.clientX,event.clientY,rect,camera);
  }
  function hoverSceneHelper(event){
    const hit=event?pickSceneHelper(event):null;
    if(sceneHelpers?.setHovered(hit))request();
    renderer?.domElement.toggleAttribute('data-scene-helper-hover',!!hit);
    return hit;
  }
  function refreshSceneHelpers(){
    if(!sceneHelpers||!sceneHelperArgs||!camera)return;
    const aspect=sceneHelperArgs.aspect||(host.clientWidth/Math.max(host.clientHeight,1));
    // Local view only isolates the overlay and picking in this viewport.
    // Keep lighting and the saved camera available for previews and output.
    const visible=showOverlays&&!sceneHelperArgs.localView;
    sceneHelpers.setVisible(visible);
    const changed=sceneHelpers.update({
      lighting:sceneHelperArgs.lighting,
      renderCamera:sceneHelperArgs.renderCamera,
      bookmarks:sceneHelperArgs.bookmarks,
      activeBookmarkId:sceneHelperArgs.activeBookmarkId,
      activeElement:sceneHelperArgs.activeElement,
      inCameraView:sceneHelperArgs.inCameraView,
      currentCamera:cameraState(),
      bounds:modelBounds,
      aspect
    });
    elementGizmo?.sync({
      visible:visible&&sceneHelperArgs.showGizmo!==false,
      mode:sceneHelperArgs.gizmoMode||'translate',
      activeElement:sceneHelperArgs.activeElement,
      lighting:sceneHelperArgs.lighting,
      renderCamera:sceneHelperArgs.renderCamera,
      bookmarks:sceneHelperArgs.bookmarks,
      bounds:modelBounds,
      inCameraView:sceneHelperArgs.inCameraView
    });
    if(changed)request();
  }
  function syncSceneHelpers(args){
    const frameChanged=!!args?.inCameraView!==!!sceneHelperArgs?.inCameraView;
    sceneHelperArgs=args||null;
    if(frameChanged)updateViewLabel();
    if(!args)return;
    environment?.setCustomLighting(animatedLights(args.lighting,pose));
    refreshSceneHelpers();
  }
  function pickModel(event, root) {
    const rect = renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      (event.clientX - rect.left) / rect.width * 2 - 1,
      1 - (event.clientY - rect.top) / rect.height * 2
    );
    const ray = new THREE.Raycaster();
    ray.setFromCamera(pointer, camera);
    return ray.intersectObject(root, true).find(hit=>pickVisible(hit.object,root));
  }
  function measureModelBounds(root,changed){
    if(root!==boundsRoot){
      const next=createViewportBounds(root,modelBounds);
      worldBounds?.dispose();
      worldBounds=next;
      boundsRoot=root;
      changed=undefined;
    }
    worldBounds.update(changed);
  }
  function updateModelBounds(changed) {
    if (!model) return;
    measureModelBounds(previewModel || model,changed);
    request();
  }
  function showModelingPreview(preview,topology=null) {
    wireDisplay.clear();wireTopology=topology;
    if(previewModel!==preview)navigation.dispose();
    previewModel?.removeFromParent();
    previewModel = preview;
    refreshBatches(preview||model);
    model.visible = !preview;
    if (preview) scene.add(preview);
    else applyModelState(model,doc.modeling);
    updateModelBounds();
  }
  function inspectMaterial(material,includePending=false){
    const name=material.userData.sourceMaterial||material.name,base=materialState.get(material);
    if(!manifest||!base)return null;
    if(name===doc.source.material&&!(includePending&&doc.pendingTextureSet))return {name,painted:true};
    if(!material.isMeshStandardMaterial||doc.source.format!=='glb')return null;
    const textureName=texture=>texture&&(texture.name||'内嵌贴图');
    const emission=!base.emissiveMap&&base.emissive?.clone().multiplyScalar(base.emissiveIntensity);
    const peak=emission&&Math.max(emission.r,emission.g,emission.b);
    return {name,users:materialUsers.get(name),color:'#'+base.color.getHexString(),metallic:base.metalness,roughness:base.roughness,transmission:base.transmission,
      ...(base.alpha!==undefined?{alpha:base.alpha}:{}),
      ...(peak>0&&peak<=1?{emission:'#'+emission.getHexString()}:{}),
      maps:{color:textureName(base.map),metallic:textureName(base.metalnessMap),roughness:textureName(base.roughnessMap),
        normal:textureName(base.normalMap),height:textureName(base.bumpMap),emission:textureName(base.emissiveMap),
        alpha:textureName(base.alphaMap),ao:textureName(base.aoMap),transmission:textureName(material.transmissionMap)}};
  }
  function setObjectOutline(objects,helpers,activeObject){
    objectOutline.setObjects(objects,helpers,activeObject);
    wireDisplay.setSelection(objects,activeObject);
    outlineCount=objects.length;setOutlineStatus();request();
  }
  function modelingContext() {
    if (host.dataset.state !== 'ready') return null;
    applyModelState(model,null);
    return {
      modelSha256:manifest.modelSha256,model, scene, canvas: renderer.domElement, binding: manifest.key, pickVisible,
      setObjectOutline,
      prepareAdjustment:navigation.prepare,
      getCamera: () => camera, overlay, request, updateModelBounds, showModelingPreview, inspectMaterial,
      frameBounds: bounds => fit(camera.position.clone().sub(controls.target),bounds,camera.up.clone()),
      readCamera: () => ({camera:cameraState(),frameMode:host.dataset.frameMode}),
      restoreCamera: state => {
        applyCamera(state.camera);
        if (state.frameMode) host.dataset.frameMode = state.frameMode;
        else delete host.dataset.frameMode;
      },
      setNavigation: enabled => { controls.enabled = enabled; }
    };
  }
  function poseDepth(){
    if(!manualClip&&pose?.some(p=>p.kind==='object'||p.binding))return worldBounds?.capturePose();
  }
  function updateDepthRange(depth=worldBounds?.depth){
    if(!model)return;
    camera.updateMatrixWorld();
    camera.getWorldDirection(depthForward);
    const p=camera.projectionMatrix.elements;
    const cornerCosine=camera.isPerspectiveCamera?1/Math.hypot(1,1/p[0],1/p[5]):0;
    // No mesh depth is available after deleting the last object. Keep the
    // grid and orbit pivot in range, then include visible helpers as usual.
    let range=manualClip;
    if(!range){
      if(modelBounds.isEmpty()){
        const far=Math.max(200,camera.position.length()*2,controls.target.length()*2);
        range={near:camera.isOrthographicCamera?-far:.001,far};
      }else range=depth(camera.position,depthForward,camera.isOrthographicCamera,cornerCosine);
    }
    if(range){
      let {near,far}=range;
      const expanded=!manualClip&&sceneHelpers?.expandDepthRange(camera,depthForward,near,far);
      if(expanded){near=expanded.near;far=expanded.far;}
      // Model-only clipping can place the near plane behind the foreground sea.
      if(!manualClip&&doc?.paint.renderLighting?.world?.ocean){
        near=Math.min(near,.1);far=Math.max(far,24000);
      }
      if(camera.near!==near||camera.far!==far){
        camera.near=near;camera.far=far;camera.updateProjectionMatrix();
      }
    }
  }
  function disposeModel() {
    cancelWarm();warmedModel=null;
    pathTracer?.discardCache();
    clearAdapter();
    refreshBatches(null);
    simulation.clear();
    overlap.clear();
    mipPreview.clear();
    host.dispatchEvent(new Event('viewport-mip-clear'));
    navigation.dispose();
    releasePlayback();
    toonPass?.dispose();toonPass=null;
    for(const variant of glassVariants.values())variant.dispose();
    for(const name of glassMaps.keys())releaseGlassMap(name);
    glassVariants.clear();glass.clear();glassDraft=false;
    clearTimeout(pageOutTimer);pagedOut=false;cancelProxy();cancelSlotDetail();pager.clear();savedPaint=null;
    shading.clear();
    if (!model) return;
    wireDisplay.clear();wireDisplay.setSelection([]);wireTopology=null;
    objectOutline?.clear();outlineCount=0;setOutlineStatus();
    releaseLivePaint();
    for(const name of slotTextures.keys())removeSlotTextures(name);
    clearChannelPreview();
    previewModel?.removeFromParent();
    previewModel = null;
    scene.remove(model);
    const allMaterials = new Set(), textures = new Set();
    model.traverse(object => {
      object.geometry?.dispose();
      for (const material of [...(object.userData.viewportOriginalMaterials || []), ...(object.userData.viewportUnlitMaterials || [])]) {
        allMaterials.add(material);
        for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
        for(const image of Object.values(materialState.get(material)||{}))if(image?.isTexture)textures.add(image);
      }
    });
    for (const material of allMaterials) material.dispose();
    if (texture) textures.add(texture);
    for (const mark of markedMaps.values()) textures.add(mark.map);
    clearSourcePreview();
    markedMaps.clear();
    for (const image of textures){
      image.dispose();
      if(previewOnly)image.image?.close?.();
    }
    model = null;
    textureSources.clear();
    worldBounds?.dispose();
    worldBounds=boundsRoot=null;
    modelBounds.makeEmpty();
    materials.clear();materialUsers.clear();sourceChannels.clear();shaderInputs.clear();secondaryUvSlots=null;
    texture = null;for(const value of Object.values(scalarTextures))value.dispose();scalarTextures={};
  }
  function hasProjectedFill(){
    const layers=doc?.paint?.layers||[];
    return layers.some(layer=>layer.fillProjection&&layer.fillProjection.mode!=='uv'&&layer.opacity>0&&layerIsVisible(layers,layer));
  }
  function clearSourcePreview(){
    sourcePreview?.map?.dispose();
    sourcePreview=null;
  }
  function beginSourcePreview(name){
    const origin=doc,preview={name,patch:null};
    return patch=>{
      if(disposed||!manifest||doc!==origin)return;
      if(patch){
        if(sourcePreview!==preview)clearSourcePreview();
        preview.patch=patch;sourcePreview=preview;
      }
      else if(sourcePreview===preview)clearSourcePreview();
      else return;
      paintMaterials(name);
    };
  }
  const slotTextures=new Map();
  const budget=proxyBudget();
  const stopBudgetWatch=onResourceBudgetChange((now,previous)=>{
    if(now.traceMiB!==previous.traceMiB||underPressure())pathTracer?.discardCache();
    if(!active||!model||sequenceActive||animationPaint)return;
    if(now.gpuMiB!==previous.gpuMiB){
      if(pager.sync(doc,materials,renderer.capabilities.maxTextureSize))paintMaterials();
      rebalanceSlots(underPressure,now.gpuMiB>previous.gpuMiB);
    }
    if(pathTracer?.enabled()&&now.traceMiB!==previous.traceMiB)setRenderPreview(renderOptions,true);
  });
  function nativeColorAllowed(side,layout,draft){
    return !draft&&!layout.tiles.length&&side<=Math.min(4096,layout.size,renderer.capabilities.maxTextureSize);
  }
  function requestedSize(side,draft=paintFrame?.draft){
    const layout=textureLayout(doc,doc.source.material);
    const proxy=proxySize(side,layout.size,projected);
    const native=nativeColorAllowed(side,layout,draft)?side:0;
    return budget(proxy,livePaint,native,native&&proxy>512?slotColorReserve(slotTextures):0);
  }
  const pager=materialPager(host,request,(x,y)=>pickTargetUV(x,y,true,true));
  let proxyJob=null,colorJob=null,pageOutTimer,pagedOut=false,projected=1024,holdDetailUntil=0;
  function cancelProxy(){
    clearTimeout(proxyJob?.timer);
    proxyJob=null;
  }
  function pageInactiveSlots(){
    clearTimeout(pageOutTimer);
    claimPrimaryColor();
    if(!active){
      cancelSlotDetail();
      colorJob=null;
      cancelProxy();
      pageOutTimer=setTimeout(()=>{
        if(active||disposed||sequenceActive||animationPaint||!model)return;
        pagedOut=true;
        for(const name of slotTextures.keys())removeSlotTextures(name);
        pager.clear();paintMaterials();
      },3000);
    }else if(pagedOut&&model&&doc){
      pagedOut=false;syncSlotTextures();paintMaterials();
    }else scheduleSlotDetail();
  }
  function nativeColorFits(side,proxy){
    const layout=textureLayout(doc,doc.source.material);
    return nativeColorAllowed(side,layout,paintFrame.draft)
      &&budget.fitsColor(side,proxy,livePaint);
  }
  async function promoteColor(raw,side){
    const job=colorJob={};
    const current=()=>colorJob===job&&active&&!disposed&&livePaint&&savedPaint?.[0]===raw&&!playingTexture()
      &&livePaint.color.image.width<side&&nativeColorFits(side,livePaint.scalar.image.width);
    try{
      const map=await prepareLiveColor(raw,side,space=>createLiveTexture(space,side),current);
      if(!map)return;
      if(!current()){map.dispose();return;}
      livePaint.color.dispose();
      livePaint.color=map;map.needsUpdate=true;
      pager.source(doc.source.material,livePaint,raw,side);
      host.dataset.textureColor=String(side);
      paintMaterials(doc.source.material);
    }catch(error){
      if(current()){job.failed=true;console.warn('高清颜色贴图加载失败，保留局部预览',error);}
    }finally{
      if(colorJob===job&&!job.failed)colorJob=null;
    }
  }
  function updateTextureDemand(height){
    if(!model||!doc||playingTexture()||!controls)return;
    const depth=camera.isOrthographicCamera?1:Math.max(1e-6,camera.position.distanceTo(controls.target));
    projected=radius*height*Math.abs(camera.projectionMatrix.elements[5])/depth;
    pager.camera(cameraSignature+height,projected);
    // Publish the incoming frame before adapting it to a moving camera.
    if(interimPaint||proxyJob?.initial||!savedPaint||savedPaint[1]<=512||savedPaint[2]||!livePaint)return;
    const [raw,side]=savedPaint,desired=requestedSize(side),proxy=livePaint.scalar.image.width;
    const full=livePaint.color.image.width===side;
    const fits=nativeColorFits(side,Math.max(proxy,desired));
    if(!full&&fits&&!colorJob&&desired===proxy)promoteColor(raw,side);
    if(desired===proxy&&(!full||proxy===side||fits)){cancelProxy();return;}
    const hold=proxy===side&&full&&fits&&performance.now()<holdDetailUntil&&!underPressure();
    if(proxyJob?.size===desired&&(!proxyJob.hold||hold))return;
    cancelProxy();
    const job=proxyJob={size:desired,hold};
    job.timer=setTimeout(()=>prepareProxy(job),hold?holdDetailUntil-performance.now():full&&fits?60:180);
  }
  async function prepareProxy(job){
    const current=()=>proxyJob===job&&model&&active&&!disposed&&(job.initial||!playingTexture());
    try{
      if(!current())return;
      const [raw,original,,metadata]=savedPaint;
      const channels=activePaintChannels(doc.paint);
      const update=metadata.cacheFrame?.request;
      if(job.initial&&update?.materialWindow&&paintFrame?.detailKey===update.previousDetailKey&&
         livePaint?.scalar.image.width===job.size&&liveUsageKey===liveBindingKey(channels,true)&&
         patchLivePaintProxy(raw,original,livePaint,update.materialWindow)){
        publishLivePaint(raw,original,job.size,metadata,channels,false,false,true);
        return;
      }
      const native=job.initial||job.size<original&&nativeColorFits(original,job.size);
      const keepColor=native&&!job.initial&&livePaint.color.image.width===original;
      const colorMode=keepColor?'reuse':native?'native':'proxy';
      const maps=await prepareLivePaintProxy(raw,original,job.size,channels,
        createLiveTexture,current,{colorMode});
      if(!maps)return;
      if(!current()||(!job.initial&&requestedSize(original)!==job.size)||
         (colorMode!=='proxy'&&!budget.fitsColor(original,job.size,livePaint))){
        for(const map of Object.values(maps))map.dispose();
        if(current()&&job.initial)applyLivePaint(...savedPaint,true);
        else if(current())request();
        return;
      }
      // Camera motion may resize the scalar maps. Keep the uploaded color
      // texture and mip chain across that transition.
      if(keepColor)maps.color=livePaint.color;
      for(const map of Object.values(livePaint??{}))if(map!==maps.color)map.dispose();
      livePaint=maps;
      publishLivePaint(raw,original,job.size,metadata,channels,true,keepColor);
    }catch(error){
      if(current()){
        if(job.initial)applyLivePaint(...savedPaint,true);
        state('更新视口贴图失败 · '+error.message,'error');
      }
    }finally{
      if(proxyJob===job)proxyJob=null;
    }
  }
  function restoreTextureDetail(){
    if(animationPaint||!savedPaint)return;
    holdDetailUntil=0;
    const pending=proxyJob?.initial;
    cancelProxy();
    if(pending||livePaint&&livePaint.scalar.image.width<savedPaint[1]){
      // Only promote the current frame. A pending initial job may describe
      // another revision even when the dimensions match.
      const keepColor=!pending&&!savedPaint[2]&&livePaint?.color.image.width===savedPaint[1]&&
        paintFrame?.source?.deref()===savedPaint[0]&&!paintFrame.draft;
      applyLivePaint(...savedPaint,false,keepColor);
    }
  }
  function playingTexture(){return animationPaint||sequenceActive||!!pathTracer?.enabled()||!!inspectionChannel||!!maskPreview;}
  // Keep the small, shared frame for editing. Upgrade saved sets one at a
  // time so a model with many materials cannot flood the detail worker.
  let slotTask=null,slotTimer=null;
  const failedRecoveries=new WeakSet();
  function cancelSlotDetail(){
    clearTimeout(slotTimer);slotTimer=null;
    slotTask?.controller.abort();slotTask=null;
  }
  function claimPrimaryColor(){
    const side=savedPaint?.[1];
    const reserve=active&&model&&doc&&side>512&&!savedPaint[2]&&
      nativeColorAllowed(side,textureLayout(doc,doc.source.material),savedPaint[3]?.draft);
    budget.claimColor(reserve?side:0,()=>livePaint,rebalanceSlots);
  }
  function rebalanceSlots(underPressure,relaxed){
    const areas=underPressure()&&model?slotCoverage(model,camera):null;
    if(relaxed)for(const entry of slotTextures.values())if(entry.limited)entry.attempted=false;
    if(areas)for(const group of slotGroups(slotTextures,areas)){
      if(!underPressure())break;
      for(const [name,entry] of group.slots){
        // The quick frame is still cached. Restore it without a network read.
        setSlotPreview(name,entry,entry.pixels,entry.previewSize);
        entry.attempted=false;
      }
    }
    scheduleSlotDetail();
    request();
  }
  function scheduleSlotDetail(){
    if(!active||disposed||slotTimer!==null||slotTask||!slotTextures.size)return;
    slotTimer=setTimeout(()=>{
      slotTimer=null;
      if(!active||disposed||!model||sequenceActive||animationPaint)return;
      // Wait for the smaller primary maps to be installed before accepting
      // a permanently reduced slot based on their old cost.
      if(proxyJob?.size<livePaint?.scalar.image.width){scheduleSlotDetail();return;}
      if(![...slotTextures.values()].some(e=>e.colorShape&&!e.draft&&(!e.attempted||e.limited)))return;
      shareSlotDetails(slotTextures,doc.revision,installSlotDetail);
      const fits=(entry,w,h,proxy,reserve)=>entry.budget.fitsSlot(w,h,proxy,entry.maps,reserve);
      // A 256/512 bootstrap frame precedes the primary color claim. Keep
      // room for it when deciding whether to upgrade secondary PBR maps.
      const primary=(savedPaint?.[1]??0)<=512&&doc.paint.layers?.length
        ?Math.min(4096,textureLayout(doc,doc.source.material).size,renderer.capabilities.maxTextureSize)**2:0;
      const areas=slotCoverage(model,camera);
      const next=nextSlotDetail(slotTextures,areas,doc.revision,fits,primary);
      if(next)void promoteSlot(next.name,next.entry,next.plan,fits);
      else if(!primary&&![...slotTextures.values()].some(e=>e.view.pendingFrame())){
        const recover=slotColorRecovery(slotTextures,areas,doc.revision,fits,failedRecoveries);
        if(recover)void promoteSlot(recover.name,recover.entry,recover.plan,fits,true);
      }
    },180);
  }
  function bindSlotDetail(name,entry){
    pager.source(name,entry.maps,entry.pixels,entry.previewSize);
    paintMaterials(name);
  }
  function installSlotDetail(name,entry,maps,limited){
    detachSlotMaps(slotTextures,entry);
    entry.maps=maps;entry.promoted=true;entry.attempted=true;entry.limited=limited;
    bindSlotDetail(name,entry);
  }
  async function promoteSlot(name,entry,plan,fits,recover=false){
    const task=slotTask={entry,controller:new AbortController()};
    let retry=false;
    try{
      const reduced=plan.colorShape.some((v,i)=>v<entry.colorShape[i]);
      const nativeFill=!reduced&&entry.flat?.nativeFill&&doc.paint.workingColorSpace==='srgb';
      const maps=await readSlotDetail(entry.context,{...plan,nativeFill},[...entry.enabled],createLiveTexture,task.controller.signal);
      if(recover&&task===slotTask){
        // Nothing is released until the upload succeeds. Recheck aliases,
        // visibility and memory after the asynchronous download.
        const current=slotColorRecovery(slotTextures,slotCoverage(model,camera),doc.revision,fits,failedRecoveries);
        if(current?.entry!==entry){
          for(const map of Object.values(maps))map.dispose();
          return;
        }
        for(const group of current.release)shrinkSlotProxies(group,createLiveTexture,bindSlotDetail);
      }
      if(task!==slotTask||!fits(entry,...plan.colorShape,plan.proxy)){
        // The primary frame can arrive mid-stream. Replan against its actual
        // cost, instead of permanently marking the quick frame as complete.
        retry=!recover&&task===slotTask;
        for(const map of Object.values(maps))map.dispose();
        return;
      }
      // A relaxed budget may upgrade an already shared set. Replace all
      // its references in this turn, as the budget credits the old maps once.
      const previous=entry.maps;
      for(const [slot,owner] of slotTextures)if(owner.maps===previous)
        installSlotDetail(slot,owner,maps,reduced||plan.proxy<plan.size/2);
      shareSlotDetails(slotTextures,doc.revision,installSlotDetail);
    }catch(error){
      if(recover&&!task.controller.signal.aborted&&entry.maps)failedRecoveries.add(entry.maps);
      if(!task.controller.signal.aborted)console.warn('高清材质加载失败，保留快速预览',name,error);
    }finally{
      if(slotTask===task){
        entry.attempted=!retry;slotTask=null;scheduleSlotDetail();
      }
    }
  }
  function removeSlotTextures(name){
    const entry=slotTextures.get(name);
    if(slotTask&&slotTask.entry===entry)cancelSlotDetail();
    entry?.view.dispose();
    if(entry)detachSlotMaps(slotTextures,entry);
    slotTextures.delete(name);pager.source(name,null,null);
  }
  function applySlotFrame(name,entry,{pixels,request}){
    const stack=doc?.paint.textureSets?.[name];if(!stack||slotTextures.get(name)!==entry)return;
    viewportCache?.rememberSlot(stack,request,pixels);
    entry.revision=request.operation?null:request.revision;
    if(entry.pixels===pixels){if(secondaryUvSlots?.[name]?.secondaryUv||name===manifest?.targetMaterial)paintMaterials(name);scheduleFrame(false);scheduleSlotDetail();return;}
    if(slotTask?.entry===entry)cancelSlotDetail();
    entry.attempted=!request.textureSet||!!request.operation;
    const paint=request.operation?.op==='shader'?{...stack,materialGraph:request.operation.graph}:stack;
    entry.enabled=new Set(activePaintChannels(paint));
    setSlotPreview(name,entry,pixels,request.size);
    scheduleSlotDetail();
  }
  function setSlotPreview(name,entry,pixels,size){
    if(entry.promoted)detachSlotMaps(slotTextures,entry);
    const {maps}=updateLivePaintTextures(entry.maps,size,[...entry.enabled],space=>createLiveTexture(space,size));
    fillLivePaintTextures(pixels,size,maps);
    for(const map of Object.values(maps))map.needsUpdate=true;
    entry.promoted=false;entry.limited=false;entry.previewSize=size;
    entry.maps=maps;entry.pixels=pixels;
    pager.source(name,maps,pixels,size);paintMaterials(name);
  }
  function syncSlotTextures(){
    if(pagedOut&&!active)return;
    pager.sync(doc,materials,renderer.capabilities.maxTextureSize);
    const sets=doc.paint.textureSets??{};
    // A retained stack may have no mesh users after the last face is
    // reassigned. Hidden objects still have material bindings in this map.
    for(const name of slotTextures.keys())if(!Object.hasOwn(sets,name)||!materials.has(name)){
      removeSlotTextures(name);paintMaterials(name);
    }
    for(const [name,set] of Object.entries(sets)){
      if(!materials.has(name))continue;
      let entry=slotTextures.get(name);
      if(!entry){
        entry={budget:proxyBudget()};
        entry.view=createLiveView({canvas:document.createElement('canvas'),guide:document.createElement('canvas'),
          renderCanvas:false,viewport:{showLivePaint(){}},context:()=>entry.context,
          readSavedSlot:request=>viewportCache?.readSlot(doc?.paint.textureSets?.[name],request),
          loadSlot:viewportCache&&((request,receive)=>viewportCache.loadSlot(doc?.paint.textureSets?.[name],request,receive)),
          onStatus:(message,failed)=>{
            if(!failed)return;
            scheduleSlotDetail();
            state(name+'　'+message,'error');
            if(observedMaterial?.slot===name&&observedMaterial.revision===entry.context?.revision)
              reportMaterialFrame('视口预览失败');
          },
          onFrame:frame=>applySlotFrame(name,entry,frame)});
        slotTextures.set(name,entry);
      }
      if(entry.doc!==doc){
        entry.sources=materialImageSources(doc.paint.imageDocuments,set.layers);
        if(slotTask?.entry===entry)cancelSlotDetail();
        const layout=textureLayout(doc,name);
        entry.colorShape=slotColorShape(set,doc.paint.assets,layout,renderer.capabilities.maxTextureSize);
        const material=materials.get(name)?.values().next().value;
        entry.flat=flatSlotInfo(set,doc.paint.assets,entry.colorShape,paintSamplerKey(materialState.get(material)));
        const keep=retainedFor(name);
        const key=JSON.stringify([set,doc.modeling,entry.sources,layout,keep?[...keep]:null]);
        entry.context={id:doc.id,revision:doc.revision,textureSet:name,key:JSON.stringify([doc.id,doc.revision,name]),
          reuseKey:entry.key===key?entry.context?.key:undefined,fastSize:512};
        entry.doc=doc;entry.key=key;entry.draft=null;
      }
      entry.view.setVisible(active);
      if(active)entry.view.refresh();
    }
  }
  function previewSlotEdit(operation){
    const edit=Array.isArray(operation)?operation[0]:operation;
    const shader=edit?.op==='shader'||edit?.op==='textureSet'&&edit.edit?.op==='shader';
    if(shader||glassDraft){
      glassDraft=shader;
      syncGlass(shader?edit:null);
    }
    for(const [name,entry] of slotTextures){
      const marks=Array.isArray(operation)&&operation.length&&operation.every(o=>o?.op==='textureSet'&&o.name===name&&o.edit?.stroke?.marking);
      const next=marks?operation.map(o=>o.edit):edit?.op==='textureSet'&&edit.name===name?edit.edit:edit&&Object.hasOwn(entry.sources,edit.documentId)?operation:null;
      if(entry.draft===next)continue;
      if(slotTask?.entry===entry)cancelSlotDetail();
      entry.draft=next;entry.view.update(next);
    }
  }

  function releaseGlassMap(name){
    const entry=glassMaps.get(name);
    if(!entry)return;
    entry.controller.abort();entry.texture?.dispose();glassMaps.delete(name);
  }
  async function loadGlassMap(name,operation){
    const key=JSON.stringify([doc.revision,operation]);
    const previous=glassMaps.get(name);
    if(previous?.key===key)return;
    previous?.controller.abort();
    const controller=new AbortController(),entry={key,controller,texture:previous?.texture};
    glassMaps.set(name,entry);
    try{
      const response=await fetch('/api/projects/'+doc.id+'/paint/live',{
        method:'POST',headers:{'Content-Type':'application/json'},signal:controller.signal,
        body:JSON.stringify({revision:doc.revision,textureSet:name,operation,
          resolution:operation?512:2048,format:'pbr8',glassIndexPass:true})
      });
      if(!response.ok)throw Error((await response.json()).error||'读取失败');
      const bytes=await response.arrayBuffer();
      if(glassMaps.get(name)!==entry)return;
      if(response.status===204){entry.key=null;return;}
      const texture=glassIndexTexture(bytes);
      entry.texture?.dispose();entry.texture=texture;
      paintMaterials(name);
    }catch(error){
      if(controller.signal.aborted)return;
      releaseGlassMap(name);paintMaterials(name);
      state('折射率贴图：'+error.message,'error');
    }
  }
  function syncGlass(draft){
    const next=glassSurfaces(doc,draft),previous=glass;
    glass=next;
    for(const name of new Set([...previous.keys(),...next.keys()])){
      if(next.get(name)?.iorMap){
        const edit=draft?.op==='textureSet'&&draft.name===name?draft.edit:name===doc.source.material&&draft?.op==='shader'?draft:undefined;
        void loadGlassMap(name,edit);
      }else releaseGlassMap(name);
      if(JSON.stringify(previous.get(name))!==JSON.stringify(next.get(name)))paintMaterials(name);
    }
  }
  const originalChannels=new Set(Object.keys(channelSpecs));
  function originalBinding(next){
    if(!next||textureOverride||!next.metadata?.importedLayer)return false;
    if(next.revision===doc.revision)return !!next.sourcePaintUnchanged;
    // A slot edit or undo may arrive before a new manifest. Compare only
    // the original GLB layer and base, never the potentially large project.
    return matchesOriginalPaint(projectDocument(doc),next.metadata,next.modelSha256,
      (a,b)=>JSON.stringify(a)===JSON.stringify(b));
  }
  function retainedFor(name){
    // The registration proves equality only for the saved primary stack.
    // Drafts, isolation, explicit texture comparisons and animation need
    // their own live pixels even if the saved revision is still unchanged.
    if(name===manifest?.targetMaterial&&originalBinding(manifest)){
      if(name!==doc.source.material){
        if(!slotTextures.get(name)?.draft)return originalChannels;
      }else{
        const request=savedPaint?.[3]?.cacheFrame?.request;
        if(!interimPaint&&!paintFrame?.draft&&!savedPaint?.[2]&&!request?.inspectMask&&!request?.isolatedLayer)
          return originalChannels;
      }
    }
    if(!secondaryUvSlots)return null;
    const stack=name===doc.source.material?doc.paint:doc.paint.textureSets?.[name];
    return retainedSourceChannels(doc,name,secondaryUvSlots[name],stack);
  }
  function liveBindingKey(channels,proxy){
    const name=doc.source.material,keep=retainedFor(name);
    return JSON.stringify([channels,hasProjectedFill(),proxy,name,keep?[...keep]:null]);
  }
  function paintMaterials(onlyName){
    bindPaintMaterials(onlyName,interimPaint?.maps??livePaint);
  }
  function bindPaintMaterials(onlyName,livePaint) {
    let rebind=false;
    const projected=hasProjectedFill();
    const enabled=new Set(livePaint?activePaintChannels(doc.paint):manifest?.activeChannels||activePaintChannels(doc?.paint));
    const mapKey=key=>key==='ao'?'scalar':key==='height'||key==='alpha'?'detail':key;
    const liveMap=key=>livePaint?.[mapKey(key)];
    const preview=doc.source.material===manifest?.targetMaterial;
    const baseMap=preview?texture:null;
    for (const [name, list] of materials) {
      if(onlyName&&onlyName!==name)continue;
      const slotMaps=slotTextures.get(name)?.maps;
      const first=materialState.get(list.values().next().value);
      const tiled=textureLayout(doc,name).tiles.length>0;
      // Preserve the source glTF sampler when replacing its images with live
      // or baked PBR maps. Explicit UDIM layouts have their own tile lookup.
      const wrap=(map,channel,wrapOnly=false)=>{
        if(map)bindPaintSampler(map,paintSampler(first,channel,tiled),wrapOnly);
      };
      if(name===doc.source.material){
        wrap(maskPreview,'color',true);
        wrap(inspectionMap,inspectionChannel,true);
        for(const [key,map] of Object.entries(livePaint??{}))wrap(map,key);
        if(preview){wrap(texture,'color');for(const [key,map] of Object.entries(scalarTextures))wrap(map,key);}
      }
      for(const [key,map] of Object.entries(slotMaps??{}))wrap(map,key);
      const keep=retainedFor(name);
      const isTarget=name===doc.source.material&&!doc.pendingTextureSet;
      const packed=(isTarget?livePaint:slotMaps)?.scalar;
      const paintAo=bindOcclusionView(packed,first,tiled,
        !keep?.has('ao')&&(isTarget?enabled:slotTextures.get(name)?.enabled)?.has('ao'));
      const saved=doc.paint?.sourceMaterials?.[name];
      const factors=sourcePreview?.name===name?{...saved,...sourcePreview.patch}:saved;
      const coverage=markedMaps.get(name);
      let mark=coverage?.map;
      if(coverage&&sourcePreview?.name===name&&sourcePreview.patch.color){
        const draft=sourcePreview,color=draft.patch.color;
        if(draft.color!==color||draft.coverage!==coverage){
          draft.map=compositeSurfaceMark(coverage.image,color,draft.map);
          draft.map.anisotropy=mark.anisotropy;draft.color=color;draft.coverage=coverage;
        }
        mark=draft.map;
      }
      for (const material of list) {
        const original = materialState.get(material);
        const dimmed = Boolean(solo && selected && name !== selected);
        material.wireframe = wireframe;
        const sourcePbr=(!isTarget||keep?.has(inspectionChannel))&&original.sourcePbr;
        const inspecting=!!inspectionChannel&&(isTarget||sourcePbr);
        const previewColor=isTarget&&(maskPreview||inspectionMap);
        const paintedColor=previewColor||(!keep?.has('color')&&(isTarget?livePaint?.color||baseMap:slotMaps?.color));
        material.map=paintedColor||mark||original.map;
        material.color.copy(paintedColor?new THREE.Color(0xffffff):original.color);
        const extra=k=>keep?.has(k)?null:isTarget?(enabled.has(k)?liveMap(k)||(preview?scalarTextures[k]:null):null):
          slotTextures.get(name)?.enabled?.has(k)?slotMaps?.[mapKey(k)]:null;
        const alpha=extra('alpha');
        if('metalness' in material){
          const metallic=keep?.has('metallic')?null:isTarget?(livePaint?.scalar||(preview?scalarTextures.metallic:null)):slotMaps?.scalar;
          const roughness=keep?.has('roughness')?null:isTarget?(livePaint?.scalar||(preview?scalarTextures.roughness:null)):slotMaps?.scalar;
          material.metalnessMap=metallic||original.metalnessMap;
          material.roughnessMap=roughness||original.roughnessMap;
          material.metalness=metallic?1:original.metalness;
          material.roughness=roughness?1:original.roughness;
          const normal=extra('normal'),height=extra('height'),emission=extra('emission'),ao=paintAo||extra('ao');
          material.normalMap=normal||original.normalMap;material.bumpMap=height||original.bumpMap;material.bumpScale=height?.05:original.bumpScale;
          if(normal)material.normalScale.set(1,1);
          else material.normalScale.copy(original.normalScale);
          material.emissiveMap=emission||original.emissiveMap;material.emissive.copy(emission?new THREE.Color(1,1,1):original.emissive);material.emissiveIntensity=emission?1:original.emissiveIntensity;
          material.aoMap=ao||original.aoMap;material.aoMapIntensity=ao?1:original.aoMapIntensity;
        }
        if(!isTarget){
          if(original.transmission!==undefined&&factors?.transmission===undefined)material.transmission=original.transmission;
          applySourceFactors(material,slotMaps?{transmission:factors?.transmission}:factors,!!mark);
        }
        if(keep&&factors&&!inspecting&&!maskPreview){
          applySourceFactors(material,Object.fromEntries(Object.entries(factors).filter(([key])=>keep.has(key))),!!mark);
        }
        if(contactMaterials.has(material)){
          material.defines??={};
          if(projected&&material.map&&(material.map===livePaint?.color||material.map===texture||(inspectionChannel==='normal'&&material.map===inspectionMap)))material.defines.PAINT_CONTACT_COLOR=1;
          else delete material.defines.PAINT_CONTACT_COLOR;
          if(projected&&material.normalMap&&(material.normalMap===livePaint?.normal||material.normalMap===scalarTextures.normal))material.defines.PAINT_CONTACT_NORMAL=1;
          else delete material.defines.PAINT_CONTACT_NORMAL;
        }
        material.alphaMap = inspecting?null:alpha||original.alphaMap;
        const displayOpacity=dimmed ? .12 : 1;
        material.opacity = (inspecting||alpha?1:original.opacity) * displayOpacity;
        const tileAlpha=!inspecting&&textureLayout(doc,name).tiles.some(t=>t.maps?.alpha);
        const paintedBlend=Boolean((alpha||tileAlpha)&&!material.alphaTest);
        material.transparent = dimmed||!inspecting&&(original.transparent||paintedBlend);
        material.depthWrite = !dimmed&&(inspecting||!paintedBlend&&original.depthWrite);
        if(isTarget&&material.isMeshBasicMaterial){
          material.defines??={};
          if(material.map===inspectionMap&&inspectionMap?.userData.scalarVersion!==undefined)
            material.defines.PAINT_INSPECT_COMPONENT=scalarInspectionComponent[inspectionChannel];
          else delete material.defines.PAINT_INSPECT_COMPONENT;
        }
        if(original.sourcePbr){
          // Inspect the same secondary-slot buffers as the lit material.
          // The active slot already has its own expanded inspection map.
          const key=inspectionChannel;
          const painted=!isTarget&&slotMaps&&!keep?.has(key)&&(
            key==='metallic'||key==='roughness'?slotMaps.scalar:
            key==='ao'?paintAo:extra(key));
          inspectSourceChannel(material,original.sourcePbr,factors,key,painted,!sourcePbr);
        }
        pager.bind(material,name,!maskPreview&&(!inspectionChannel||inspecting),inspectionChannel,displayOpacity,
          tileAlpha&&!alpha&&!original.alphaMap&&original.opaque);
        const variant=glassVariants.get(material);
        if(glass.has(name)&&!sourcePbr&&!inspectionChannel&&!maskPreview&&!dimmed){
          const indexMap=glassMaps.get(name)?.texture;
          wrap(indexMap);
          glassVariants.set(material,glassMaterial(material,glass.get(name),variant,indexMap));
          if(!variant)rebind=true;
        }else if(variant){
          variant.dispose();glassVariants.delete(material);rebind=true;
        }
        material.needsUpdate = true;
      }
    }
    if(rebind&&model)bindShading();
    request();
  }
  function textureStatus(){if(!manifest)return;if(['image_generation','pbr_paint'].includes(doc?.workflowType)){host.dataset.textureKind=manifest.textureRevision===null?'original':'baked';host.dataset.textureRevision=String(manifest.textureRevision);state(manifest.textureLabel,'ready');return;}host.dataset.textureKind=manifest.textureRevision===null?'original':'baked';host.dataset.textureRevision=String(manifest.textureRevision);const current=manifest.textureRevision===doc?.revision;state(manifest.textureLabel+(current?'　与当前版本一致':'　画板修改尚未烘焙到此贴图'),current?'ready':'notice');}
  function resolvedTexture(next){
    if(textureOverride)return {...next,...textureOverride};
    // Do not download the verified stack's 4K bake just to discard it.
    // Keep the actual binding in the cache so a later manual preview loads.
    return originalBinding(next)?{...next,textureUrl:null,materialUrls:null,textureRevision:null,
      textureLabel:'原始 GLB 材质',activeChannels:[]}:next;
  }
  async function applyTexture(next,token,textureToken=++textureSequence){
    const slots=[...(next.textureUrl?[['color',next.textureUrl]]:[]),...Object.entries(next.materialUrls||{})];
    const results=await Promise.allSettled(slots.map(async([name,url])=>[name,await new THREE.TextureLoader().loadAsync(url)]));
    const loaded=Object.fromEntries(results.filter(r=>r.status==='fulfilled').map(r=>r.value));
    if(results.some(r=>r.status==='rejected')||token!==sequence||textureToken!==textureSequence){for(const v of Object.values(loaded))v.dispose();const failed=results.find(r=>r.status==='rejected');if(failed)throw failed.reason;return;}
    for(const [name,v] of Object.entries(loaded)){v.flipY=false;v.colorSpace=channelSpecs[name]?.srgb?THREE.SRGBColorSpace:THREE.NoColorSpace;v.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());}
    texture?.dispose();for(const v of Object.values(scalarTextures))v.dispose();texture=loaded.color;delete loaded.color;scalarTextures=loaded;manifest=next;paintMaterials();textureStatus();
  }
  function prepareModelScene(lighting){
    refreshBatches(model);
    measureModelBounds(model);
    modelBounds.getCenter(center);
    radius=modelBounds.isEmpty()?1:Math.max(modelBounds.getSize(new THREE.Vector3()).length()*.5,.001);
    environment.setCustomLighting(lighting);
    environment.sync();
    refreshSceneHelpers();
    model.traverse(o=>{if(o.isMesh){o.castShadow=true;o.receiveShadow=true;}});
  }
  // Takes ownership of a decoded scene in a standalone, document-free viewport.
  function showPreviewModel(root,{preserveView=false}={}){
    if(!previewOnly||disposed||doc||manifest)throw Error('Preview requires an independent viewport');
    const keepCamera=preserveView&&model&&root;
    if(!keepCamera)axisMotion=null;
    disposeModel();
    host.dataset.state='empty';
    delete host.dataset.meshes;
    if(!root)return;
    init();
    model=root;
    let meshes=0;
    model.traverse(object=>{
      if(object.material)object.userData.viewportOriginalMaterials=[object.material].flat();
      if(object.isMesh)meshes++;
    });
    scene.add(model);
    prepareModelScene();
    if(!keepCamera)frameAll();
    host.dataset.meshes=String(meshes);
    host.dataset.state='ready';
    request();
  }
  async function loadProject(nextDoc){
    if(previewOnly)throw Error('A preview cannot open a project');
    clearSourcePreview();
    const changed=doc?.id!==nextDoc.id;
    if(changed)animationLook=null;
    if(changed||doc?.source.reviewSource!==nextDoc.source.reviewSource){selected=null;pickedObject=null;}
    const previousCamera=!changed&&model&&camera?(axisMotion?.end||cameraState()):null;axisMotion=null;doc=nextDoc;manifest=null;if(changed)textureOverride=null;textureSequence++;delete host.dataset.meshes;delete host.dataset.uvUnchanged;meshNamesByNode=[];const token=++sequence;host.dataset.projectId=nextDoc.id;host.dataset.state='loading';state('正在准备真实模型…');
    try{init();disposeModel();onMaterials([]);let r=await fetch(`/api/projects/${doc.id}/viewport`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});let next=await r.json();if(!r.ok)throw Error(next.error||'模型请求失败');
      while(next.status==='running'){await new Promise(resolve=>setTimeout(resolve,650));if(token!==sequence)return;const r=await fetch(`/api/projects/${nextDoc.id}/viewport`);next=await r.json();if(!r.ok)throw Error(next.error||'模型准备状态读取失败');}
      if(token!==sequence)return;if(next.status!=='ready')throw Error(next.error||'模型尚未准备好');
      state('正在载入模型与原 UV 贴图…');
      const gltf=await (viewportCache?viewportCache.load(loader,next):loader.loadAsync(next.modelUrl));
      if(token!==sequence){gltf.scene.traverse(o=>o.geometry?.dispose());return;}
      const pass=await createToonPass(gltf.parser);
      if(token!==sequence){pass.dispose();gltf.scene.traverse(o=>o.geometry?.dispose());return;}
      toonPass=pass;
      manifest=next;model=gltf.scene;scene.add(model);
      const steps=gltf.parser.json.asset?.extras?.arachneHardSurface?.steps;
      const tail=Array.isArray(steps)?steps.at(-1):null;
      if(Array.isArray(steps))model.userData.modifierDisplay=steps.filter(s=>s&&!s.disabled&&(s.display||s.viewportLevels!=null))
        .map(({node,type,display={},count,viewportLevels})=>({node,type,display,count,viewportLevels}));
      if(tail?.type==='subdivide'&&!tail.disabled&&
          !['render','edit','cage'].some(k=>tail.display?.[k]===false))model.userData.subdivisionCage=tail.node;
      if(tail?.type==='multires'&&!tail.finished)model.userData.sculptLevel={node:tail.node,count:tail.count};
      const {nodes=[],meshes=[]}=gltf.parser.json;
      textureSources=vehicleTextureSources(gltf.parser.json);
      shaderInputs=importedMaterialInputs(gltf.parser.json);
      meshNamesByNode=nodes.map(node=>node.mesh==null?undefined:meshes[node.mesh].name||('网格 '+(node.mesh+1)));
      const contactBounds=touchingPaintBounds(model,next.targetMaterial);
      // Keep authored alpha even for MASK with a zero cutoff. The runtime
      // material alone cannot distinguish this case from an opaque material.
      const alphaMaterials=new Set((gltf.parser.json.materials||[]).filter(m=>m.alphaMode==='BLEND'||m.alphaMode==='MASK').map(m=>m.name));
      const transmissionMaterials=new Set((gltf.parser.json.materials||[]).filter(m=>m.extensions?.KHR_materials_transmission).map(m=>m.name));
      model.traverse(object => {
        const mapping=gltf.parser.associations.get(object);
        const node=gltf.parser.json.nodes?.[mapping?.nodes];
        if(doc.source.format==='glb'&&node?.mesh!==undefined){
          // Count scene objects, including instances, once per material even
          // when several primitives of the same mesh use it.
          const slots=new Set(gltf.parser.json.meshes[node.mesh].primitives.map(p=>p.material));
          for(const index of slots){
            const name=gltf.parser.json.materials?.[index]?.name;
            if(!name)continue;
            if(!materialUsers.has(name))materialUsers.set(name,[]);
            materialUsers.get(name).push(node.name||object.name);
          }
        }
        if (onModelingPick && object.isMesh && mapping?.meshes !== undefined) {
          object.userData.modelingPrimitive = mapping.meshes+':'+(mapping.primitives??0);
        }
        if (mapping?.nodes !== undefined && (mapping.meshes !== undefined||Array.isArray(node?.extras?.arachneLooseEdges))) {
          object.userData.modelingObject = mapping.nodes;
          object.userData.modelingLabel = node?.name;
        }
        if (!object.isMesh) return;
        const guard=contactBounds.get(object);
        if(guard)object.material=object.material.clone();
        const original = Array.isArray(object.material) ? object.material : [object.material];
        object.userData.viewportOriginalMaterials = original;
        object.userData.viewportUnlitMaterials = original.map(createUnlitMaterial);
        for (const material of [...original, ...object.userData.viewportUnlitMaterials]) {
          if(guard){installPaintContactFilter(material,guard);contactMaterials.add(material);}
          const name = material.userData.sourceMaterial || material.name;
          material.userData.sourceMaterial = name;
          if (!materials.has(name)) materials.set(name, new Set());
          materials.get(name).add(material);
          materialState.set(material, {userData:material.userData,normalMap:material.normalMap,normalScale:material.normalScale?.clone(),bumpMap:material.bumpMap,bumpScale:material.bumpScale,emissiveMap:material.emissiveMap,emissive:material.emissive?.clone(),emissiveIntensity:material.emissiveIntensity,alphaMap:material.alphaMap,aoMap:material.aoMap,aoMapIntensity:material.aoMapIntensity,metalnessMap:material.metalnessMap,roughnessMap:material.roughnessMap,metalness:material.metalness,roughness:material.roughness,map: material.map, color: material.color.clone(), opacity: material.opacity, transparent: material.transparent, depthWrite: material.depthWrite,vertexColors:material.vertexColors});
          materialState.get(material).opaque=!alphaMaterials.has(name);
          if(alphaMaterials.has(name)&&material.opacity<1)materialState.get(material).alpha=material.opacity;
          if(material.isMeshPhysicalMaterial&&transmissionMaterials.has(name))materialState.get(material).transmission=material.transmission;
          for (const image of Object.values(material)) if (image?.isTexture) image.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        }
        object.userData.viewportUnlitMaterials.forEach((display,index)=>{
          const source=original[index];
          materialState.get(display).sourcePbr=materialState.get(source);
          installScalarInspection(display);if(source.userData.sourceMaterial===next.targetMaterial)return;
          if(source.normalMap)sourceChannels.add('normal');
          if(source.bumpMap)sourceChannels.add('height');
          if(source.emissiveMap||source.emissive?.getHex())sourceChannels.add('emission');
          if(source.transparent||source.alphaTest||source.alphaHash)sourceChannels.add('alpha');
          if(source.aoMap)sourceChannels.add('ao');
        });
      });
      // Fetch the same native source factors used for export only when
      // materials actually use secondary texture coordinates or HDR emission.
      if(needsSourceChannels(doc,materials)){
        const slots=await readTextureCatalogue(doc);
        if(token!==sequence)return;
        secondaryUvSlots=slots.textureSlots;
      }
      await Promise.all([updateSurfaceMarks({},doc.paint.sourceMaterials),modelKernel]);
      if(token!==sequence)return;
      if(doc.modeling?.steps?.length&&doc.modeling.modelSha256!==next.modelSha256)throw Error('工程建模绑定与当前模型不一致，无法重放');
      applyModelState(model,doc.modeling);
      topUp.fromArray(next.topUp);host.dataset.meshes=String(next.metadata.mesh_count);host.dataset.uvUnchanged=String(next.metadata.uv_unchanged);
      prepareModelScene(doc.paint?.renderLighting);
      glass=glassSurfaces(doc);
      for(const [name,surface] of glass)if(surface.iorMap)void loadGlassMap(name);
      onMaterials(next.metadata.materials);if(unlit)shade(true);await applyTexture(resolvedTexture(next),token);if(token!==sequence)return;if(excludedObjects.size)applyExcludedObjects();if(previousCamera)applyCamera(previousCamera);else fit();host.dataset.state='ready';if(simulationSettings)prepareSimulation({simulation:simulationSettings});syncSlotTextures();if(doc.paint.textureLayout)paintMaterials();
    }catch(e){if(token!==sequence)return;host.dataset.state='error';state('三维视口：'+e.message,'error');}
  }
  // Only the changed material's original-UV image depends on its pigment and
  // base color. Keep the GLB, camera, live paint and inspected channel in place.
  async function updateSurfaceMarks(before={},after={}){
    const changed=[...new Set([...Object.keys(before),...Object.keys(after)])]
      .filter(name=>materials.has(name)&&!sameSurfaceMarkPixels(before[name],after[name]));
    if(!changed.length)return;
    const token=sequence;
    await Promise.all(changed.map(async name=>{
      const record=after[name],previous=markedMaps.get(name);
      if(!record?.mark){markedMaps.delete(name);previous?.map.dispose();return;}
      const defaults=materialState.get(materials.get(name).values().next().value);
      if(defaults.map)throw Error('附属材质标记当前支持纯色底材：'+name);
      const current=()=>token===sequence&&sameSurfaceMarkPixels(record,doc.paint.sourceMaterials?.[name]);
      const color=record.color||'#'+defaults.color.getHexString();
      if(previous?.key===record.mark.coverage){
        compositeSurfaceMark(previous.image,color,previous.map);return;
      }
      let image;
      try{image=await new THREE.ImageLoader().loadAsync('/api/projects/'+doc.id+'/paint/assets/'+record.mark.coverage);}
      catch(error){if(current())throw Error('无法载入投影标记：'+name,{cause:error});return;}
      if(!current())return;
      const map=compositeSurfaceMark(image,color);
      map.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
      markedMaps.get(name)?.map.dispose();
      markedMaps.set(name,{key:record.mark.coverage,image,map});
    }));
    if(token===sequence&&manifest)paintMaterials();
  }
  function syncDocument(next){
    if(doc?.id!==next.id||doc.source.reviewSource!==next.source.reviewSource)return loadProject(next);
    const previous=doc,previewName=sourcePreview?.name;doc=next;clearSourcePreview();
    if(previous.source.material!==doc.source.material){
      releaseLivePaint();clearChannelPreview();maskPreview?.dispose();maskPreview=null;
      if(model&&manifest)paintMaterials();
    }
    if(model&&manifest&&JSON.stringify(previous.paint?.sourceMaterials)!==JSON.stringify(next.paint?.sourceMaterials)){
      void updateSurfaceMarks(previous.paint.sourceMaterials,next.paint.sourceMaterials)
        .catch(error=>state(error.message,'error'));
      paintMaterials();
    }else if(model&&manifest&&previewName)paintMaterials(previewName);
    if(JSON.stringify(previous.paint?.renderVisibility)!==JSON.stringify(next.paint?.renderVisibility))request();
    if(JSON.stringify(previous.paint?.objectShading)!==JSON.stringify(next.paint?.objectShading))request();
    environment?.setCustomLighting(next.paint?.renderLighting);
    if(model&&!previewModel&&JSON.stringify(previous.modeling)!==JSON.stringify(next.modeling)){
      applyModelState(model,doc.modeling);updateModelBounds();request();
    }
    if(model&&host.dataset.state==='ready'){
      glassDraft=false;syncGlass();
      syncSlotTextures();
      if(JSON.stringify(previous.paint?.textureLayout)!==JSON.stringify(next.paint?.textureLayout)){
        if(savedPaint&&previous.source.material===doc.source.material)applyLivePaint(...savedPaint);
        paintMaterials();
      }
    }
    textureStatus();
  }
  function fit(direction=new THREE.Vector3(1,.75,1),bounds=null,upVector=new THREE.Vector3(0,1,0)){
    if(!camera||!model)return;
    const box=bounds||new THREE.Box3();
    if(!bounds){
      const root=previewModel||model,parts=[];
      root.updateWorldMatrix(true,true);
      root.traverse(object=>{if(object.geometry)parts.push(object);});
      if(parts.length)updateModelWorldBounds(parts,box);
      if(box.isEmpty()){
        box.set(new THREE.Vector3(-1,-1,-1),new THREE.Vector3(1,1,1));
        sceneHelpers?.expandBounds(box);
      }
    }
    const cameraFrame=fitModelBoundsGeometry(box,direction,upVector,host.clientWidth,host.clientHeight,camera.fov||38);
    if(!cameraFrame)return;
    axisMotion=null;
    camera.up.copy(upVector);
    center.fromArray(cameraFrame);
    host.dataset.frameMode=bounds?'selection':'all';
    camera.position.fromArray(cameraFrame,3);
    camera.zoom=1;
    camera.userData.half=cameraFrame[6];
    bindControls();
    // Picking may follow the focus command before the next render updates the camera.
    camera.updateMatrixWorld();
    syncProjection();
    request();
  }
  // Offscreen output can have a different aspect than the viewport host.
  // Use the original view direction even after a shot overrides the camera.
  function fittedCamera(reference,width,height){
    const direction=new THREE.Vector3().fromArray(reference.eye).sub(new THREE.Vector3().fromArray(reference.target));
    const up=new THREE.Vector3().fromArray(reference.up);
    const frame=fitModelBoundsGeometry(modelBounds,direction,up,width,height,reference.fov);
    if(!frame)return reference;
    return {...reference,target:Array.from(frame.subarray(0,3)),eye:Array.from(frame.subarray(3,6)),orthoHeight:2*frame[6]};
  }
  function frameAll(){if(camera&&model)fit(camera.position.clone().sub(controls.target),null,camera.up.clone());}
  function focusSeam(triangle){
    const points=triangle.map(([x,y,z])=>new THREE.Vector3(x,z,-y));
    const direction=new THREE.Triangle(...points).getNormal(new THREE.Vector3());
    if(!direction.lengthSq())return;
    const bounds=new THREE.Box3().setFromPoints(points);
    bounds.expandByScalar(bounds.getSize(new THREE.Vector3()).length()*.35);
    fit(direction,bounds,Math.abs(direction.y)>.96?new THREE.Vector3(0,0,-1):new THREE.Vector3(0,1,0));
  }
  function focusSelected(){
    if(sceneHelperArgs?.activeElement){
      const box=sceneElementFrameBounds(sceneHelperArgs,modelBounds);
      if(box)return fit(camera.position.clone().sub(controls.target),box,camera.up.clone());
    }
    if(!model||!selected)return frameAll();
    const bounds=new THREE.Box3(),meshes=[];
    model.updateWorldMatrix(true,true);
    model.traverseVisible(object=>{
      if(!object.isMesh||!pickVisible(object,model))return;
      if(pickedObject?.id!=null&&modelingOwner(object)?.userData.modelingObject!==pickedObject.id)return;
      const materials=Array.isArray(object.material)?object.material:[object.material];
      if(materials.some(material=>(material.userData.sourceMaterial||material.name)===selected))
        meshes.push(object);
    });
    updateModelWorldBounds(meshes,bounds);
    if(bounds.isEmpty())return frameAll();
    fit(camera.position.clone().sub(controls.target),bounds,camera.up.clone());
  }
  function direction(view){
    if(!model)return;
    const up=topUp.toArray(),opposite=topUp.clone().negate().toArray(),vertical=[0,1,0];
    const map={top:[[0,1,0],up],bottom:[[0,-1,0],opposite],front:[up,vertical],back:[opposite,vertical],
      side:[[1,0,0],vertical],right:[[1,0,0],vertical],left:[[-1,0,0],vertical],oblique:[[1,.75,1],vertical]};
    const [vector,basis]=map[view]||map.oblique;
    alignViewport(vector,basis,view!=='oblique');
  }
  function frameAxis(axis,sign){
    if(!model)return;
    onAxisAlign?.();
    alignViewport(new THREE.Vector3().setComponent(axis,sign).toArray(),
      axis===1?topUp.clone().multiplyScalar(sign).toArray():[0,1,0],true);
  }
  function alignViewport(direction,up,ortho){
    const end=alignedCamera(cameraState(),direction,up,ortho);
    if(!animateAxes||!active||document.documentElement.dataset.motion==='reduced'||
       document.documentElement.dataset.motion!=='full'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches){
      applyCamera(end);return;
    }
    const pivot=new THREE.Vector3().fromArray(end.target),eye=new THREE.Vector3().fromArray(end.eye);
    const from=camera.quaternion.clone();
    const to=new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(
      eye,pivot,new THREE.Vector3().fromArray(end.up)));
    if(from.angleTo(to)<.00001){applyCamera(end);return;}
    axisMotion={end,pivot,from,to,distance:camera.position.distanceTo(pivot),start:performance.now()};
    scheduleFrame(false);
  }
  function advanceAxisMotion(now){
    const {end,pivot,from,to,distance,start}=axisMotion;
    const t=Math.max(0,(now-start)/180);
    if(t>=1){applyCamera(end);return;}
    camera.quaternion.copy(from).slerp(to,t*t*(3-2*t));
    camera.position.set(0,0,distance).applyQuaternion(camera.quaternion).add(pivot);
    camera.up.set(0,1,0).applyQuaternion(camera.quaternion);
    camera.updateMatrixWorld();
  }
  if(animateAxes){
    const interrupt=event=>{
      if(axisMotion&&event.target===renderer?.domElement)applyCamera(cameraState());
    };
    host.addEventListener('pointerdown',interrupt,true);
    host.addEventListener('wheel',interrupt,{capture:true,passive:true});
  }
  function projection(value){if(!renderer||orthographic===value)return;applyCamera(projectionCamera(cameraState(),value));}
  function navigate(command,amount=1){
    if(!model||orbitLocked&&(command.startsWith('orbit')||command==='opposite'))return;
    if(axisMotion)applyCamera(cameraState());
    const next=movedCamera(cameraState(),command,amount,host.clientHeight);
    if(command!=='pan'&&command!=='zoom'){applyCamera(next);return;}
    camera.position.fromArray(next.eye);
    controls.target.fromArray(next.target);
    if(command==='zoom'&&camera.isOrthographicCamera){
      camera.userData.half=next.orthoHeight/2;
      camera.zoom=1;
      syncProjection();
    }
    controls.update();
    scheduleFrame(false);
  }

  function select(name,label=null,id=null){
    const changed=selected!==name;selected=name;pickedObject=label!=null?{label,id}:null;
    if(solo&&changed&&manifest)paintMaterials();
    else scheduleFrame(false);
  }
  function pickedSurface(){
    if(!selected||!pickedObject||!doc)return null;
    return {projectId:doc.id,binding:doc.source.files?.[doc.source.reviewSource],name:selected,
      objectId:pickedObject.id,meshName:meshName(pickedObject.id),sourceLabel:pickedObject.label,objectName:doc.paint?.objectNames?.[pickedObject.label]||pickedObject.label,painted:selected===doc.source.material&&!doc.pendingTextureSet};
  }
  function sourceMaterial(target){
    if(!manifest||target.projectId!==doc.id||target.binding!==manifest.modelSha256)return null;
    for(const material of materials.get(target.name)||[]){
      const base=inspectMaterial(material,true);
      if(base&&!base.painted)return {...base,projectId:doc.id,binding:target.binding,
        ...(target.shader?{shaderInputs:shaderInputs.get(target.name)}:{})};
    }
    return null;
  }
  const uvRay=new THREE.Raycaster(),uvPointer=new THREE.Vector2();
  function materialToolContext(slot,components=false){
    if(!model||!camera||host.dataset.state!=='ready')return null;
    const {objects,surfaces,bounds}=materialToolSurfaces(previewModel||model,slot,components,doc.paint.objectNames);
    return {host,canvas:renderer.domElement,getCamera:()=>camera,objects,surfaces,bounds,scene,request,
      pick(x,y){
        const hit=pickTargetUV(x,y,true,false,components);
        return hit&&(hit.sourceMaterial||doc.source.material)===slot?hit:null;
      }};
  }
  function pickTargetUV(clientX,clientY,includeSource=false,uvOnly=false,materialTool=false){
    if(!model||!manifest||host.dataset.state!=='ready')return null;
    const rect=renderer.domElement.getBoundingClientRect();
    if(!rect.width||!rect.height)return null;
    uvPointer.set((clientX-rect.left)/rect.width*2-1,1-(clientY-rect.top)/rect.height*2);
    uvRay.setFromCamera(uvPointer,camera);
    const root=includeSource?(previewModel||model):model;
    const hit=uvRay.intersectObject(root,true).find(hit=>pickVisible(hit.object,root));
    if(!hit?.uv||!hit.face)return null;
    const material=Array.isArray(hit.object.material)?hit.object.material[hit.face.materialIndex]:hit.object.material;
    const name=material.userData.sourceMaterial||material.name;
    if(name!==doc.source.material&&(!includeSource||doc.source.format!=='glb'))return null;
    if(uvOnly)return {sourceMaterial:name,u:hit.uv.x,v:hit.uv.y};
    const uv=hit.object.geometry.getAttribute('uv');
    if(!uv)return null;
    const normal=hit.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld));
    const extent=includeSource&&name!==doc.source.material?new THREE.Box3().setFromObject(hit.object).getSize(new THREE.Vector3()).length():null;
    return {objectId:modelingOwner(hit.object.userData.original??hit.object)?.userData.modelingObject,sourceMaterial:name!==doc.source.material?name:null,extent,u:hit.uv.x,v:hit.uv.y,triangle:[hit.face.a,hit.face.b,hit.face.c].map(i=>[uv.getX(i),uv.getY(i)]),
      ...(materialTool?{mesh:hit.object,faceIndex:hit.faceIndex}:{}),point:fromView(hit.point),normal:fromView(normal)};
  }
  function focusDistanceAt(clientX,clientY,renderVisibility={}){
    if(!model||!renderer||!camera||host.dataset.state!=='ready')return null;
    const rect=renderer.domElement.getBoundingClientRect(),root=previewModel||model;
    if(!rect.width||!rect.height)return null;
    uvPointer.set((clientX-rect.left)/rect.width*2-1,1-(clientY-rect.top)/rect.height*2);
    camera.updateMatrixWorld();root.updateMatrixWorld(true);uvRay.setFromCamera(uvPointer,camera);
    for(const hit of uvRay.intersectObject(root,true)){
      if(!pickVisible(hit.object,root,true,renderVisibility))continue;
      const depth=-camera.worldToLocal(hit.point.clone()).z;
      if(depth>0)return depth;
    }
    return null;
  }
  // Blender world coordinates are authoritative for the registered UV cache.
  const fromView=({x,y,z})=>[x,-z,y];
  function viewFrame(){
    const right=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,0);
    const up=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,1);
    const normal=new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld,2);
    return {right:fromView(right),up:fromView(up),normal:fromView(normal),radius};
  }
  const toView=([x,y,z])=>new THREE.Vector3(x,z,-y);
  function projectorUV(projector){
    if(!model||!manifest||host.dataset.state!=='ready')return null;
    const center=toView(projector.center),n=toView(projector.normal).normalize();
    const front=projector.frontDepth??projector.depth;
    const ray=new THREE.Raycaster(center.clone().addScaledVector(n,front),n.clone().negate(),0,front+projector.depth);
    const hits=ray.intersectObject(model,true).sort((a,b)=>Math.abs(a.distance-front)-Math.abs(b.distance-front));
    const cutoff=projectorCutoff(projector);
    for(const {object,face} of hits){
      if(!face||!pickVisible(object,model))continue;
      const material=Array.isArray(object.material)?object.material[face.materialIndex]:object.material;
      if((material.userData.sourceMaterial||material.name)!==manifest.targetMaterial)continue;
      if(face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(object.matrixWorld)).dot(n)<=cutoff)continue;
      const {uv,position}=object.geometry.attributes;
      if(!uv)continue;
      const indices=[face.a,face.b,face.c];
      return decalChart(indices.map(i=>fromView(new THREE.Vector3().fromBufferAttribute(position,i).applyMatrix4(object.matrixWorld))),
        indices.map(i=>[uv.getX(i),uv.getY(i)]),projector);
    }
    return null;
  }
  function projectorPoint(clientX,clientY,projector){
    if(!camera||!model)return null;
    const rect=renderer.domElement.getBoundingClientRect();
    if(!rect.width||!rect.height)return null;
    uvPointer.set(2*(clientX-rect.left)/rect.width-1,1-2*(clientY-rect.top)/rect.height);
    camera.updateMatrixWorld();
    uvRay.setFromCamera(uvPointer,camera);
    const normal=toView(projector.normal).normalize();
    if(Math.abs(uvRay.ray.direction.dot(normal))<.035)return null;
    const plane=new THREE.Plane().setFromNormalAndCoplanarPoint(normal,toView(projector.center));
    const point=uvRay.ray.intersectPlane(plane,new THREE.Vector3());
    return point?fromView(point):null;
  }
  function screenPoint([x,y,z],clip=true,guide=false){
    if(!camera||!model)return null;
    const point=new THREE.Vector3(x,z,-y);
    // A projector guide can extend outside the model's tight near/far range.
    // Reject corners behind the eye and leave viewport-edge clipping to SVG.
    if(guide){
      point.applyMatrix4(camera.matrixWorldInverse);
      if(point.z>=-1e-6)return null;
      point.applyMatrix4(camera.projectionMatrix);
    }else point.project(camera);
    if(!guide&&Math.abs(point.z)>1||clip&&(Math.abs(point.x)>1||Math.abs(point.y)>1))return null;
    return [(point.x+1)*host.clientWidth/2,(1-point.y)*host.clientHeight/2];
  }
  function setSceneCursor(position){
    if(JSON.stringify(sceneCursor)===JSON.stringify(position))return;
    sceneCursor=position;
    if(position&&!cursorMark)cursorMark=createSceneCursor(host);
    updateSceneCursor();request();
  }
  function updateSceneCursor(){
    cursorMark?.update(camera,showOverlays&&model?sceneCursor:null,viewWidth,viewHeight,cameraSignature);
  }
  function cursorPointAt(clientX,clientY){
    if(!model||host.dataset.state!=='ready')return null;
    const rect=renderer.domElement.getBoundingClientRect(),root=previewModel||model;
    if(!rect.width||!rect.height)return null;
    uvPointer.set((clientX-rect.left)/rect.width*2-1,1-(clientY-rect.top)/rect.height*2);
    root.updateMatrixWorld(true);camera.updateMatrixWorld();
    uvRay.setFromCamera(uvPointer,camera);
    for(const hit of uvRay.intersectObject(root,true)){
      let object=hit.object;
      while(object&&object!==root&&object.visible)object=object.parent;
      if(object===root&&root.visible)return fromView(hit.point);
    }
    const plane=new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()),controls.target);
    const point=uvRay.ray.intersectPlane(plane,new THREE.Vector3());
    return point?fromView(point):null;
  }
  // Keep the native texture and its mip chain resident. A temporary map
  // must not replace the 4K base required by patchLivePaintProxy.
  function showInterimPaint(pixels,revision){
    if(!model||!active||disposed||!livePaint||doc?.revision!==revision||playingTexture()||
       inspectionChannel||maskPreview||pathTracer?.enabled()||['solid','wire'].includes(displayMode)||
       textureLayout(doc,doc.source.material).tiles.length)return;
    interimPaint?.restore();
    const {maps}=updateLivePaintTextures(null,512,activePaintChannels(doc.paint),space=>createLiveTexture(space,512));
    const restore=()=>{
      if(interimPaint?.maps!==maps)return;
      interimPaint=null;
      if(model&&!disposed)paintMaterials();
      for(const map of Object.values(maps))map.dispose();
    };
    interimPaint={maps,restore};
    try{
      fillLivePaintTextures(pixels,512,maps);
      for(const map of Object.values(maps))map.needsUpdate=true;
      paintMaterials();
      return restore;
    }catch(error){restore();throw error;}
  }
  function releaseLivePaint(){
    budget.claimColor(0);
    interimPaint?.restore();
    colorJob=null;delete host.dataset.textureColor;
    cancelProxy();
    if(!livePaint)return false;
    for(const map of new Set(Object.values(livePaint)))map.dispose();
    livePaint=null;paintFrame=null;liveUsageKey='';pager.source(doc?.source?.material,null,null);
    clearRenderedPaint();
    return true;
  }
  function showLivePaint(pixels,size,solo,metadata={}){
    savedPaint=pixels?[pixels,size,solo,{...metadata,samePixels:false}]:null;
    if(!animationPaint)applyLivePaint(pixels,size,solo,metadata);
  }
  function applyLivePaint(pixels,size,solo,metadata={},fallback=false,keepColor=false){
    holdDetailUntil=0;
    interimPaint?.restore();
    colorJob=null;
    cancelProxy();
    if(!pixels){
      if(releaseLivePaint()&&model)paintMaterials();
      return;
    }
    if(!model)return;
    claimPrimaryColor();
    // A metadata-only revision must not replace a sharp color map with a proxy.
    if(metadata.samePixels&&livePaint&&(paintFrame?.size===size||!playingTexture()&&livePaint.color.image.width===size)){
      paintFrame={...paintFrame,revision:metadata.revision,draft:metadata.draft===true};
      const usage=liveBindingKey(activePaintChannels(doc.paint),livePaint.scalar.image.width!==size);
      if(usage!==liveUsageKey){liveUsageKey=usage;paintMaterials();}else request();
      return;
    }
    const original=size,raw=pixels;
    if(size>512&&!solo&&!playingTexture()){
      size=requestedSize(size,!!metadata.draft);
      if(size!==original){
        if(!fallback&&active&&nativeColorAllowed(original,textureLayout(doc,doc.source.material),metadata.draft)
            &&budget.fitsColor(original,size,livePaint)){
          const job=proxyJob={size,initial:true};
          void prepareProxy(job);
          return;
        }
        const reduce=()=>reduceMaterial(raw,original,size);
        pixels=viewportCache?viewportCache.reduced(metadata.cacheFrame,size,reduce):reduce();
      }
    }
    const create=colorSpace=>createLiveTexture(colorSpace,size);
    const channels=activePaintChannels(doc.paint);
    const {maps,changed}=updateLivePaintTextures(livePaint,size,channels,create);
    livePaint=maps;
    fillLivePaintTextures(pixels,size,livePaint,solo,keepColor);
    publishLivePaint(raw,original,size,metadata,channels,changed,keepColor);
  }
  function publishLivePaint(raw,original,size,metadata,channels,changed,keepColor=false,patched=false){
    pager.source(doc.source.material,livePaint,raw,original);
    if(changed)scheduleSlotDetail();
    host.dataset.textureProxy=String(size);
    host.dataset.textureColor=String(livePaint.color.image.width);
    paintFrame={revision:metadata.revision,size,draft:metadata.draft===true,
      source:typeof WeakRef==='function'?new WeakRef(raw):null,detailKey:metadata.cacheFrame?.request.detailKey};
    for(const map of Object.values(livePaint)){
      if(keepColor&&map===livePaint.color)continue;
      if(patched&&!map.updateRanges.length)continue;
      if(!patched)map.clearUpdateRanges();
      map.needsUpdate=true;
    }
    syncOcclusionView(livePaint.scalar);
    const usage=liveBindingKey(channels,size!==original);
    if(changed||usage!==liveUsageKey){liveUsageKey=usage;paintMaterials();}else request();
  }
  function createLiveTexture(colorSpace,size,height=size){
    const map=new THREE.DataTexture(new Uint8Array(size*height*4),size,height,THREE.RGBAFormat);
    map.colorSpace=colorSpace;
    map.magFilter=THREE.LinearFilter;
    map.minFilter=THREE.LinearMipmapLinearFilter;
    map.generateMipmaps=true;
    map.anisotropy=Math.min(8,renderer.capabilities.getMaxAnisotropy());
    return map;
  }
  function showMaskCanvas(canvas){
    if(!canvas){maskPreview?.dispose();maskPreview=null;if(model)paintMaterials();return;}
    if(!maskPreview||maskPreview.image!==canvas){
      maskPreview?.dispose();maskPreview=new THREE.CanvasTexture(canvas);
      maskPreview.flipY=false;maskPreview.colorSpace=THREE.SRGBColorSpace;
      if(model)paintMaterials();
    }
    maskPreview.needsUpdate=true;request();
  }
  // Inspection covers the whole model, including channels present only on
  // a secondary material. Cache immutable saved stacks between view updates.
  const slotInspectionChannels=new WeakMap();
  function inspectionChannels(paint){
    const channels=new Set([...activePaintChannels(paint),...sourceChannels]);
    for(const [name,stack] of Object.entries(paint.textureSets??{})){
      if(!materials.has(name))continue;
      let active=slotInspectionChannels.get(stack);
      if(!active){active=activePaintChannels(stack);slotInspectionChannels.set(stack,active);}
      for(const key of active)channels.add(key);
    }
    for(const [name,layout] of Object.entries(paint.textureLayout??{})){
      if(!materials.has(name))continue;
      for(const tile of layout.tiles)for(const key of Object.keys(tile.maps??{}))channels.add(key);
    }
    return Object.keys(channelSpecs).filter(key=>channels.has(key));
  }
  function clearChannelPreview(){
    inspectionMap?.dispose();inspectionMap=null;inspectionChannel='';
  }
  function showChannelPreview(frame,channel){
    if(!model)return false;
    if(!frame&&doc.pendingTextureSet&&Object.hasOwn(channelSpecs,channel)){
      // A source slot has no live paint buffer until its first edit.
      clearChannelPreview();inspectionChannel=channel;paintMaterials();return true;
    }
    if(!frame||!Object.hasOwn(channelSpecs,channel)){
      if(inspectionChannel){clearChannelPreview();paintMaterials();}
      return false;
    }
    const {pixels,request:{size}}=frame;
    if(channel==='color')clearChannelPreview();
    else{
      const scalar=scalarInspectionComponent[channel]&&livePaint?.scalar.image.width===size&&livePaint.scalar;
      const packed=inspectionMap?.userData.scalarVersion!==undefined;
      if(inspectionMap?.image.width!==size||(scalar?inspectionMap.image.data!==scalar.image.data:packed)){
        inspectionMap?.dispose();
        const data=scalar?scalar.image.data:new Uint8Array(size*size*4);
        inspectionMap=new THREE.DataTexture(data,size,size,THREE.RGBAFormat);
        inspectionMap.colorSpace=THREE.SRGBColorSpace;
        inspectionMap.magFilter=THREE.LinearFilter;inspectionMap.minFilter=THREE.LinearFilter;
      }
      if(scalar){
        if(inspectionMap.userData.scalarVersion!==scalar.version){
          inspectionMap.userData.scalarVersion=scalar.version;
          inspectionMap.needsUpdate=true;
        }
      }else{
        renderChannel(pixels,size,channel,inspectionMap.image.data);
        inspectionMap.needsUpdate=true;
      }
    }
    inspectionChannel=channel;
    paintMaterials();return true;
  }
  function shade(flat) {
    unlit = flat;
    if (!model) return;
    bindShading();
    paintMaterials();
  }
  function bindShading(){
    model.traverse(object => {
      if (!object.isMesh) return;
      const list = unlit ? object.userData.viewportUnlitMaterials : object.userData.viewportOriginalMaterials;
      const display=material=>glassVariants.get(material)??material;
      object.material = list.length === 1 ? display(list[0]) : glassVariants.size?list.map(display):list;
    });
    previewModel?.traverse(object=>{if(object.isMesh&&object.userData.original?.isMesh)object.material=object.userData.original.material;});
  }
  function setDisplay(mode,nextXray,inspectMask,creases=false,orientation=false){
    wireCreases=creases;
    faceOrientation=orientation;
    if(displayMode!==mode||xray!==nextXray){
      displayMode=mode;xray=nextXray;host.toggleAttribute('data-xray',xray);
      if(mode!=='solid'||xray){solidOutline?.dispose();solidOutline=null;}
      for(const m of [solidMaterial,solidFlatMaterial]){
        m.opacity=xray ? .22 : 1;m.transparent=xray;m.depthWrite=!xray;m.needsUpdate=true;
      }
      faceMaterial.uniforms.alpha.value=xray ? .35 : 1;
      faceMaterial.transparent=xray;faceMaterial.depthWrite=!xray;faceMaterial.needsUpdate=true;
    }
    if(unlit!==inspectMask)shade(inspectMask);
    request();
  }
  function cameraState() {
    return {projection:camera.isOrthographicCamera?'orthographic':'perspective',eye:camera.position.toArray(),target:controls.target.toArray(),up:camera.up.toArray(),fov:camera.isPerspectiveCamera?camera.getEffectiveFOV():perspectiveFov,orthoHeight:camera.isOrthographicCamera?(camera.top-camera.bottom)/camera.zoom:camera.position.distanceTo(controls.target)*2*Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()/2))};
  }
  function applyCamera(data) {
    if (!renderer || !data) return;
    const values = [...data.eye, ...data.target, ...data.up, data.fov, data.orthoHeight];
    if (!values.every(Number.isFinite)) throw Error('Invalid viewport camera');
    axisMotion=null;
    orthographic = data.projection === 'orthographic';
    perspectiveFov=data.fov;
    camera = orthographic ? new THREE.OrthographicCamera(-1, 1, 1, -1, .001, radius * 200) : new THREE.PerspectiveCamera(data.fov, 1, .001, radius * 200);
    camera.position.fromArray(data.eye);
    camera.up.fromArray(data.up);
    camera.userData.half = data.orthoHeight / 2;
    bindControls(new THREE.Vector3(...data.target));
    elementGizmo?.setCamera(camera);
    (localUI?host.querySelector('[data-vp-ortho]'):document.getElementById('vp-ortho'))?.setAttribute('aria-pressed', String(orthographic));
    syncProjection();
    scheduleFrame(false);
  }
  function setFov(nextFov){
    if(!camera||!camera.isPerspectiveCamera||!Number.isFinite(nextFov))return;
    const clamped=Math.max(5,Math.min(120,nextFov));
    if(Math.abs(camera.fov-clamped)<1e-4)return;
    camera.fov=clamped;
    camera.updateProjectionMatrix();
    scheduleFrame(false);
  }
  return {
    showPreviewModel,fittedCamera,
    selectPreviewObject(object){
      if(!previewOnly||!model)return;
      const selected=Array.isArray(object)?object.filter(mesh=>mesh.isMesh&&mesh.parent?.parent===model):
        object?.parent===model?[object]:[];
      setObjectOutline(selected,null,selected.at(-1));
    },
    viewMoving:()=>!!axisMotion,
    // Offscreen captures cannot wait for a visible editor's progressive previews.
    async prepareSequenceMaterials(read,size){
      const target=doc;
      for(const [name,entry] of slotTextures){
        const pixels=await read(name,size);
        if(disposed||doc!==target)throw Error('场景已改变');
        applySlotFrame(name,entry,{pixels,request:{size,revision:doc.revision}});
      }
      if(originalBinding(manifest)&&!doc.textureSetName&&!savedPaint)return;
      const pixels=await read(doc.textureSetName,size);
      if(disposed||doc!==target)throw Error('场景已改变');
      showLivePaint(pixels,size,null,{revision:doc.revision});
    },
    slotPreviewPending:()=>!!proxyJob?.initial||!!(colorJob&&!colorJob.failed)||!!slotTask||slotTimer!==null||
      [...slotTextures.values()].some(entry=>entry.view.pendingFrame()),
    projectorUV,projectorPoint,
    textureSources(){
      return new Map([...textureSources].map(([name,source])=>[name,{...source,
        colorSize:source.colorLoaded?this.uvImageSize(name,'color',true):null,
        normalSize:source.normalLoaded?this.uvImageSize(name,'normal',true):null}]));
    },
    paintSurface(){
      if(!model||!camera||host.dataset.state!=='ready')throw Error('请等待模型载入');
      model.updateMatrixWorld(true);
      return {root:model,material:manifest.targetMaterial,visible:node=>pickVisible(node,model)};
    },
    simulationSurface(){
      const {root,visible}=this.udimSurface();
      return {root,visible,scene,request,valid:()=>active&&root===(previewModel||model)&&!pathTracer?.enabled()};
    },
    udimSurface(){
      if(!model||!camera||host.dataset.state!=='ready')throw Error('请等待模型载入');
      if(pathTracer?.enabled())throw Error('请先切换至实时材质预览');
      const root=previewModel||model;
      return {root,camera,visible:node=>pickVisible(node,root)};
    },
    animationBindData:async clip=>{
      const {bindData}=await import('./animation-rig-data.mjs');
      return bindData(previewModel||model,clip);
    },
    animationBounds:target=>bindingBounds(previewModel||model,target),
    manageWeights:(bones,object,options)=>{
      const meshes=name=>bindMeshes(previewModel||model,name);
      return manageWeights(bones,object,meshes(object),options,options.action==='transfer'?meshes(options.target):null);
    },
    automaticWeights:(bones,target,blend)=>automaticWeights(bindMeshes(previewModel||model,target),bones,target,blend),
    animationBrush:(item,shape,settings)=>vertexBrush({root:previewModel||model,canvas:renderer.domElement,getCamera:()=>camera,overlay,
      posed:draw=>drawPose(previewModel||model,materials,modelBounds,pose,draw),
      update:bones=>{
        if(!pose)return;
        const byId=new Map(bones.map(b=>[b.id,b]));
        pose=pose.map(p=>p.kind==='bone'?{...p,binding:byId.get(p.target)}:p);
        request();
      }
    },item,shape,settings),
    hullObjects:()=>hullObjects(previewModel||model),
    setOverlap:overlap.set,
    // Includes untouched GLB slots with UVs, even before a paint stack exists.
    uvMaterials:()=>shaderInputs.keys(),
    uvImageSize(name,channel,exact=false){
      // Read the imported maps, never the live viewport proxies.
      const key={color:'map',metallic:'metalnessMap',roughness:'roughnessMap',normal:'normalMap',
        emission:'emissiveMap',ao:'aoMap',alpha:'alphaMap',height:'bumpMap'}[channel];
      for(const material of materials.get(name)??[]){
        const base=materialState.get(material),image=(exact?base?.[key]:base?.[key]??base?.map??base?.normalMap)?.image;
        if(image?.width&&image.height)return [image.naturalWidth||image.width,image.naturalHeight||image.height];
      }
      return null;
    },
    uvColorImage(name){
      // Untouched slots can display the original raster directly.
      // Factors, marks and nonstandard maps need the compositor instead.
      if(doc?.paint.sourceMaterials?.[name])return null;
      for(const material of materials.get(name)??[]){
        const base=materialState.get(material),map=base?.map,image=map?.image;
        if(!image?.width||!image.height||map.flipY||base.color?.getHex()!==0xffffff)continue;
        if(image instanceof ImageBitmap||image instanceof HTMLImageElement||image instanceof HTMLCanvasElement)return image;
      }
      return null;
    },
    prepareSimulation,animationMaterials:()=>Array.from(materials.keys()),animationSettings:()=>({manualClip,displaySettings,restrictions:renderOptions?.restrictions}),animationTools,animationFrame,flushPlayback,beginAnimationExport,setAnimationPaint,readViewSettings,setViewSetting,setTextureView,meshName,materialUsers:()=>materialUsers,observeMaterialFrame,setDisplayColorPreference(value){displayColorPreference=value;colorWatcher?.setPreference(value);},showChannelPreview,beginSourcePreview,inspectionChannels,pickedSurface,sourceMaterial,pickSceneHelper,hoverSceneHelper,syncSceneHelpers,isElementGizmoBusy:()=>!!(tools3D?.busy()||elementGizmo?.isDragging()||elementGizmo?.isHovered()),setFov,readCamera:()=>camera&&cameraState(),
    dispose(){
      if(disposed)return;
      pager.dispose();reportMaterialFrame('');
      disposed=true;sequence++;textureSequence++;active=false;
      stopBudgetWatch();
      if(frame!==null)viewportClock.cancel(frame);
      clearTimeout(bufferResize);resizeObserver?.disconnect();stopWatchingScale?.();
      colorWatcher?.dispose();controls?.dispose();tools3D?.dispose();
      pathTracer?.dispose();disposeModel();objectOutline?.dispose();
      elementGizmo?.dispose();sceneHelpers?.dispose();environment?.dispose();
      solidOutline?.dispose();solidMaterial.dispose();solidFlatMaterial.dispose();faceMaterial.dispose();wireDisplay.dispose();
      // An editor owns its canvas. Release the drawing buffer and driver
      // resources on permanent removal, not when hiding a still-live area.
      renderer?.dispose();renderer?.forceContextLoss();
      renderer?.domElement.remove();cursorMark?.remove();
    },
    canRetain:()=>!!renderer&&!renderer.getContext().isContextLost()&&renderer.info.render.triangles<300000&&
      renderer.info.memory.geometries<1000&&host.dataset.state==='ready',
    modelingContext,materialToolContext,applyCamera,navigate,pickTargetUV,focusDistanceAt,viewFrame,screenPoint,focusSeam,setSceneCursor,cursorPointAt,showLivePaint,showInterimPaint,previewSlotEdit,showMaskCanvas,setExcludedObjects,setRenderPreview,renderPreviewState:()=>pathTracer?.state(),setDisplay,setOverlays,
    mipInfo(){
      if(!renderer||!materials.size)throw Error('请先载入模型');
      return {slots:[...materials.keys()],maxBytes:maxMipBytes,maxSize:Math.min(8192,renderer.capabilities.maxTextureSize)};
    },
    applyMips(chains){
      const caps=renderer.capabilities;
      mipPreview.apply(chains,materials,caps.maxTextureSize,caps.getMaxAnisotropy());
      request();
    },
    clearMips(){mipPreview.clear();request();},
    previewSlots(){
      if(!renderer||!materials.size||host.dataset.state!=='ready')throw Error('请先载入模型');
      const slots=[];
      for(const [name,uses] of materials){
        const material=uses.values().next().value;
        if(!material)continue;
        slots.push({name,channels:channelMetadata(channelBindings(material))});
        if(slots.length>=128)break;
      }
      return {slots,total:materials.size,revision:doc.revision};
    },
    setPreviewSplit(fraction){
      if(previewSplit!==fraction){previewSplit=fraction;scheduleFrame(false);}
    },
    setPreviewAdapter(id,values){
      if(!id){previewSplit=undefined;host.removeAttribute('data-trace-reference');}
      if(id!==adapters.id)delete host.dataset.previewBackend;
      adapters.select(id,values);scheduleFrame(false);
    },
    setEnvironment(raw){displaySettings=sceneOptions(raw);syncEnvironment();},capture(){if(!renderer||!camera||host.dataset.state!=='ready')throw Error('请等待模型载入');const w=host.clientWidth,h=host.clientHeight;if(w>=2&&h>=2)syncDrawingBuffer(w,h);updateDepthRange();sceneHelpers?.setSuppressed(true);elementGizmo?.sync({visible:false});try{renderObserved();notifyCamera();return renderer.domElement.toDataURL('image/png');}finally{sceneHelpers?.setSuppressed(false);refreshSceneHelpers();request();}},getRenderSettings(samples=64){if(!manifest||host.dataset.state!=='ready'||!camera)throw Error('请等待三维模型与贴图载入');const aspect=host.clientWidth/Math.max(host.clientHeight,1),width=Math.round(Math.min(1200,1200*aspect)),height=Math.round(width/aspect);const match=manifest.textureUrl?.match(/\/jobs\/([^/]+)\/files\//);return {samples,width:Math.max(128,width),height:Math.max(128,Math.min(2048,height)),textureJobId:match?.[1]||null,camera:cameraState()};},loadProject,focusSelected,setActive(value){active=value;pageInactiveSlots();if(!value)reportMaterialFrame('');
    for(const entry of slotTextures.values()){entry.view.setVisible(value);if(value)entry.view.refresh();}
    if(!active&&axisMotion)applyCamera(axisMotion.end);else request();},fit:frameAll,direction,projection,select,setWireframe(value){wireframe=value;paintMaterials();},setUnlit:shade,setSolo(value){solo=value;paintMaterials();},syncDocument,async setTextureSource(source){textureOverride=source;await this.refreshTexture();},async reload(){if(doc)return loadProject(doc);},async refreshTexture(){if(!doc||!manifest||host.dataset.state==='error')return;const token=sequence,textureToken=++textureSequence;try{const r=await fetch(`/api/projects/${doc.id}/viewport`);if(!r.ok)throw Error('贴图来源请求失败');const next=resolvedTexture(await r.json());if(token!==sequence||textureToken!==textureSequence)return;if(next.status==='ready'&&(next.textureUrl!==manifest.textureUrl||JSON.stringify(next.materialUrls)!==JSON.stringify(manifest.materialUrls)))await applyTexture(next,token,textureToken);else{manifest=next;textureStatus();}}catch(e){state('贴图更新失败：'+e.message,'error');}},getState(){return {projectId:doc?.id,modelRadius:radius,meshCount:host.dataset.meshes,frames:frameCount,clipping:camera?{near:camera.near,far:camera.far}:null,selected,wireframe,unlit,orthographic,position:camera?.position.toArray(),materialUrls:manifest?.materialUrls,textureUrl:manifest?.textureUrl,textureRevision:manifest?.textureRevision};}};
}
