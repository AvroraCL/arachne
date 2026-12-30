import {simulatedSurface} from './animation-simulation.mjs';
import {installMotion} from './trace-motion.mjs';
import {createTemporalResolve,jitter,useTraceHistory,traceScale} from './trace-temporal.mjs';
import {lightingFields,sameTraceProject} from './lighting-state.mjs';
import {captureSamples,installTraceGuides} from './trace-guides.mjs';
import {useRenderTextureAtlas} from './render-texture-atlas.mjs';
import {createTraceWorld} from './trace-world.mjs';
import {traceTileCache} from './trace-tiles.mjs';
import {traceMaterialRevisions} from './trace-material-state.mjs';
import {traceGeometryRevisions} from './trace-geometry-state.mjs';
import {worldKey} from './world-texture.mjs';
import * as THREE from 'three';
import {createPathTracingEngine} from './path-tracing-engine.mjs';
import {stableTraceSamples,isolateTraceDraft} from './trace-sampling-sequence.mjs';
import {createStudioGround,placeStudioGround,studioGroundVisible,studioTraceCamera,installStudioFloor,syncStudioFloor,projectLightRig,projectEnvironment} from './path-trace-lighting.mjs';
import {renderAppearanceDefaults} from './render-appearance.mjs';
import {completedPathTraceTarget,drawPathTrace,setPathTraceDisplay} from './path-trace-display.mjs';
import {renderLightingDefaults} from './render-lighting.mjs';
import {applyProjectLens} from './path-trace-camera.mjs';
import {viewportConvergence} from './viewport-sampling.mjs';
import {createViewportAdaptiveSampler} from './viewport-adaptive-sampler.mjs';
import {projectTone} from './path-trace-lighting.mjs';
import {restoreTraceAlpha} from './path-trace-display.mjs';
import {createViewportDenoiser,loadFilter} from './viewport-oidn.mjs';
import {viewportTraceFrame,viewportTraceScale,viewportTracePause} from './uv-selection-geometry.mjs';

const off={phase:'off',text:'',retry:false};

