// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
import * as T from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {createViewportModelLoader} from './viewport-model-loader.mjs';
import {applySurfaceMarks,applySourceFactors,fillLivePaintTextures,updateLivePaintTextures,livePaintTextureSpaces} from './viewport-materials.mjs';
import {readTextureCatalogue} from './material-focus.mjs';
import {needsSourceChannels,retainedSourceChannels} from './source-uv-channels.mjs';
import {paintSampler,bindPaintSampler} from './paint-sampler.mjs';
import {bindOcclusionView,separateOcclusionSampler} from './paint-occlusion.mjs';
import {activePaintChannels} from './paint-channels.mjs';
import {tilePages,loadStaticPages} from './texture-pager.mjs';
import {pageBindings} from './texture-page-bindings.mjs';
import {textureLayout} from './texture-layout.mjs';
import {resourceBudget} from './resource-budget.mjs';
import {textureUsage,updateTextureUsage} from './texture-resources.mjs';

import {studioTexturePlan} from './studio-texture-plan.mjs';

const radians=T.MathUtils.degToRad;
async function fetchBytes(doc,path,body,signal){
  const response=await fetch('/api/projects/'+doc.id+'/paint/'+path,{method:'POST',signal,
    headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:doc.revision,...body})});
  if(response.status===204)throw Error('工程已变化，请关闭摄影棚重新打开');
  if(!response.ok)throw Error((await response.json()).error||'读取模型失败');
  return response.arrayBuffer();
}
function texture(space,size){
  const map=new T.DataTexture(new Uint8Array(size*size*4),size,size);
  map.colorSpace=space;map.generateMipmaps=true;map.magFilter=T.LinearFilter;
  map.minFilter=T.LinearMipmapLinearFilter;map.anisotropy=4;
  return map;
}
function reportTextures(resources){
  updateTextureUsage(resources,{textures:[...resources].filter(t=>t.isTexture),sources:[]});
}
async function originalPrimary(doc,signal){
  // The server verifies the saved stack and the registered model digest.
  // Reusing its exact GLB avoids resampling the editable 4K seed.
  if(doc.source.format!=='glb'||doc.paint.layers.length!==1||!doc.paint.layers[0].maps)return false;
  const res=await fetch('/api/projects/'+doc.id+'/viewport',{signal});
  if(!res.ok)throw Error('无法核对原始材质');
  const info=await res.json();
  if(info.revision!==doc.revision)throw Error('工程已变化，请关闭摄影棚重新打开');
  return info.sourcePaintUnchanged&&info.targetMaterial===doc.source.material;
}

