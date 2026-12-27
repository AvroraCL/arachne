import {checkRenderedFrame} from './render-validation.mjs';
import {createTraceWorld} from './trace-world.mjs';
import * as THREE from 'three';
import {downloadPngScanlines,setPngOutputSpace} from './render-png-pixels.mjs';
import {defaultExrSpace,exrSpaces} from './render-exr-color.mjs';
import {createExrScanlines,prepareMoveKernel} from './image-move-kernel.mjs';
import {createViewportModelLoader} from './viewport-model-loader.mjs';
import {applySurfaceMarks,applySourceFactors,glassMaterial,glassIndexTexture} from './viewport-materials.mjs';
import {applyModelState} from './paint-model-state.mjs';
import {createMeshShading} from './mesh-shading.mjs';
import {channelSpecs} from './paint-channels.mjs';
import {createPaintTextureBindings} from './paint-sampler.mjs';
import {createPathTracingEngine} from './path-tracing-engine.mjs';
import {imageTraceSamples} from './trace-sampling-sequence.mjs';
import {renderLightingDefaults} from './render-lighting.mjs';
import {renderAppearanceDefaults} from './render-appearance.mjs';
import {createSamplePreview} from './render-sample-preview.mjs';
import {createStudioGround,placeStudioGround,studioGroundVisible,syncStudioFloor,projectLightRig,projectEnvironment} from './path-trace-lighting.mjs';
import {applyProjectLens,projectFrame} from './path-trace-camera.mjs';
import {useRenderTextureAtlas} from './render-texture-atlas.mjs';
import {completedPathTraceTarget,restoreTraceAlpha} from './path-trace-display.mjs';
import {processRenderOutput,shouldReportRenderSample} from './uv-selection-geometry.mjs';

function renderMaterialName(material){
  return material.userData.sourceMaterial||material.name;
}

