import * as THREE from 'three';
import {daylight} from './world-texture.mjs';

// The proof borrows the current meshes and PBR maps. No readbacks, cloned
// textures, shader edits, or project lighting changes, even while scrubbing.
export function createPaintProof(){
  const sun=new THREE.DirectionalLight();
  let previous;
  const hidden=[],flipped=new Set();
  function draw({scene,root,render},settings){
    const {azimuth,elevation,intensity,invertY}=settings;
    if(!previous||azimuth!==previous.azimuth||elevation!==previous.elevation||intensity!==previous.intensity){
      const {direction,color,gain}=daylight({azimuth,elevation,haze:.25});
      sun.position.fromArray(direction);
      sun.color.fromArray(color);
      sun.intensity=gain*intensity;
      previous=settings;
    }
    // Correct once per Vector2, including instanced and multi-material meshes.
    function flip(material){
      if(!material?.normalMap||material.normalMapType!==THREE.TangentSpaceNormalMap)return;
      const scale=material.normalScale;
      if(!scale||flipped.has(scale))return;
      flipped.add(scale);
      scale.y=-scale.y;
    }
    const ambient=scene.environmentIntensity;
    try{
      scene.traverseVisible(object=>{if(object.isLight)hidden.push(object);});
      for(const light of hidden)light.visible=false;
      scene.add(sun);
      scene.environmentIntensity=.35;
      if(invertY)root.traverseVisible(mesh=>{
        if(!mesh.isMesh)return;
        if(Array.isArray(mesh.material))mesh.material.forEach(flip);
        else flip(mesh.material);
      });
      render();
    }finally{
      for(const scale of flipped)scale.y=-scale.y;
      flipped.clear();
      scene.environmentIntensity=ambient;
      scene.remove(sun);
      for(const light of hidden)light.visible=true;
      hidden.length=0;
    }
  }
  return {draw,dispose(){sun.removeFromParent();sun.dispose();}};
}