async function applyPaint(model,doc,settings,signal,resources,materialsJson){
  const modes=new Map(materialsJson.map(m=>[m.name,m.alphaMode??'OPAQUE']));
  const {paint}=doc,byName=new Map();
  model.traverseVisible(node=>{
    if(!node.isMesh)return;
    for(const m of [node.material].flat()){
      const name=m.userData.sourceMaterial||m.name;
      if(!byName.has(name))byName.set(name,new Set());
      byName.get(name).add(m);
      applySourceFactors(m,paint.sourceMaterials?.[name]);
    }
  });
  await applySurfaceMarks(model,paint.sourceMaterials,id=>'/api/projects/'+doc.id+'/paint/assets/'+encodeURIComponent(id));
  const tiled=[];
  for(const [name,materials] of byName){
    const layout=textureLayout(doc,name);
    if(!layout.tiles.length)continue;
    const plan=tilePages(layout,paint.assets);
    if(plan.cols)tiled.push({layout,plan,materials,images:plan.pages.some(p=>p.asset)});
  }
  const [original,catalogue]=await Promise.all([
    originalPrimary(doc,signal),
    needsSourceChannels(doc,byName)?readTextureCatalogue(doc):null
  ]);
  signal.throwIfAborted();
  const stacks=[];
  for(const [name,stack] of [[doc.source.material,paint],...Object.entries(paint.textureSets??{})]){
    if(!byName.has(name)||original&&name===doc.source.material)continue;
    const keep=retainedSourceChannels(doc,name,catalogue?.textureSlots?.[name],stack);
    const channels=activePaintChannels(stack).filter(key=>!keep?.has(key));
    if(!channels.length)continue;
    const materials=byName.get(name),base=materials.values().next().value;
    const hasTiles=textureLayout(doc,name).tiles.length>0;
    stacks.push({name,channels,materials,keep,base,hasTiles});
  }
  const count=stacks.reduce((sum,{channels,base,hasTiles})=>{
    const split=channels.includes('ao')&&separateOcclusionSampler(base,hasTiles);
    return sum+Object.keys(livePaintTextureSpaces(channels)).length+(split?1:0);
  },0);
  reportTextures(resources);
  const {size,cells}=studioTexturePlan(settings.size,count,tiled,
    resourceBudget.gpuMiB*1024**2,textureUsage().gpu,settings.fixed);
  for(const {name,channels,materials,keep,base,hasTiles} of stacks){
    const pixels=new Uint8Array(await fetchBytes(doc,'live',{textureSet:name,resolution:size,format:'pbr8',tileBase:true},signal));
    if(pixels.length!==size*size*15)throw Error('材质数据不完整');
    const {maps}=updateLivePaintTextures(null,size,channels,space=>texture(space,size));
    fillLivePaintTextures(pixels,size,maps);
    for(const [key,t] of Object.entries(maps)){
      resources.add(t);t.needsUpdate=true;
      bindPaintSampler(t,paintSampler(base,key,hasTiles));
    }
    const occlusion=bindOcclusionView(maps.scalar,base,hasTiles,channels.includes('ao'));
    for(const m of materials){
      if(!keep?.has('color')){m.color.set(0xffffff);m.map=maps.color;}
      if(m.isMeshStandardMaterial){
        if(!keep?.has('metallic')){m.metalnessMap=maps.scalar;m.metalness=1;}
        if(!keep?.has('roughness')){m.roughnessMap=maps.scalar;m.roughness=1;}
        if(occlusion){m.aoMap=occlusion;m.aoMapIntensity=1;}
        if(maps.normal){m.normalMap=maps.normal;m.normalScale.set(1,1);}
        if(channels.includes('height')){m.bumpMap=maps.detail;m.bumpScale=.05;}
        if(maps.emission){m.emissiveMap=maps.emission;m.emissive.set(0xffffff);m.emissiveIntensity=1;}
      }
      if(channels.includes('alpha')){
        m.alphaMap=maps.detail;m.opacity=1;
        if(modes.get(name)!=='MASK'){m.transparent=true;m.depthWrite=false;}
      }
      m.needsUpdate=true;
    }
  }
  const bind=pageBindings();
  for(const [i,{layout,plan,materials}] of tiled.entries()){
    const cell=cells[i];
    const entry=await loadStaticPages(doc.id,layout,plan,cell,signal);
    resources.add(entry.atlas);
    const alpha=plan.pages.some(p=>p.channel==='alpha');
    for(const m of materials){
      const mode=modes.get(m.userData.sourceMaterial||m.name);
      if(alpha&&mode!=='MASK'){m.transparent=true;m.depthWrite=false;}
      bind(m,entry,'',1,alpha&&!m.alphaMap&&mode==='OPAQUE');
    }
  }
  return size;
}

