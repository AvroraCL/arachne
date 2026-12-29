import {sameLighting} from './lighting-state.mjs';
import {createViewportWorld} from './viewport-world.mjs';
import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {sceneOptions,SCENE_DEFAULTS} from './scene-options.mjs';
import {createInfiniteGround, createSolidGroundMaterial, createInfiniteGrid, createWorldAxes} from './viewport-ground.mjs';
import {processRenderLighting} from './uv-selection-geometry.mjs';
import {presetRenderLights,renderLightPlan,resolvedLightKind} from './render-lighting.mjs';
import {worldTexture} from './world-texture.mjs';

// Build once in the unrotated rig frame. Three rotates the reflection lookup
// with the lights, so dragging the rotation control never rebuilds the sky.
export function daylightReflections(){
  const [{position:[x,y,z]}]=presetRenderLights('daylight');
  // The rig is Z-up. The viewport maps (x,y,z) to (x,z,-y).
  return worldTexture({sky:'daylight',haze:.25,
    azimuth:(THREE.MathUtils.radToDeg(Math.atan2(x,-y))+360)%360,
    elevation:THREE.MathUtils.radToDeg(Math.atan2(z,Math.hypot(x,y)))});
}

function captureDaylight(renderer){
  const map=daylightReflections();
  const generator=new THREE.PMREMGenerator(renderer);
  try{return generator.fromEquirectangular(map);}
  finally{generator.dispose();map.dispose();}
}

function captureStudio(renderer){
  const room=new RoomEnvironment();
  const generator=new THREE.PMREMGenerator(renderer);
  try{return generator.fromScene(room,.04);}
  finally{generator.dispose();room.dispose();}
}