export function createViewportPathTracer({renderer,host,request,accumulate=request,onStatus}){
  let options={enabled:false},status=off,engine=null,loading=false,failed=false,disposed=false;
  let world,textureAtlas,motion,resolve,neural,phase=0;
  let scene=null,sceneRoot=null,library=null,environment=null,environmentKey='',ground=null,lights=[],meshSignature='',materialSignature='',lightingSignature='',renderAppearance=null;
  let previousCamera=null,lensCamera=null,lensKey='',previousLensKey='',presented=null;
  let denoiseMaterial=null,denoiseStart=Infinity,adaptiveSampler=null,holdoutMaterial=null;
  let ai=null,offlineFilter=null,staging=null,denoisedTexture=null;
  const surfaces=new WeakMap();
  const geometryRevision=traceGeometryRevisions(surfaces);
  let autoClip=true;
  const cameraWorld=new THREE.Matrix4(),cameraProjection=new THREE.Matrix4(),drawingSize=new THREE.Vector2();

  function publish(phase,text='',samples=0){
    if(phase!=='off')host.dataset.renderSamples=String(samples);
    if(status.phase===phase&&status.text===text)return;
    status={phase,text,retry:phase==='error'};
    if(phase==='off'){
      delete host.dataset.renderPhase;
      delete host.dataset.renderBackend;
      delete host.dataset.renderSamples;
      delete host.dataset.renderResolution;
      delete host.dataset.renderDenoised;
      delete host.dataset.renderConverged;
      delete host.dataset.renderHoldout;
    }else{
      host.dataset.renderBackend='path-tracer';
      host.dataset.renderPhase=phase;
    }
    onStatus(status);
  }

  const tiled=traceTileCache();
  const materialRevision=traceMaterialRevisions();
  // Keep only a short-lived viewport cache. A changed model, device pressure,
  // context loss or disposal must invalidate even an in-flight import.
  let expiry,generation=0;
  function retire(){
    clearTimeout(expiry);
    expiry=setTimeout(()=>{if(!options.enabled)release();},30000);
  }
  function release(){
    clearTimeout(expiry);
    generation++;
    loading=false;
    neural?.dispose();neural=null;
    motion?.dispose();motion=null;resolve?.dispose();resolve=null;phase=0;
    world?.dispose();world=null;
    textureAtlas?.dispose();textureAtlas=null;
    tiled.prune(true);
    offlineFilter?.dispose();offlineFilter=staging=null;
    denoisedTexture?.dispose();denoisedTexture=null;
    ai?.dispose();ai=null;
    adaptiveSampler?.dispose();
    engine?.dispose();
    denoiseMaterial?.dispose();
    holdoutMaterial?.dispose();
    environment?.dispose();
    ground?.geometry.dispose();
    ground?.material.dispose();
    engine=scene=sceneRoot=library=environment=ground=renderAppearance=previousCamera=lensCamera=null;
    presented=null;
    denoiseMaterial=null;
    holdoutMaterial=null;
    adaptiveSampler=null;
    denoiseStart=Infinity;
    lights=[];
    sequence=false;lastHdr=undefined;
    meshSignature=materialSignature=lightingSignature=environmentKey=previousLensKey='';
  }

  function fail(error){
    release();
    failed=true;
    delete host.dataset.renderResolution;
    delete host.dataset.renderDenoised;
    delete host.dataset.renderConverged;
    publish('error','路径追踪不可用，'+error.message);
  }

  function prepare(offline=false,warm=null){
    if(loading||failed)return;
    loading=true;
    const ticket=generation;
    if(!warm)publish('loading','路径追踪，正在准备');
    return createPathTracingEngine(renderer).then(({engine:prepared,library:backend})=>{
      if(disposed||ticket!==generation||(!options.enabled&&!warm)){prepared.dispose();return;}
      engine=prepared;
      if(!offline){
        stableTraceSamples(engine);
        isolateTraceDraft(engine);
      }
      world=createTraceWorld(engine);
      library=backend;
      engine.tiles.set(2,2);
      // One untiled, quarter-size sample follows each new camera pose. Keep it
      // visible until every tile of the first full-resolution sample is ready.
      engine.dynamicLowRes=true;
      engine.lowResScale=.25;
      engine.rasterizeSceneCallback=()=>{}; // The viewport draws its own loading fallback.
      const drawRaw=engine.renderToCanvasCallback;
      engine.renderToCanvasCallback=(target,renderer,quad)=>{
        target=adaptiveSampler?.image()||completedPathTraceTarget(engine);
        const filtered=ai?.texture(target,engine.samples);
        quad.material.map=filtered||target.texture;
        if(filtered||engine.samples<denoiseStart){drawRaw(target,renderer,quad);return;}
        if(!denoiseMaterial){
          denoiseMaterial=new library.DenoiseMaterial({
            sigma:1.25,kSigma:1.6,threshold:.10,
            premultipliedAlpha:renderer.getContextAttributes().premultipliedAlpha
          });
          // The filter accumulates premultiplied colors. Tone-map straight RGB
          // before the shader applies the canvas's premultiplied alpha.
          denoiseMaterial.fragmentShader=denoiseMaterial.fragmentShader.replace(
            '#include <tonemapping_fragment>',
            'gl_FragColor.rgb /= max(gl_FragColor.a, 0.00001);\n#include <tonemapping_fragment>'
          );
        }
        const rawMaterial=quad.material;
        setPathTraceDisplay(denoiseMaterial,renderAppearance||renderAppearanceDefaults,true);
        denoiseMaterial.map=target.texture;
        quad.material=denoiseMaterial;
        try{drawRaw(target,renderer,quad);}
        finally{quad.material=rawMaterial;}
      };
      scene=new THREE.Scene();
      ground=createStudioGround();
      if(warm&&!options.enabled){
        warm();
        retire();
      }
    }).catch(error=>{
      if(disposed||ticket!==generation)return;
      if(options.enabled)fail(error);
      else release();
    }).finally(()=>{
      if(ticket!==generation)return;
      loading=false;
      if(!disposed&&options.enabled)request();
    });
  }

  function setupLighting(settings,bounds,sourceLights,imported,project){
    const center=bounds.getCenter(new THREE.Vector3());
    const radius=Math.max(bounds.getSize(new THREE.Vector3()).length()/2,.001);
    const lighting=project?.lighting||renderLightingDefaults;
    const key=project?(lighting.world?worldKey(lighting.world,environmentKey):'project:'+lighting.environmentColor):'viewport';
    scene.backgroundIntensity=2**(project?.lighting?.world?.backgroundEv||0);
    if(key!==environmentKey){
      environment?.dispose();
      environmentKey=key;
      environment=project?projectEnvironment(library,lighting):new library.GradientEquirectTexture(64);
      if(!project){
        environment.topColor.set('#acb6c8');environment.bottomColor.set('#4a4a4a');environment.update();
      }
      scene.environment=environment;
    }
    for(const light of lights)light.removeFromParent();
    if(project){
      scene.environmentIntensity=lighting.environmentStrength;
      scene.background=project.transparent?null:lighting.world?.background?environment:new THREE.Color(lighting.environmentColor);
      lights=projectLightRig(lighting,center,radius);
      for(const source of imported){
        const light=source.clone(false);
        light.matrixAutoUpdate=false;
        light.matrix.copy(source.matrixWorld);
        if(source.target){
          source.target.getWorldPosition(light.target.position);
          light.target.updateMatrixWorld(true);
        }
        lights.push(light);
      }
    }else{
      scene.environmentIntensity=settings.environmentStrength;
      scene.background=settings.background==='solid'?new THREE.Color(settings.backgroundColor):null;
      lights=sourceLights.map(source=>{
        const light=new THREE.RectAreaLight(source.color,source.intensity*.65,radius*1.3,radius*.9);
        light.position.copy(source.position);
        light.lookAt(center);
        return light;
      });
    }
    for(const light of lights)scene.add(light);
    if(project){
      if(studioGroundVisible(lighting,project.transparent))placeStudioGround(ground,bounds,lighting.ground.color);
    }else placeStudioGround(ground,bounds,settings.groundColor,settings.groundRoughness,settings.groundHeight-.003);
  }

  function meshOwnerName(object,root){
    for(let cursor=object;cursor&&cursor!==root;cursor=cursor.parent){
      const label=cursor.userData?.original?.userData?.modelingLabel||cursor.userData?.modelingLabel||cursor.name;
      if(label)return label;
    }
    return '';
  }

  let sequenceLights=[],sequence=false,lastHdr;
  function syncScene(root,camera,bounds,settings,sourceLights,project=options.project){
    world.sync(project?.lighting,root,project?.seconds,project?.trail);
    textureAtlas??=useRenderTextureAtlas(engine,renderer,null,{shared:true,sequence});
    const meshes=[],imported=[];
    const excludedSet=new Set(options.restrictions?.excluded||[]);
    const holdoutSet=new Set(options.restrictions?.holdout||[]);
    if(holdoutSet.size)host.dataset.renderHoldout='1';
    else delete host.dataset.renderHoldout;
    const showGround=project?studioGroundVisible(project.lighting,project.transparent):settings.ground;
    root.updateWorldMatrix(true,true);
    root.traverseVisible(object=>{
      if(object.isMesh){
        if(object.layers.mask===0)return;
        const ownerName=meshOwnerName(object,root);
        if(excludedSet.size&&excludedSet.has(ownerName))return;
        const resolve=m=>tiled.resolve(m,object.geometry);
        const material=Array.isArray(object.material)?object.material.map(resolve):resolve(object.material);
        meshes.push({mesh:object,material,holdout:holdoutSet.has(ownerName)});
      }else if(project&&(object.isDirectionalLight||object.isSpotLight||object.isPointLight||object.isRectAreaLight))imported.push(object);
    });
    const surface=simulatedSurface(root);
    if(surface){
      surface.updateWorldMatrix(true,false);
      meshes.push({mesh:surface,material:surface.material,holdout:false});
    }
    tiled.prune();
    if(!meshes.length&&!showGround)return false;
    if(project)sequenceLights=imported;
    const nextMesh=JSON.stringify([showGround?[project?project.lighting.ground:[settings.groundColor,settings.groundHeight,settings.groundRoughness],bounds.min,bounds.max]:null,meshes.map(({mesh,material,holdout})=>[
      mesh.id,geometryRevision(mesh),mesh.matrixWorld.elements,
      holdout?'holdout':[material].flat().map(material=>material.id)
    ])]);
    const materials=[...new Set(meshes.flatMap(({material,holdout})=>holdout?[]:material))];
    // The same 2K HDR can otherwise be stringified into 11 MB on every frame.
    const hdr=project?.lighting?.world?.hdr;
    const rig=lightingFields(project?.lighting);
    const nextLighting=JSON.stringify([bounds.min,bounds.max,project?[rig,project.transparent,
      imported.map(light=>[light.id,light.matrixWorld.elements,light.intensity,light.color])]:
      [settings.environmentStrength,settings.background,settings.backgroundColor,sourceLights.map(light=>[light.position,light.intensity])]]);
    const lightingChanged=nextLighting!==lightingSignature||lastHdr!==hdr;
    lastHdr=hdr;
    if(lightingChanged||nextMesh!==meshSignature&&showGround){
      setupLighting(settings,bounds,sourceLights,imported,project);
      lightingSignature=nextLighting;
    }
    // Ground color and roughness are assigned by setupLighting, so include
    // the receiver only after placement, even when its identity is unchanged.
    if(showGround)materials.push(ground.material);
    const nextMaterial=materials.map(materialRevision).join(',');
    const rebuild=nextMesh!==meshSignature;
    if(rebuild){
      for(const child of [...scene.children])if(child.isMesh)child.removeFromParent();
      for(const {mesh,material,holdout} of meshes){
        let mat=material;
        if(holdout){
          if(!holdoutMaterial){
            holdoutMaterial=new THREE.MeshStandardMaterial({color:0x000000,roughness:1,metalness:0});
            holdoutMaterial.matte=true;
          }
          mat=holdoutMaterial;
        }
        let surface=surfaces.get(mesh);
        if(!surface){surface=new THREE.Mesh(mesh.geometry,mat);surfaces.set(mesh,surface);}
        surface.geometry=mesh.geometry;surface.material=mat;
        surface.matrixAutoUpdate=false;
        surface.matrix.copy(mesh.matrixWorld);
        scene.add(surface);
      }
      if(showGround)scene.add(ground);
      if(meshSignature){
        // Moving an object does not invalidate the other GPU tables. Keep
        // dynamic sources and imported lights on the full refresh path.
        const reuse=nextMaterial===materialSignature&&!materials.some(m=>
          Object.values(m).some(value=>value?.isVideoTexture||value?.isRenderTargetTexture));
        engine.setFrame(scene,tracingCamera(camera),reuse,!lightingChanged&&!imported.length);
      }else engine.setScene(scene,tracingCamera(camera));
      syncStudioFloor(engine,showGround?ground:null);
      meshSignature=nextMesh;
    }else{
      if(lightingChanged){
        scene.updateMatrixWorld(true);
        engine.updateEnvironment();
        engine.updateLights();
      }
      if(nextMaterial!==materialSignature)engine.updateMaterials();
    }
    materialSignature=nextMaterial;
    syncCamera(camera,rebuild);
    return true;
  }

  function syncCamera(camera,rebuild=false){
    if(!rebuild&&camera===previousCamera&&lensKey===previousLensKey&&cameraWorld.equals(camera.matrixWorld)&&cameraProjection.equals(camera.projectionMatrix))return;
    previousCamera=camera;
    previousLensKey=lensKey;
    cameraWorld.copy(camera.matrixWorld);cameraProjection.copy(camera.projectionMatrix);
    if(!rebuild)engine.setCamera(tracingCamera(camera));
  }

  function tracingCamera(camera){
    const {optics,focusTarget}=options.project||{};
    const useLens=!!(optics?.enabled&&camera.isPerspectiveCamera);
    host.toggleAttribute('data-render-depth-of-field',useLens);
    if(useLens){
      lensCamera??=new library.PhysicalCamera();
      lensCamera.copy(camera,false);
      applyProjectLens(lensCamera,optics,focusTarget);
      camera=lensCamera;
    }
    return autoClip&&ground.parent===scene?studioTraceCamera(camera,ground):camera;
  }

  function present(){
    drawPathTrace(engine,renderer,renderAppearance);
  }

  return {
    // Prime shader defines only. No model BVH, HDR conversion, texture
    // uploads, sampling or denoising while the user works in raster mode.
    prewarm(root,camera,settings,project){
      if(engine||loading||disposed||failed||options.enabled||!root)return;
      return prepare(false,()=>{
        const materials=new Set(),textures=new Map();
        root.traverseVisible(object=>{
          if(!object.isMesh||!object.layers.mask)return;
          for(const m of [object.material].flat())if(m)materials.add(m);
        });
        for(const m of materials)for(const value of Object.values(m)){
          if(value?.isTexture)textures.set(value.source.uuid+':'+value.colorSpace,value);
        }
        const lighting=project?.lighting||renderLightingDefaults;
        const floor=project?studioGroundVisible(lighting,project.transparent):settings.ground;
        if(floor)materials.add(ground.material);
        textureAtlas=useRenderTextureAtlas(engine,renderer,null,{shared:true});
        textureAtlas.configureLayers(textures.size);
        const pass=engine._pathTracer,shader=pass.material;
        pass.setCamera(camera);
        shader.materials.updateFrom([...materials],[...textures.values()]);
        shader.backgroundMap=(project?!project.transparent:settings.background==='solid')?engine._colorBackground:null;
        if(floor)installStudioFloor(engine);
        engine.compileTrace();
      });
    },
    discardCache(){if(!options.enabled)release();},
    neuralReport(){return neural?.report();},
    textureSampling(){return textureAtlas?.report();},
    // Offline batches use the same scene synchronizer but no draft tiles,
    // overlay draws or viewport denoise jobs. Keep one engine per export.
    async prepareSequence(config={}){
      const {guides,transparent}=config;
      options={enabled:true};
      await prepare(true);
      if(!engine)throw Error(status.text||'无法启动路径追踪');
      const history=useTraceHistory(config);
      if(guides||history){
        if(transparent)throw Error('透明背景请使用普通 OIDN');
        installTraceGuides(engine,renderer,!!guides,history);
        if(history){
          motion=installMotion(engine,guides?3:1);
          const size=renderer.getDrawingBufferSize(new THREE.Vector2());
          const create=config.upscale==='metalfx'?(await import('./trace-metalfx.mjs')).createMetalResolve:createTemporalResolve;
          if(config.neural){
            const plugin=await import('./neural-render.mjs').catch(()=>{throw Error('请在插件中心启用「神经重建与材质细节」');});
            neural=await plugin.createNeuralRender(engine,size.x,size.y,config.neural);
          }
          resolve=create(size.x,size.y,!!neural);
          // History alpha holds log depth, while sequence presentation is opaque.
          const display=engine._quad.material;
          display.fragmentShader=display.fragmentShader.replace('return linearToOutputTexel( res );','res.a=1.; return linearToOutputTexel( res );');
        }
      }
      stableTraceSamples(engine);
      sequence=true;
      engine.renderToCanvas=false;engine.dynamicLowRes=false;
      engine.tiles.set(1,1);engine.renderScale=traceScale(config);
    },
    sequenceScene(root,camera,bounds,settings,project,restrictions){
      options={enabled:true,project,restrictions};
      lensKey=JSON.stringify([project.optics,project.focusTarget]);
      renderAppearance=project.appearance||renderAppearanceDefaults;
      engine.bounces=settings.bounces;
      if(!syncScene(root,camera,bounds,settings,[]))throw Error('没有可渲染的物体');
      engine.reset();
    },
    sequenceLights(camera,project,bounds,settings){
      world.sync(project.lighting,null,project.seconds,project.trail);
      setupLighting(settings,bounds,[],sequenceLights,project);
      scene.updateMatrixWorld(true);
      engine.updateLights();
      lightingSignature=null;
      this.sequenceCamera(camera,project);
    },
    sequenceCamera(camera,project){
      world.pose(null,project.seconds,project.trail);
      options.project=project;
      lensKey=JSON.stringify([project.optics,project.focusTarget]);
      syncCamera(camera);
      engine.reset();
    },
    async sequenceRender({samples,oidn,guides,temporal},cancelled,reset){
      if(reset)phase=0;
      const offset=engine.renderScale<1?jitter(phase):new THREE.Vector2();
      neural?.sync();
      if(motion)reset=motion.begin(reset,offset);
      const gl=renderer.getContext();
      let last=performance.now();
      while(engine.samples<samples){
        if(cancelled())throw Error('已停止导出');
        if(gl.isContextLost())throw Error('图形设备连接中断');
        engine.renderSample();
        if(engine.isCompiling||performance.now()-last>24||engine.samples%4===0){
          // Bound the number of outstanding GPU batches for cancellation.
          const fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
          if(!fence)throw Error('图形设备连接中断');
          gl.flush();
          try{
            do{
              await new Promise(r=>setTimeout(r,4));
              if(cancelled())throw Error('已停止导出');
              const state=gl.clientWaitSync(fence,0,0);
              if(state===gl.WAIT_FAILED)throw Error('图形设备等待失败');
              if(state!==gl.TIMEOUT_EXPIRED)break;
            }while(true);
          }finally{gl.deleteSync(fence);}
          last=performance.now();
        }
      }
      const target=completedPathTraceTarget(engine),{width,height}=target;
      let filtered,inputs;
      if(oidn){
        try{
          if(!staging||width!==staging.width||height!==staging.height){
            staging=captureSamples(renderer,target,guides);
            denoisedTexture?.dispose();denoisedTexture=null;
          }
          offlineFilter??=await loadFilter(guides);
          if(neural)[inputs]=await Promise.all([staging.read(target),neural.read(renderer,target)]);
          else inputs=await staging.read(target);
          const {output}=await offlineFilter.denoise(inputs,{});
          restoreTraceAlpha(output.data,inputs.color.data,true);
          denoisedTexture??=new THREE.DataTexture(output.data,width,height,THREE.RGBAFormat,THREE.FloatType);
          denoisedTexture.image.data=output.data;
          denoisedTexture.needsUpdate=true;
          filtered=denoisedTexture;
        }catch(e){throw Error('OIDN 降噪不可用，请检查 WebGPU 或关闭降噪，'+e.message);}
      }
      if(motion){
        if(target.textures.length!==(guides?4:2))throw Error('跨帧降噪需要不透明路径追踪画面');
        filtered=await resolve.render(renderer,target,filtered,offset,reset,temporal);
        if(neural)filtered=neural.render(renderer,filtered,inputs,denoisedTexture.image.data,reset);
        motion.save();
        phase++;
      }
      const {toneMapping,toneMappingExposure}=renderer,quad=engine._quad;
      try{
        const exposure=setPathTraceDisplay(quad.material,renderAppearance);
        Object.assign(renderer,projectTone(renderAppearance,exposure));
        quad.material.map=filtered||target.texture;quad.material.opacity=1;
        quad.render(renderer);
      }finally{Object.assign(renderer,{toneMapping,toneMappingExposure});}
    },
    setOptions(next,retry=false){
      const previous=options;
      options=next;
      lensKey=next.project?.optics?.enabled?JSON.stringify([next.project.optics,next.project.focusTarget]):'';
      if(!next.enabled){
        host.removeAttribute('data-render-depth-of-field');
        if(previous.enabled){
          ai?.dispose();ai=null;
          adaptiveSampler?.dispose();adaptiveSampler=null;
          presented=sceneRoot=null;
          if(engine&&!failed){engine.reset();retire();}
          else release();
          failed=false;publish('off');request();
        }
        return;
      }
      clearTimeout(expiry);
      if(retry){release();failed=false;}
      if(retry||previous.enabled!==next.enabled||previous.paused!==next.paused||previous.suspended!==next.suspended||
         !sameTraceProject(previous.project,next.project)||
         JSON.stringify(previous.restrictions)!==JSON.stringify(next.restrictions))request();
      else if(previous.interacting!==next.interacting||
         JSON.stringify(previous.sampling)!==JSON.stringify(next.sampling))accumulate();
    },
    render(root,camera,bounds,settings,sourceLights,sceneChanged=true,animating=false,automaticClipping=true,lighting=null,seconds=0,trail=null){
      if(!options.enabled||!root||failed)return false;
      if(options.paused&&!options.suspended){
        publish('paused','路径追踪 已暂停',presented?.samples||0);
        if(!presented)return false;
        host.dataset.renderResolution=presented.resolution;
        // A window resize must not discard the frozen sample buffer.
        engine.synchronizeRenderSize=false;
        try{engine.pausePathTracing=true;present();return true;}
        catch(error){fail(error);return false;}
        finally{if(engine)engine.synchronizeRenderSize=true;}
      }
      if(options.suspended){
        ai?.clear();
        delete host.dataset.renderDenoised;
        delete host.dataset.renderConverged;
        publish('waiting','路径追踪 编辑中');
        return false;
      }
      if(!engine){prepare();return false;}
      try{
        const size=renderer.getDrawingBufferSize(drawingSize);
        if(autoClip!==automaticClipping){autoClip=automaticClipping;previousCamera=null;}
        engine.renderScale=viewportTraceScale(settings.resolution,size.x,size.y);
        engine.bounces=settings.bounces;
        if(sceneChanged||sceneRoot!==root){
          const project=options.project?{...options.project,lighting:lighting||options.project.lighting,seconds,trail}:null;
          if(!syncScene(root,camera,bounds,settings,sourceLights,project)){
            ai?.clear();
            sceneRoot=null;
            presented=null;
            delete host.dataset.renderResolution;
            delete host.dataset.renderDenoised;
            delete host.dataset.renderConverged;
            publish('waiting','路径追踪 没有可见物体');
            return false;
          }
          sceneRoot=root;
        }else syncCamera(camera);
        const {maxSamples=settings.samples,denoise=false,denoiseStart:start=8}=options.sampling||{};
        denoiseStart=denoise?start:Infinity;
        renderAppearance=options.project?(options.project.appearance||renderAppearanceDefaults):null;
        const moving=options.interacting||animating;
        const convergence=viewportConvergence(options.sampling||{});
        if(convergence&&!moving)adaptiveSampler??=createViewportAdaptiveSampler(engine,renderer);
        adaptiveSampler?.configure(convergence);
        engine.pausePathTracing=viewportTracePause(engine.samples,maxSamples,moving)||adaptiveSampler?.poll()===true;
        if(!denoise&&ai){ai.dispose();ai=null;}
        if(moving||engine.samples<denoiseStart)ai?.clear();
        present();
        const converged=!(engine.isCompiling&&engine.samples<1)&&adaptiveSampler?.poll()===true;
        const {phase,samples,resolution,draft,denoised}=viewportTraceFrame(engine.samples,engine.isCompiling,moving,converged,
          maxSamples,denoiseStart,engine.target.width,engine.target.height,engine.lowResScale);
        if(phase==='loading'){
          presented=null;
          delete host.dataset.renderResolution;
          delete host.dataset.renderDenoised;
          delete host.dataset.renderConverged;
          publish('loading','路径追踪 正在编译着色器');
          accumulate();
          return false;
        }
        presented={samples,resolution};
        host.dataset.renderResolution=resolution;
        host.dataset.renderConverged=String(converged);
        host.dataset.renderDenoised=String(denoised);
        if(phase==='navigating')publish(phase,`路径追踪 ${resolution}　${draft?'快速预览':'移动视角'}`,samples);
        else{
          let filter=denoised?'降噪':'';
          if(denoised&&!draft){
            if(globalThis.navigator?.gpu){
              ai??=createViewportDenoiser(renderer,accumulate);
              filter=ai.update(adaptiveSampler?.image()||completedPathTraceTarget(engine),engine.samples,phase==='ready');
            }else filter='普通降噪';
          }
          const progress=draft?'正在细化':`${samples}${maxSamples?' / '+maxSamples:''} 采样${converged?'　已收敛':''}${filter?'　'+filter:''}`;
          publish(phase,`路径追踪 ${resolution}　${progress}`,samples);
          if(phase==='sampling')accumulate();
        }
        return true;
      }catch(error){fail(error);return false;}
    },
    state:()=>status,
    enabled:()=>options.enabled,
    dispose(){disposed=true;release();}
  };
}