export async function createStudio(doc,settings,signal){
  const loader=createViewportModelLoader();
  loader.manager=new T.LoadingManager();
  loader.manager.setURLModifier(url=>{
    if(!/^(blob:|data:)/.test(url))throw Error('摄影棚需要已内嵌资源的 GLB');
    return url;
  });
  const bytes=await fetchBytes(doc,'model-glb',{},signal);
  const {scene:model,parser}=await loader.parseAsync(bytes,'');
  const resources=new Set(),scene=new T.Scene(),camera=new T.PerspectiveCamera();
  let renderer,environment;
  function dispose(){
    updateTextureUsage(resources,null);
    for(const entry of resources)entry.dispose?.();
    environment?.dispose();
    renderer?.dispose();renderer?.forceContextLoss();
  }
  try{
    signal.throwIfAborted();
    const meshes=[];
    model.traverse(node=>{
      if(node.isLight)node.visible=false;
      if(doc.paint.renderVisibility?.[node.userData.modelingLabel||node.name]===false)node.visible=false;
      if(!node.isMesh)return;
      meshes.push(node);node.castShadow=true;
      resources.add(node.geometry);
      for(const m of [node.material].flat()){
        resources.add(m);
        for(const t of Object.values(m))if(t?.isTexture)resources.add(t);
      }
    });
    const paintSize=settings.finish==='paint'?await applyPaint(model,doc,settings,signal,resources,parser.json.materials??[]):null;
    if(settings.finish==='clay'){
      const clay=new T.MeshStandardMaterial({color:0xdad6cd,roughness:.64,side:T.DoubleSide});
      resources.add(clay);for(const node of meshes)node.material=clay;
    }
    signal.throwIfAborted();
    model.updateMatrixWorld(true);
    const box=new T.Box3();
    model.traverseVisible(n=>{if(n.isMesh){
      if(!n.geometry.boundingBox)n.geometry.computeBoundingBox();
      box.union(n.geometry.boundingBox.clone().applyMatrix4(n.matrixWorld));
      for(const m of [n.material].flat())if(m.map)resources.add(m.map);
    }});
    const radius=box.getSize(new T.Vector3()).length()/2;
    reportTextures(resources);
    if(!(radius>0&&Number.isFinite(radius)))throw Error('没有可见模型');
    const center=box.getCenter(new T.Vector3()),pivot=new T.Group();
    pivot.scale.setScalar(1/radius);pivot.position.copy(center).multiplyScalar(-1/radius);
    pivot.add(model);scene.add(pivot);
    renderer=new T.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true});
    renderer.setPixelRatio(1);
    renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFShadowMap;
    renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;
    const pmrem=new T.PMREMGenerator(renderer),room=new RoomEnvironment();
    try{environment=pmrem.fromScene(room,.04);}finally{room.dispose();pmrem.dispose();}
    scene.environment=environment.texture;
    const sun=new T.DirectionalLight(),fill=new T.HemisphereLight(0xfff7ef,0x878ea4,.6);
    sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);
    Object.assign(sun.shadow.camera,{left:-2,right:2,top:2,bottom:-2,near:.1,far:15});
    sun.shadow.camera.updateProjectionMatrix();sun.shadow.bias=-.0004;sun.shadow.normalBias=.008;resources.add(sun.shadow);
    const plane=new T.Mesh(new T.PlaneGeometry(12,12),new T.ShadowMaterial({opacity:.48,color:0x15121a}));
    resources.add(plane.geometry);resources.add(plane.material);
    plane.rotateX(-Math.PI/2);plane.position.y=(box.min.y-center.y)/radius-.002;plane.receiveShadow=true;
    scene.add(sun,fill,plane);
    const gl=renderer.getContext();
    function draw(v,size,pass='preview'){
      if(signal.aborted||gl.isContextLost())throw Error('绘制中断，请重试');
      const pitch=radians(v.pitch),yaw=radians(v.yaw),a=radians(v.light);
      camera.fov=T.MathUtils.radToDeg(2*Math.atan(18/v.lens));camera.near=.01;camera.far=40;
      camera.position.setFromSphericalCoords(v.distance,Math.PI/2-pitch,yaw);
      camera.lookAt(0,0,0);camera.rotateZ(radians(v.roll));camera.updateProjectionMatrix();
      sun.position.set(Math.sin(a)*4,v.rig==='edge'?1.6:4,Math.cos(a)*4);
      sun.intensity=v.intensity;sun.color.set(v.rig==='daylight'?0xffe4c1:v.rig==='edge'?0xc3ddff:0xfff9f1);
      scene.environmentIntensity=v.rig==='soft'?.84:.38;
      fill.intensity=v.rig==='edge'?.2:.62;
      // Background belongs below both transparent passes. Shadows are never
      // composited into the subject, even when they overlap its silhouette.
      const shadow=pass==='shadow';
      scene.background=pass==='preview'&&!v.transparent?new T.Color(v.background):null;
      renderer.setClearColor(0x000000,0);
      plane.visible=shadow||pass==='preview'&&v.shadow;
      renderer.setSize(size,size,false);
      if(gl.drawingBufferWidth!==size||gl.drawingBufferHeight!==size)throw Error('显卡无法输出所选尺寸，请降低分辨率重试');
      // ShadowMap uses the camera layer mask too. Keep casters on layer 0
      // and suppress their color writes only for the dedicated shadow pass.
      camera.layers.set(0);
      const hidden=new Map();
      if(shadow)for(const n of meshes)for(const m of [n.material].flat()){
        if(!hidden.has(m))hidden.set(m,[m.colorWrite,m.depthWrite]);
        m.colorWrite=false;m.depthWrite=false;
      }
      try{renderer.render(scene,camera);}
      finally{for(const [m,[color,depth]] of hidden){m.colorWrite=color;m.depthWrite=depth;}}
      if(gl.isContextLost())throw Error('显卡连接中断，请重试');
      return renderer.domElement;
    }
    return {draw,dispose,paintSize};
  }catch(error){dispose();throw error;}
}
