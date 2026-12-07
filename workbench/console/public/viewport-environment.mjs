import * as THREE from 'three';
import {RoomEnvironment} from 'three/addons/environments/RoomEnvironment.js';
import {sceneOptions,SCENE_DEFAULTS} from './scene-options.mjs';
import {createInfiniteGround, createInfiniteGrid, createWorldAxes} from './viewport-ground.mjs';
import {processRenderLighting} from './uv-selection-geometry.mjs';

export function createViewportEnvironment({renderer, scene, host, bounds, request, getTarget}) {
  let settings = sceneOptions();
  const lights = scene.children.filter(object => object.isDirectionalLight);
  const ambient = scene.children.find(object => object.isHemisphereLight);
  while (lights.length < 3) {
    const light = new THREE.DirectionalLight(0xffffff, 1);
    scene.add(light);
    lights.push(light);
  }

  const room = new RoomEnvironment();
  const generator = new THREE.PMREMGenerator(renderer);
  const reflections = generator.fromScene(room, .04);
  room.dispose();
  generator.dispose();
  scene.environment = reflections.texture;

  const floor = createInfiniteGround();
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
    scene.environmentIntensity = plan.environment;
    scene.environmentRotation.y = plan.rotation;
    if (ambient) ambient.intensity = plan.ambient;
    renderer.shadowMap.enabled = current.ground;
    const model = plan.model;
    floor.visible = current.ground && !!model;
    grid.visible = current.grid && !!model;
    axes.visible = current.grid;
    if (!model) { request(); return; }
    const {center,radius,shadowExtent,shadowNear,shadowFar,shadowNormalBias} = model;
    lights.forEach((light, index) => {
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
    floor.userData.height = model.floor;
    floor.material.color.set(current.groundColor);
    floor.material.roughness = current.groundRoughness;
    grid.userData.height = current.ground ? model.grid : 0;
    grid.userData.step = model.gridStep;
    grid.userData.radius = radius;
    grid.userData.center = center;
    request();
  }

  return {
    set(raw) { settings = sceneOptions(raw); sync(); },
    sync,
    get: () => settings,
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
      const floorVisible=floor.visible,shadows=renderer.shadowMap.enabled,gridOrder=grid.renderOrder;
      const axesOrder=axes.renderOrder;
      floor.visible=false;grid.userData.overRender=true;renderer.shadowMap.enabled=false;
      // The traced image is already on the canvas; let the depth pass precede the grid.
      grid.renderOrder=2;axes.renderOrder=3;
      try{return action();}
      finally{floor.visible=floorVisible;grid.userData.overRender=false;grid.renderOrder=gridOrder;axes.renderOrder=axesOrder;renderer.shadowMap.enabled=shadows;}
    },
    dispose() {
      for (const object of [floor, grid, axes]) {
        scene.remove(object);
        object.geometry.dispose();
        object.material.dispose();
      }
      if (scene.environment === reflections.texture) scene.environment = null;
      reflections.dispose();
    }
  };
}