async function loadModel(input){
  const gltf=await createViewportModelLoader().loadAsync('/input/model.glb');
  const root=gltf.scene;
  const stacks=new Map([[input.material,input.maps],...Object.entries(input.textureSets??{})]);
  const materials=new Map([...stacks.keys()].map(name=>[name,new Set()]));
  const registered=new Set();
  const holdoutNames=new Set(input.holdout||[]);
  const included=input.layerObjects&&new Set(input.layerObjects);
  root.traverse(node=>{
    const binding=gltf.parser.associations.get(node);
    if(binding?.nodes!==undefined){
      const name=gltf.parser.json.nodes[binding.nodes]?.name;
      if(input.settings.multilayer)node.userData.passObject={index:binding.nodes,name:name??'Node '+binding.nodes};
      if(binding.meshes!==undefined){
        node.userData.modelingObject=binding.nodes;
        if(included&&!included.has(name??'Node '+binding.nodes))node.visible=false;
      }
      if(name!==undefined&&(Object.hasOwn(input.visibility,name)?input.visibility[name]:input.defaultVisibility[name])===false)node.visible=false;
      if(name!==undefined&&holdoutNames.has(name))node.userData.arachneHoldout=true;
    }
    if(input.settings.multilayer&&node.parent?.userData.passObject)node.userData.passObject??=node.parent.userData.passObject;
    if(node.parent?.userData?.arachneHoldout)node.userData.arachneHoldout=true;
    if(node.isMesh)for(const material of [node.material].flat()){
      registered.add(renderMaterialName(material));
    }
  });
  if(input.modeling?.steps?.length){
    await prepareMoveKernel();
    applyModelState(root,input.modeling);
  }
  const bounds=new THREE.Box3().setFromObject(root);
  // The path tracer's light collection doesn't inherit parent visibility.
  if(input.layerMaterial){
    // Clone once, before attaching maps. Preserve groups without changing the registered source.
    let source;
    root.traverse(node=>{
      if(node.isMesh&&!source)source=[node.material].flat().find(m=>renderMaterialName(m)===input.layerMaterial);
    });
    if(!source)throw Error('找不到视图层材质');
    const override=source.clone();
    root.traverse(node=>{
      if(node.isMesh)node.material=Array.isArray(node.material)?node.material.map(()=>override):override;
    });
  }
  pruneRenderHidden(root);
  await applySurfaceMarks(root,input.sourceMaterials,id=>'/input/mark-'+id+'.png');
  root.traverse(node=>{
    if(node.isMesh)for(const material of [node.material].flat()){
      const name=renderMaterialName(material);
      if(input.layerMaterial&&materials.get(name)?.has(material))continue;
      if(name!==input.material)applySourceFactors(material,input.sourceMaterials?.[name]);
      materials.get(name)?.add(material);
    }
  });
  const loader=new THREE.TextureLoader(),textures=new Map(),bindTextures=createPaintTextureBindings();
  function loadTexture(channel,url){
    if(!textures.has(url))textures.set(url,loader.loadAsync(url).then(texture=>{
      texture.flipY=false;
      texture.colorSpace=channelSpecs[channel].srgb?THREE.SRGBColorSpace:THREE.NoColorSpace;
      return texture;
    }));
    return textures.get(url);
  }
  for(const [name,paths] of stacks){
    const targets=materials.get(name);
    if(!registered.has(name))throw Error('登记 GLB 中找不到工程涂装材质：'+name);
    if(!targets.size)continue;
    const unlitOnly=[...targets].every(material=>material.isMeshBasicMaterial);
    const entries=Object.entries(paths).filter(([channel])=>!unlitOnly||channel==='color'||channel==='alpha');
    const sources=Object.fromEntries(await Promise.all(entries.map(async ([channel,url])=>
      [channel,await loadTexture(channel,url)])));
    for(const material of targets){
      const maps=bindTextures(sources,material);
      const lit=!material.isMeshBasicMaterial;
      if(maps.color){material.map=maps.color;material.color.set(0xffffff);}
      if(lit&&maps.metallic){material.metalnessMap=maps.metallic;material.metalness=1;}
      if(lit&&maps.roughness){material.roughnessMap=maps.roughness;material.roughness=1;}
      if(lit&&maps.ao){material.aoMap=maps.ao;material.aoMapIntensity=1;}
      if(lit&&maps.normal){material.normalMap=maps.normal;material.normalScale.set(1,1);}
      if(lit&&maps.emission){
        material.emissiveMap=maps.emission;material.emissive.set(0xffffff);material.emissiveIntensity=1;
      }
      if(maps.alpha){material.alphaMap=maps.alpha;material.opacity=1;material.transparent=material.alphaTest===0;material.depthWrite=!material.transparent;}
      material.needsUpdate=true;
    }
  }
  if(input.glassSurfaces&&Object.keys(input.glassSurfaces).length){
    const variants=new Map(),indices=new Map();
    for(const [name,surface] of Object.entries(input.glassSurfaces)){
      if(!surface.iorMap)continue;
      const response=await fetch(surface.url);
      if(!response.ok)throw Error('无法读取折射率贴图');
      indices.set(name,glassIndexTexture(await response.arrayBuffer()));
    }
    const surface=source=>{
      const name=renderMaterialName(source);
      if(!Object.hasOwn(input.glassSurfaces,name))return source;
      if(!variants.has(source))variants.set(source,glassMaterial(source,input.glassSurfaces[name],undefined,indices.get(name)));
      return variants.get(source);
    };
    root.traverse(node=>{
      if(node.isMesh)node.material=Array.isArray(node.material)?node.material.map(surface):surface(node.material);
    });
  }
  if(holdoutNames.size){
    const holdoutMat=new THREE.MeshStandardMaterial({color:0x000000,roughness:1,metalness:0});
    holdoutMat.matte=true;
    root.traverse(node=>{
      if(node.isMesh&&node.userData?.arachneHoldout)node.material=holdoutMat;
    });
  }
  return {root,bounds};
}

function makeCamera(settings,center,radius,optics,PhysicalCamera){
  const {view,aspect,near,far,halfX,halfY}=projectFrame(settings,center.toArray(),radius);
  const camera=view.projection==='orthographic'?
    new THREE.OrthographicCamera(-halfX,halfX,halfY,-halfY,near,far):
    new PhysicalCamera(view.fov,aspect,near,far);
  camera.position.fromArray(view.eye);
  camera.up.fromArray(view.up);
  camera.lookAt(...view.target);
  applyProjectLens(camera,optics,view.target);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return {camera,view};
}

