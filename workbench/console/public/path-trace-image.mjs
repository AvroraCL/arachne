import * as THREE from 'three';
import {downloadPngScanlines,setPngOutputSpace} from './render-png-pixels.mjs';
import {defaultExrSpace,exrSpaces} from './render-exr-color.mjs';
import {createExrScanlines,prepareMoveKernel} from './image-move-kernel.mjs';
import {createViewportModelLoader} from './viewport-model-loader.mjs';
import {applySurfaceMarks,applySourceFactors} from './viewport-materials.mjs';
import {applyModelState} from './paint-model-state.mjs';
import {channelSpecs} from './paint-channels.mjs';
import {createPathTracingEngine} from './path-tracing-engine.mjs';
import {renderLightingDefaults} from './render-lighting.mjs';
import {renderAppearanceDefaults} from './render-appearance.mjs';
import {createStudioGround,placeStudioGround,studioGroundVisible,projectLightRig,projectEnvironment} from './path-trace-lighting.mjs';
import {applyProjectLens,projectFrame} from './path-trace-camera.mjs';
import {useRenderTextureAtlas} from './render-texture-atlas.mjs';
import {completedPathTraceTarget} from './path-trace-display.mjs';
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
  root.traverse(node=>{
    const binding=gltf.parser.associations.get(node);
    if(binding?.nodes!==undefined){
      const name=gltf.parser.json.nodes[binding.nodes]?.name;
      if(binding.meshes!==undefined)node.userData.modelingObject=binding.nodes;
      if(name!==undefined&&(Object.hasOwn(input.visibility,name)?input.visibility[name]:input.defaultVisibility[name])===false)node.visible=false;
      if(name!==undefined&&holdoutNames.has(name))node.userData.arachneHoldout=true;
    }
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
  pruneRenderHidden(root);
  await applySurfaceMarks(root,input.sourceMaterials,id=>'/input/mark-'+id+'.png');
  root.traverse(node=>{
    if(node.isMesh)for(const material of [node.material].flat()){
      const name=renderMaterialName(material);
      if(name!==input.material)applySourceFactors(material,input.sourceMaterials?.[name]);
      materials.get(name)?.add(material);
    }
  });
  const loader=new THREE.TextureLoader(),textures=new Map();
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
    const maps=Object.fromEntries(await Promise.all(Object.entries(paths).map(async ([channel,url])=>
      [channel,await loadTexture(channel,url)])));
    for(const material of targets){
      if(maps.color){material.map=maps.color;material.color.set(0xffffff);}
      if(maps.metallic){material.metalnessMap=maps.metallic;material.metalness=1;}
      if(maps.roughness){material.roughnessMap=maps.roughness;material.roughness=1;}
      if(maps.normal){material.normalMap=maps.normal;material.normalScale.set(1,1);}
      if(maps.emission){
        material.emissiveMap=maps.emission;material.emissive.set(0xffffff);material.emissiveIntensity=1;
      }
      if(maps.alpha){material.alphaMap=maps.alpha;material.opacity=1;material.transparent=material.alphaTest===0;material.depthWrite=!material.transparent;}
      material.needsUpdate=true;
    }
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
  if(!transparent)scene.background=new THREE.Color(environmentColor);
  for(const light of projectLightRig(lighting,center,radius))scene.add(light);
  return environment;
}

function pruneRenderHidden(root){
  const hidden=[];
  root.traverse(node=>{if(!node.visible&&node.parent)hidden.push(node);});
  for(const node of hidden)node.removeFromParent();
}

async function downloadLinearExr(renderer,target,settings,region){
  const {output,left,sourceWidth,strips}=
    processRenderOutput({action:'exrStrips',frame:[target.width,target.height],region});
  const space=settings.exrSpace??defaultExrSpace,{matrix,primaries}=exrSpaces[space];
  const encoder=await createExrScanlines(...output,settings.bitDepth!==32,
    primaries,space,matrix,settings.transparent===true);
  const parts=[encoder.header];
  for(const {first,rows,read,top} of strips){
    const strip=encoder.strip(first,rows,sourceWidth,read?.[3]??0,left,top);
    if(read)await renderer.readRenderTargetPixelsAsync(target,...read,strip.pixels);
    parts.push(strip.finish());
  }
  // The isolated browser stays open until the worker collects the download.
  const anchor=document.createElement('a');
  anchor.href=URL.createObjectURL(new Blob(parts,{type:'application/octet-stream'}));
  anchor.download='render.exr';
  anchor.click();
}

export async function renderImage(input){
  const {settings,region}=input,appearance=input.appearance||renderAppearanceDefaults;
  const renderer=new THREE.WebGLRenderer({alpha:true,preserveDrawingBuffer:true,antialias:false});
  let engine,environment,textureAtlas,ground;
  try{
    const gl=renderer.getContext(),limit=gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
    if(settings.width>limit||settings.height>limit)throw Error('当前图形设备不支持所选输出分辨率');
    const exr=settings.fileFormat==='OPEN_EXR';
    renderer.setSize(settings.width,settings.height,false);
    const backend=await createPathTracingEngine(renderer);
    engine=backend.engine;
    // This worker publishes progress and the final image. Skip presenting each tile to its canvas.
    engine.renderToCanvas=false;
    engine.tiles.set(4,4);
    engine.bounces=Math.max(1,settings.maxBounces);
    engine.transmissiveBounces=settings.maxBounces;
    const scene=new THREE.Scene(),{root,bounds}=await loadModel(input);
    scene.add(root);
    const center=bounds.getCenter(new THREE.Vector3());
    const radius=Math.max(.001,bounds.getSize(new THREE.Vector3()).length()/2);
    const {camera,view}=makeCamera(settings,center,radius,input.optics,backend.library.PhysicalCamera);
    environment=setupLighting(scene,backend.library,input.lighting,center,radius,settings.transparent);
    if(studioGroundVisible(input.lighting,settings.transparent)){
      ground=createStudioGround();
      placeStudioGround(ground,bounds,input.lighting.ground.color);
      scene.add(ground);
    }
    textureAtlas=useRenderTextureAtlas(engine,renderer,settings);
    engine.setScene(scene,camera);
    let sample=0,reported=0,reportedAt=0;
    while(sample<settings.samples){
      engine.renderSample();
      const next=Math.floor(engine.samples),advanced=next>sample;
      if(advanced)sample=next;
      const now=performance.now();
      if(shouldReportRenderSample(reported,sample,settings.samples,now-reportedAt)){
        reported=sample;
        reportedAt=now;
        await globalThis.reportRenderSample(sample);
      }else if(!advanced)await new Promise(resolve=>setTimeout(resolve,0));
      if(gl.isContextLost())throw Error('路径追踪过程中图形设备连接中断');
    }
    if(exr)await downloadLinearExr(renderer,completedPathTraceTarget(engine),settings,region);
    else setPngOutputSpace(engine._quad.material,settings.pngSpace);
    // Linear EXR data and its display-referred PNG use the same completed sample.
    await downloadPngScanlines(renderer,engine,exr?{...settings,bitDepth:8}:settings,region,appearance);
    return {camera:view,samples:sample,textureSampling:textureAtlas.report()};
  }finally{
    ground?.geometry.dispose();ground?.material.dispose();
    textureAtlas?.dispose();engine?.dispose();environment?.dispose();renderer.dispose();renderer.forceContextLoss();
  }
}
