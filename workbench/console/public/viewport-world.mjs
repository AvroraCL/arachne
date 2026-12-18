import {createOcean} from './ocean.mjs';
import * as T from 'three';
import {worldKey,worldSun,worldTexture} from './world-texture.mjs';
import {createToonComposite} from './toon-composite.mjs';

export function createViewportWorld(scene,renderer){
  const post=createToonComposite();
  let sun,sky,key,rigKey,ocean,seconds=0;
  function clearSun(){
    if(sun){scene.remove(sun,sun.target);sun.shadow.dispose();sun=null;}
  }
  function dispose(){
    clearSun();
    ocean?.dispose();ocean=null;
    scene.backgroundIntensity=1;
    if(scene.environment===sky)scene.environment=null;
    if(scene.background===sky)scene.background=null;
    sky?.dispose();sky=key=rigKey=null;
    post.dispose();
  }
  function sync(lighting,center,radius){
    const world=lighting?.world;
    if(!world){if(sky)dispose();return;}
    const next=worldKey(world,key);
    if(next!==key){
      const replacement=worldTexture(world);
      sky?.dispose();sky=replacement;key=next;
    }
    scene.environment=sky;
    scene.environmentIntensity=lighting.environmentStrength;
    scene.environmentRotation.y=0;
    scene.backgroundIntensity=2**(world.backgroundEv||0);
    if(world.background)scene.background=sky;
    else if(scene.background)scene.background=new T.Color(lighting.environmentColor);
    const rig=JSON.stringify([center,radius,world.azimuth,world.elevation,world.rotation,
      world.haze,world.sky,world.strength,world.ocean,lighting.environmentStrength]);
    if(rigKey===rig){renderer.shadowMap.enabled=sun.castShadow;return;}
    clearSun();
    sun=worldSun(world,new T.Vector3(...center),radius);
    sun.castShadow=world.strength>0;
    sun.shadow.mapSize.set(2048,2048);
    Object.assign(sun.shadow.camera,{left:-radius,right:radius,top:radius,bottom:-radius,
      near:radius*.1,far:radius*4});
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.normalBias=radius*.00038;
    sun.shadow.bias=-.000035;
    renderer.shadowMap.enabled=sun.castShadow;
    scene.add(sun,sun.target);
    if(world.ocean){
      if(ocean)ocean.update(world.ocean,sun,lighting.environmentStrength);
      else{
        ocean=createOcean(world.ocean,sun,lighting.environmentStrength);
        scene.add(ocean.mesh);
      }
      ocean.setTime(seconds);
    }else{ ocean?.dispose();ocean=null; }
    rigKey=rig;
  }
  function draw(camera,world){
    if(!world?.fog){renderer.render(scene,camera);return;}
    post.draw(renderer,scene,camera,{world,bloom:0,aperture:0,fringe:0,focus:1},renderer.getDrawingBufferSize(new T.Vector2()));
  }
  return {sync,dispose,draw,follow(root,trail){ocean?.follow(root,trail);},
    hideOcean(){
      const mesh=ocean?.mesh,visible=mesh?.visible;
      if(mesh)mesh.visible=false;
      return ()=>{if(mesh)mesh.visible=visible;};
    },setTime(t){seconds=t;ocean?.setTime(t);}};
}