function setupLighting(scene,library,lighting,center,radius,transparent){
  const {environmentColor,environmentStrength}=lighting||renderLightingDefaults;
  const environment=projectEnvironment(library,lighting);
  scene.environment=environment;
  scene.environmentIntensity=environmentStrength;
  scene.backgroundIntensity=2**(lighting?.world?.backgroundEv||0);
  if(!transparent)scene.background=lighting?.world?.background?environment:new THREE.Color(environmentColor);
  for(const light of projectLightRig(lighting,center,radius))scene.add(light);
  return environment;
}

function pruneRenderHidden(root){
  const hidden=[];
  root.traverse(node=>{if(!node.visible&&node.parent)hidden.push(node);});
  for(const node of hidden)node.removeFromParent();
}

import {renderBands,bandStrips} from './render-bands.mjs';
async function downloadLinearExr(renderer,target,settings,region,band){
  const {output,left,sourceWidth,strips}=
    processRenderOutput({action:'exrStrips',frame:[settings.width,settings.height],region});
  const space=settings.exrSpace??defaultExrSpace,{matrix,primaries}=exrSpaces[space];
  const encoder=await createExrScanlines(...output,settings.bitDepth!==32,
    primaries,space,matrix,settings.transparent===true);
  const parts=band.state.parts??=[encoder.header];
  for(const {first,rows,read,top} of bandStrips(strips,band)){
    const strip=encoder.strip(first,rows,sourceWidth,read?.[3]??0,left,top);
    if(read)await renderer.readRenderTargetPixelsAsync(target,...read,strip.pixels);
    parts.push(strip.finish());
  }
  if(!band.last)return;
  // The isolated browser stays open until the worker collects the download.
  const anchor=document.createElement('a');
  anchor.href=URL.createObjectURL(new Blob(parts,{type:'application/octet-stream'}));
  anchor.download='render.exr';
  anchor.click();
}

// Submission is asynchronous. Keep at most two batches in flight and
// publish completed samples, never the number of draws queued in WebGL.
async function sampleFrame(engine,gl,settings,index,total,preview){
  const batch=Math.min(8,Math.max(1,Math.floor(1024*1024/(settings.width*settings.height))));
  const queue=[];
  let sample=0,reported=0,reportedAt=0,yieldedAt=0;
  async function collect(){
    const {sync,count}=queue[0];
    while(true){
      const state=gl.clientWaitSync(sync,0,0);
      if(state===gl.WAIT_FAILED||gl.isContextLost())throw Error('路径追踪过程中图形设备连接中断');
      if(state!==gl.TIMEOUT_EXPIRED)break;
      await new Promise(resolve=>setTimeout(resolve,8));
    }
    gl.deleteSync(sync);
    queue.shift();
    const now=performance.now();
    if(shouldReportRenderSample(reported,count,settings.samples,now-reportedAt)){
      reported=count;
      reportedAt=now;
      const finishBand=total>1&&count===settings.samples;
      return globalThis.reportRenderSample(Math.floor((index*settings.samples+count)/total),finishBand);
    }
  }
  try{
    while(sample<settings.samples){
      const before=engine.samples;
      engine.renderSample();
      if(gl.isContextLost())throw Error('路径追踪过程中图形设备连接中断');
      const next=Math.floor(engine.samples);
      if(next>sample){
        sample=next;
        if(sample===1||sample%batch===0||sample===settings.samples){
          const sync=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
          if(!sync)throw Error('路径追踪过程中图形设备连接中断');
          queue.push({sync,count:sample});
          gl.flush();
          if(queue.length===2&&await collect()){
            // The next batch is already submitted. Wait for its fence before
            // showing the accumulation buffer, never a partially updated tile.
            await collect();
            preview(sample);
          }
        }
      }else if(engine.samples===before||performance.now()-yieldedAt>=32){
        await new Promise(resolve=>setTimeout(resolve,0));
        yieldedAt=performance.now();
      }
    }
    while(queue.length)if(await collect())preview(sample);
    return sample;
  }finally{
    for(const {sync} of queue)gl.deleteSync(sync);
  }
}

async function denoiseFrame(renderer,target,transparent){
  const {width,height}=target;
  const source=new Float32Array(width*height*4);
  await renderer.readRenderTargetPixelsAsync(target,0,0,width,height,source);
  // A Blob keeps the frame out of the browser automation protocol.
  const response=await fetch('/denoise-oidn',{method:'POST',body:new Blob([source])});
  if(!response.ok)throw Error(await response.text()||'OIDN 降噪失败');
  const pixels=new Float32Array(await response.arrayBuffer());
  restoreTraceAlpha(pixels,source,transparent);
  const texture=new THREE.DataTexture(pixels,width,height,THREE.RGBAFormat,THREE.FloatType);
  try{renderer.copyTextureToTexture(texture,target.texture);}
  finally{texture.dispose();}
}

