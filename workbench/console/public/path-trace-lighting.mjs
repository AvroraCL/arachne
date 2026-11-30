import * as THREE from 'three';
import {renderLightPlan,renderLightingDefaults} from './render-lighting.mjs';
import {displayParameters,renderAppearanceDefaults} from './render-appearance.mjs';

const toneMappings={
  AgX:THREE.AgXToneMapping,Standard:THREE.LinearToneMapping,'Khronos PBR Neutral':THREE.NeutralToneMapping,
  Filmic:THREE.ACESFilmicToneMapping,Raw:THREE.NoToneMapping
};

export function projectTone(appearance=renderAppearanceDefaults,toneMappingExposure=displayParameters(appearance)[0]){
  return {toneMapping:toneMappings[appearance.viewTransform],toneMappingExposure};
}

export function projectLightRig(settings,center,radius){
  return renderLightPlan(settings||renderLightingDefaults,center.toArray(),radius).map(spec=>{
    const light=new THREE.RectAreaLight(spec.color,spec.intensity,spec.width,spec.height);
    light.name=spec.name;
    light.position.fromArray(spec.position);
    light.lookAt(center);
    return light;
  });
}

export function createStudioGround(){
  const ground=new THREE.Mesh(new THREE.PlaneGeometry(1,1),new THREE.MeshStandardMaterial({side:THREE.DoubleSide}));
  ground.rotation.x=-Math.PI/2;
  return ground;
}

export function studioGroundVisible(lighting,transparent){
  return lighting?.ground?.enabled===true&&!transparent;
}

export function placeStudioGround(ground,bounds,color,roughness=.78,height=-.0002){
  const center=bounds.getCenter(new THREE.Vector3());
  const radius=Math.max(.001,bounds.getSize(new THREE.Vector3()).length()/2);
  ground.material.color.set(color);
  ground.material.roughness=roughness;
  ground.position.set(center.x,bounds.min.y+radius*height,center.z);
  ground.scale.set(radius*80,radius*80,1);
}

export function projectEnvironment(library,settings){
  const color=(settings||renderLightingDefaults).environmentColor;
  const environment=new library.GradientEquirectTexture(64);
  environment.topColor.set(color);
  environment.bottomColor.copy(environment.topColor).multiplyScalar(.45);
  environment.update();
  return environment;
}
