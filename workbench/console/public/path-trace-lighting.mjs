import * as THREE from 'three';
import {renderLightPlan,renderLightingDefaults,resolvedLightKind} from './render-lighting.mjs';
import {displayParameters,renderAppearanceDefaults} from './render-appearance.mjs';
import {processRenderLighting} from './uv-selection-geometry.mjs';

import {worldTexture,worldSun} from './world-texture.mjs';

const toneMappings={
  AgX:THREE.AgXToneMapping,Standard:THREE.LinearToneMapping,'Khronos PBR Neutral':THREE.NeutralToneMapping,
  Filmic:THREE.ACESFilmicToneMapping,Raw:THREE.NoToneMapping
};

export function projectTone(appearance=renderAppearanceDefaults,toneMappingExposure=displayParameters(appearance)[0]){
  return {toneMapping:toneMappings[appearance.viewTransform],toneMappingExposure};
}

export function projectLightRig(settings,center,radius){
  if(settings?.world){
    const sun=worldSun(settings.world,center,radius);
    if(settings.preset!=='custom')return [sun];
    const {world,...local}=settings;
    return [sun,...projectLightRig(local,center,radius)];
  }
  return renderLightPlan(settings||renderLightingDefaults,center.toArray(),radius).map(spec=>{
    const kind=resolvedLightKind(spec);
    let light;
    if(kind==='point'){
      light=new THREE.PointLight(spec.color,spec.intensity*Math.max(1,radius*radius));
      light.position.fromArray(spec.position);
    }else if(kind==='sun'){
      light=new THREE.DirectionalLight(spec.color,spec.intensity);
      light.position.fromArray(spec.position);
      light.target.position.copy(center);
    }else if(kind==='spot'){
      const angle=THREE.MathUtils.degToRad(Math.max(1,Math.min(175,spec.spotAngle??45))/2);
      light=new THREE.SpotLight(spec.color,spec.intensity*Math.max(1,radius*radius),0,angle,spec.spotBlend??.15);
      light.position.fromArray(spec.position);
      light.target.position.copy(center);
    }else{
      light=new THREE.RectAreaLight(spec.color,spec.intensity,spec.width,spec.height);
      light.position.fromArray(spec.position);
      light.lookAt(center);
    }
    light.name=spec.name;
    light.userData.lightKind=kind;
    return light;
  });
}

export function createStudioGround(){
  const ground=new THREE.Mesh(new THREE.PlaneGeometry(1,1),new THREE.MeshStandardMaterial({side:THREE.DoubleSide}));
  ground.rotation.x=-Math.PI/2;
  return ground;
}

export function studioGroundVisible(lighting,transparent){
  return lighting?.ground?.enabled===true&&!transparent&&!lighting.world?.ocean;
}

export function placeStudioGround(ground,bounds,color,roughness=.78,height=-.0002){
  const {position,scale,sweep,near}=processRenderLighting({operation:'studioGround',
    bounds:[bounds.min.toArray(),bounds.max.toArray()],height});
  ground.userData.studio={sweep,near};
  ground.material.color.set(color);
  ground.material.roughness=roughness;
  ground.position.fromArray(position);
  ground.scale.set(scale,scale,1);
}

// The tracer starts each ray on the near plane. Keep the editor's tight
// depth buffer for picking and overlays, but include the floor in front of it.
export function studioTraceCamera(camera,ground){
  const near=ground.userData.studio.near;
  if(camera.near<=near)return camera;
  const trace=camera.clone(false);
  trace.near=near;
  trace.updateProjectionMatrix();
  return trace;
}

// Restrict the sweep to the directly visible receiver. Secondary rays still
// see the physical floor, so the background cannot tint or shadow the model.
function compileStudioFloor(shader){
  const anchor='if ( material.matte && state.firstRay ) {';
  if(!shader.fragmentShader.includes(anchor))throw Error('路径追踪地面着色器不兼容');
  shader.fragmentShader='uniform int studioMaterial;\nuniform vec4 studioSweep;\n'+
    shader.fragmentShader.replace(anchor,`
      if (state.firstRay && int(materialIndex) == studioMaterial) {
        vec2 offset = ray.origin.xz + ray.direction.xz * surfaceHit.dist - studioSweep.xy;
        float start = studioSweep.z, end = studioSweep.w;
        // Use reciprocal distance for an even transition in perspective.
        float behind = dot(offset, -cameraWorldMatrix[2].xz);
        float sweep = 1.0 - smoothstep(start / end, 1.0, start / max(start, behind));
        float fade = max(sweep, smoothstep(end, 2.0 * end, length(offset)));
        if (fade > 0.0) {
          if (backgroundAlpha == 0.0) {
            gl_FragColor.a = 1.0 - fade;
          } else {
            gl_FragColor.rgb += fade * sampleBackground(ray.direction, vec2(0.5));
            state.throughputColor *= 1.0 - fade;
          }
          if (fade >= 1.0) break;
        }
      }
    `+anchor);
}

// setScene rebuilds the material table. Resolve the receiver by identity
// each time, including after objects are hidden or the ground is disabled.
export function installStudioFloor(engine){
  const material=engine._pathTracer.material,{uniforms}=material;
  if(!uniforms.studioMaterial){
    uniforms.studioMaterial={value:-1};
    uniforms.studioSweep={value:new THREE.Vector4()};
    const before=material.onBeforeCompile;
    material.onBeforeCompile=function(shader,renderer){
      compileStudioFloor(shader);
      before?.call(this,shader,renderer);
    };
    material.needsUpdate=true;
  }
}
export function syncStudioFloor(engine,ground){
  if(ground)installStudioFloor(engine);
  const {uniforms}=engine._pathTracer.material;
  if(!uniforms.studioMaterial)return;
  uniforms.studioMaterial.value=ground?engine._materials.indexOf(ground.material):-1;
  if(ground)uniforms.studioSweep.value.set(ground.position.x,ground.position.z,...ground.userData.studio.sweep);
}

export function projectEnvironment(library,settings){
  if(settings?.world)return worldTexture(settings.world);
  const color=(settings||renderLightingDefaults).environmentColor;
  const environment=new library.GradientEquirectTexture(64);
  environment.topColor.set(color);
  environment.bottomColor.copy(environment.topColor).multiplyScalar(.45);
  environment.update();
  return environment;
}