export async function renderImage(input){
  const {settings,region}=input,appearance=input.appearance||renderAppearanceDefaults;
  const renderer=new THREE.WebGLRenderer({alpha:true,preserveDrawingBuffer:true,antialias:false});
  const shading=createMeshShading();
  let engine,environment,textureAtlas,ground,world;
  try{
    const gl=renderer.getContext(),limit=gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
    const bands=renderBands(settings,region);
    const {span,size}=bands[0];
    if(span>limit||size>limit)throw Error('当前图形设备不支持所选输出分辨率');
    const exr=settings.fileFormat==='OPEN_EXR';
    renderer.setSize(span,size,false);
    const backend=await createPathTracingEngine(renderer);
    engine=backend.engine;
    const setSampleBand=imageTraceSamples(engine);
    // This worker publishes progress and the final image. Skip presenting each tile to its canvas.
    engine.renderToCanvas=false;
    // Keep large frames tiled without paying 16 draw calls per thumbnail.
    const tiles=Math.min(4,Math.ceil(Math.max(span,size)/640));
    engine.tiles.set(tiles,tiles);
    engine.bounces=Math.max(1,settings.maxBounces);
    engine.transmissiveBounces=settings.maxBounces;
    const scene=new THREE.Scene(),{root,bounds}=await loadModel(input);
    scene.add(root);
    const center=bounds.getCenter(new THREE.Vector3());
    const radius=Math.max(.001,bounds.getSize(new THREE.Vector3()).length()/2);
    const {camera,view}=makeCamera(settings,center,radius,input.optics,backend.library.PhysicalCamera);
    if(input.lighting?.world?.ocean){
      camera.near=Math.min(camera.near,.1);camera.updateProjectionMatrix();
    }
    environment=setupLighting(scene,backend.library,input.lighting,center,radius,settings.transparent);
    if(studioGroundVisible(input.lighting,settings.transparent)){
      ground=createStudioGround();
      placeStudioGround(ground,bounds,input.lighting.ground.color);
      scene.add(ground);
    }
    world=createTraceWorld(engine);
    world.sync(input.lighting,root,0);
    const allocation={...settings,width:span,height:size};
    textureAtlas=useRenderTextureAtlas(engine,renderer,allocation);
    shading.draw(root,input.objectShading,()=>engine.setScene(scene,camera));
    syncStudioFloor(engine,ground);
    let sample;
    const preview=createSamplePreview(renderer,engine,settings,region,appearance,bands);
    if(!exr)setPngOutputSpace(engine._quad.material,settings.pngSpace);
    for(const [i,band] of bands.entries()){
      setSampleBand(band);
      if(i)engine.reset();
      sample=await sampleFrame(engine,gl,allocation,i,bands.length,count=>preview(i,count));
      checkRenderedFrame(renderer);
      if(settings.oidn)await denoiseFrame(renderer,completedPathTraceTarget(engine),settings.transparent);
      if(exr&&settings.multilayer){
        const {downloadGeometryPasses}=await import('./render-geometry-passes.mjs');
        // Geometry passes are rasterized and need their own off-axis view.
        const viewCamera=camera.clone();
        viewCamera.setViewOffset(settings.width,settings.height,band.left,band.offset,span,size);
        await shading.draw(root,input.objectShading,()=>downloadGeometryPasses(renderer,engine,scene,viewCamera,region,radius,band));
      }
      if(exr)await downloadLinearExr(renderer,completedPathTraceTarget(engine),settings,region,band);
      await downloadPngScanlines(renderer,engine,exr?{...settings,bitDepth:8}:settings,region,appearance,band);
    }
    return {camera:view,samples:sample,oidn:!!settings.oidn,textureSampling:textureAtlas.report()};
  }finally{
    shading.clear();ground?.geometry.dispose();ground?.material.dispose();
    world?.dispose();textureAtlas?.dispose();engine?.dispose();environment?.dispose();renderer.dispose();renderer.forceContextLoss();
  }
}