export function createViewportEnvironment({renderer, scene, host, bounds, request, getTarget}) {
  let settings = sceneOptions();
  let customLighting = null;
  const customLightsGroup = new THREE.Group();
  customLightsGroup.name = '__arachne_custom_viewport_lights__';
  customLightsGroup.userData.isSceneHelper = true;
  const lights = scene.children.filter(object => object.isDirectionalLight);
  const ambient = scene.children.find(object => object.isHemisphereLight);
  while (lights.length < 3) {
    const light = new THREE.DirectionalLight(0xffffff, 1);
    scene.add(light);
    lights.push(light);
  }
  scene.add(customLightsGroup);

  let reflections=captureStudio(renderer),sky;
  scene.environment = reflections.texture;

  const world=createViewportWorld(scene,renderer);
  const floor = createInfiniteGround();
  const solidFloor = createSolidGroundMaterial();
  const grid = createInfiniteGrid(getTarget);
  const axes = createWorldAxes(getTarget);
  const wireBackground=new THREE.Color('#3f3f3f');
  scene.add(floor, grid, axes);
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  function sync() {
    const current = settings;
    const plan = processRenderLighting({operation:'viewport',settings:current,
      bounds:bounds.isEmpty()?null:[bounds.min.toArray(),bounds.max.toArray()]});
    renderer.toneMappingExposure = plan.exposure;
    scene.background = current.background === 'solid' ? new THREE.Color(current.backgroundColor) : null;
    host.style.background = current.background === 'gradient'
      ? `linear-gradient(${current.backgroundTop}, ${current.backgroundColor})`
      : current.background === 'transparent'
        ? 'repeating-conic-gradient(#323232 0% 25%, #252525 0% 50%) 0 0 / 20px 20px'
        : current.backgroundColor;
    const outdoors = current.environment==='daylight' && !customLighting && !!plan.model;
    if(outdoors)sky??=captureDaylight(renderer);
    else if(sky){sky.dispose();sky=null;}
    scene.environment = outdoors ? sky.texture : reflections.texture;
    // The linear sky already includes the sun and horizon. Only the room
    // capture needs the studio's exposure compensation.
    scene.environmentIntensity = outdoors ? current.environmentStrength : plan.environment;
    scene.environmentRotation.y = plan.rotation;
    if (ambient) ambient.intensity = plan.ambient;
    renderer.shadowMap.enabled = current.ground;
    const model = plan.model;
    floor.visible = current.ground && !!model && !customLighting?.world?.ocean;
    // Navigation overlays also belong to scenes with only cameras and lights.
    grid.visible = current.grid;
    axes.visible = current.grid;
    grid.userData.height = current.ground && model ? model.grid : 0;
    grid.userData.step = model?.gridStep ?? 1;
    grid.userData.radius = model?.radius ?? 1;
    grid.userData.center = model?.center;
    if (!model) { world.dispose();request();return; }
    const {center,radius,shadowExtent,shadowNear,shadowFar,shadowNormalBias} = model;
    const useCustom = customLighting?.preset === 'custom' && Array.isArray(customLighting.lights);
    while (customLightsGroup.children.length) customLightsGroup.remove(customLightsGroup.children[0]);
    if (useCustom) {
      lights.forEach(light => { light.visible = false; });
      const planned = renderLightPlan(customLighting, center, radius);
      const centerVec = new THREE.Vector3(...center);
      for (const spec of planned) {
        const kind = resolvedLightKind(spec);
        let l;
        if (kind === 'point') {
          l = new THREE.PointLight(spec.color, spec.intensity * Math.max(1, radius * radius) * .9, 0, 2);
          l.position.fromArray(spec.position);
        } else if (kind === 'spot') {
          const halfAngle = THREE.MathUtils.degToRad(Math.max(2, Math.min(175, spec.spotAngle ?? 45)) / 2);
          l = new THREE.SpotLight(spec.color, spec.intensity * Math.max(1, radius * radius) * 1.1, 0, halfAngle, spec.spotBlend ?? .15, 2);
          l.position.fromArray(spec.position);
          l.target.position.copy(centerVec);
          customLightsGroup.add(l.target);
        } else {
          // Sun and Area lights render crisply in real-time WebGL via directional illumination.
          const areaGain = kind === 'area' ? Math.min(2.2, Math.max(.55, Math.sqrt((spec.width * spec.height) / Math.max(radius * radius, 1e-4)) * .9)) : 1;
          l = new THREE.DirectionalLight(spec.color, spec.intensity * areaGain * .85);
          l.position.fromArray(spec.position);
          l.target.position.copy(centerVec);
          customLightsGroup.add(l.target);
        }
        customLightsGroup.add(l);
      }
    } else {
      lights.forEach((light, index) => {
        light.visible = true;
        const {position,intensity} = model.lights[index % 3];
        light.position.fromArray(position);
        light.intensity = intensity;
        light.target.position.fromArray(center);
        if (!light.target.parent) scene.add(light.target);
        light.castShadow = current.ground && index === 0;
        light.shadow.mapSize.set(2048, 2048);
        Object.assign(light.shadow.camera, {
          left: -shadowExtent, right: shadowExtent, top: shadowExtent, bottom: -shadowExtent,
          near: shadowNear, far: shadowFar
        });
        light.shadow.camera.updateProjectionMatrix();
        light.shadow.normalBias = shadowNormalBias;
        light.shadow.bias = -.00002;
      });
    }
    if(customLighting?.world){
      lights.forEach(l=>{l.visible=false;});
      if(ambient)ambient.intensity=0;
    }
    world.sync(customLighting,center,radius);
    floor.userData.height = model.floor;
    floor.material.color.set(current.groundColor);
    floor.material.roughness = current.groundRoughness;
    request();
  }

  return {
    set(raw) { settings = sceneOptions(raw); sync(); },
    setCustomLighting(lighting) {
      const next = lighting?.world||lighting?.preset === 'custom' ? lighting : null;
      if(sameLighting(next,customLighting))return;
      customLighting = next;
      sync();
    },
    sync,
    restore(){
      // Reflection captures only live in GPU render targets. Source maps,
      // ocean history and light transforms still live on the CPU.
      const next=captureStudio(renderer);
      reflections.dispose();
      reflections=next;
      sky?.dispose();sky=null;
      sync();
    },
    setWorldTime:world.setTime,followHull:world.follow,
    drawWorld:camera=>world.draw(camera,customLighting?.world),
    get: () => settings,
    drawTransparent(draw){
      const background=scene.background,visible=floor.visible;
      scene.background=null;floor.visible=false;
      try{draw();}finally{scene.background=background;floor.visible=visible;}
    },
    drawSolid(draw){
      const original=floor.material,shadows=renderer.shadowMap.enabled;
      floor.material=solidFloor;renderer.shadowMap.enabled=false;
      try{return draw();}
      finally{floor.material=original;renderer.shadowMap.enabled=shadows;}
    },
    drawWireframe(through,draw){
      const depthTest=grid.material.depthTest,background=scene.background,floorVisible=floor.visible;
      if(settings.background===SCENE_DEFAULTS.background&&settings.backgroundColor===SCENE_DEFAULTS.backgroundColor&&settings.backgroundTop===SCENE_DEFAULTS.backgroundTop)
        scene.background=wireBackground;
      grid.userData.wireframe=true;
      floor.visible=false;
      if(through)grid.material.depthTest=axes.material.depthTest=false;
      try{return draw();}finally{
        grid.material.depthTest=axes.material.depthTest=depthTest;grid.userData.wireframe=false;
        scene.background=background;floor.visible=floorVisible;
      }
    },
    drawRenderOverlays(action) {
      const restoreOcean=world.hideOcean();
      const floorVisible=floor.visible,shadows=renderer.shadowMap.enabled,gridOrder=grid.renderOrder;
      const axesOrder=axes.renderOrder;
      floor.visible=false;grid.userData.overRender=true;renderer.shadowMap.enabled=false;
      // The traced image is already on the canvas; let the depth pass precede the grid.
      grid.renderOrder=2;axes.renderOrder=3;
      try{return action();}
      finally{restoreOcean();floor.visible=floorVisible;grid.userData.overRender=false;grid.renderOrder=gridOrder;axes.renderOrder=axesOrder;renderer.shadowMap.enabled=shadows;}
    },
    dispose() {
      solidFloor.dispose();
      world.dispose();
      for (const object of [floor, grid, axes, customLightsGroup]) {
        scene.remove(object);
        object.geometry?.dispose?.();
        object.material?.dispose?.();
      }
      if (scene.environment === reflections.texture || scene.environment === sky?.texture) scene.environment = null;
      sky?.dispose();
      reflections.dispose();
    }
  };
}
