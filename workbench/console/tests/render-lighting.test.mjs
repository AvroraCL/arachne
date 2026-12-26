import test from 'node:test';
import assert from 'node:assert/strict';
import {Box3,Vector3,PerspectiveCamera,OrthographicCamera} from 'three';
import {checkRenderLighting,presetRenderLights,renderLightingDefaults,renderSceneLightPlan,resolvedLightKind} from '../public/render-lighting.mjs';
import {focalLengthFromFov,fovFromFocalLength} from '../public/render-optics.mjs';
import {projectLightRig,studioGroundVisible,createStudioGround,placeStudioGround,studioTraceCamera} from '../public/path-trace-lighting.mjs';
import {processRenderLighting,viewportGridFade} from '../public/uv-selection-geometry.mjs';
import {sceneOptions} from '../public/scene-options.mjs';
import {daylightReflections} from '../public/viewport-environment.mjs';

test('daylight reflection disk follows the viewport key light when rotated',()=>{
  const sky=daylightReflections();
  const {width,height,data}=sky.image;
  let peak=0;
  for(let i=0;i<data.length;i+=4)if(data[i]>data[peak])peak=i;
  assert.ok(data[peak]>10);
  const theta=((peak/4%width+.5)/width-.5)*2*Math.PI;
  const phi=(Math.floor(peak/4/width)+.5)/height*Math.PI;
  const disk=new Vector3(Math.cos(theta)*Math.sin(phi),-Math.cos(phi),Math.sin(theta)*Math.sin(phi));
  for(const rotation of [0,90,245]){
    const settings=sceneOptions({environment:'daylight',rotation});
    const plan=processRenderLighting({operation:'viewport',settings,bounds:[[0,0,0],[2,4,8]]});
    const key=new Vector3(...plan.model.lights[0].position).sub(new Vector3(...plan.model.center));
    assert.ok(disk.clone().applyAxisAngle(new Vector3(0,1,0),plan.rotation).angleTo(key)<.012);
  }
  sky.dispose();
});

test('custom render lights retain project coordinates, color and enabled state across both renderers',()=>{
  assert.deepEqual(checkRenderLighting(renderLightingDefaults),renderLightingDefaults);
  const [key,fill]=presetRenderLights('studio');
  const setup=checkRenderLighting({...renderLightingDefaults,preset:'custom',rotation:90,lightStrength:.5,lights:[
    {...key,name:' 主光 ',position:[1,0,2],width:.6,height:.4,color:'#80C0FF'},
    {...fill,enabled:false}
  ]});
  assert.equal(setup.lights[0].name,'主光');
  assert.equal(setup.lights[0].color,'#80c0ff');
  const lights=projectLightRig(setup,new Vector3(3,4,5),2);
  assert.equal(lights.length,1);
  assert.ok(lights[0].position.distanceTo(new Vector3(3,8,3))<1e-8);
  assert.equal(lights[0].intensity,1.4);
  assert.equal(lights[0].width,1.2);
  assert.equal(lights[0].height,.8);
  assert.equal(lights[0].color.getHexString(),'80c0ff');
  assert.throws(()=>checkRenderLighting({...setup,lights:[key,key]}),/区域灯/);
  assert.throws(()=>checkRenderLighting({...setup,lights:[{...key,position:[0,0,0]}]}),/区域灯/);
  assert.throws(()=>checkRenderLighting({...setup,lights:[{...key,name:'光'.repeat(61)}]}),/区域灯/);
  assert.throws(()=>checkRenderLighting({...setup,rotation:null}),/超出范围/);
  assert.deepEqual(projectLightRig({...setup,lightStrength:0},new Vector3(),2),[]);
});

test('lighting restores canonical snapshot order and keeps preset rigs isolated from edited custom lights',()=>{
  const lights=presetRenderLights('daylight');
  const change={...lights[0],intensity:0};
  const original={...renderLightingDefaults,preset:'daylight',ground:{enabled:true,color:'#624467'},lights:[change]};
  const shuffled=Object.fromEntries(Object.entries({...original,ground:{color:'#624467',enabled:true}}).reverse());
  assert.equal(JSON.stringify(checkRenderLighting(shuffled)),JSON.stringify(original));
  const center=new Vector3(3,4,5);
  const plan=projectLightRig(checkRenderLighting(shuffled),center,2);
  assert.equal(plan.length,3);
  assert.equal(plan[0].intensity,3.3);
  assert.deepEqual(plan[0].position.toArray(),[5,9.6,6.6]);
  assert.deepEqual(presetRenderLights('source'),presetRenderLights('studio'));
});

test('studio floor receives lighting below the model and releases transparent film',()=>{
  const source={...renderLightingDefaults,ground:{enabled:true,color:'#564F49'}};
  const settings=checkRenderLighting(source);
  assert.deepEqual(settings.ground,{enabled:true,color:'#564f49'});
  assert.equal(studioGroundVisible(renderLightingDefaults,false),false);
  assert.equal(studioGroundVisible(settings,false),true);
  assert.equal(studioGroundVisible(settings,true),false);
  const bounds=new Box3(new Vector3(2,-1,4),new Vector3(8,3,10)),plane=createStudioGround();
  placeStudioGround(plane,bounds,settings.ground.color);
  assert.equal(plane.material.color.getHexString(),'564f49');
  assert.equal(plane.position.x,5);
  assert.equal(plane.position.z,7);
  assert.ok(plane.position.y<bounds.min.y&&plane.position.y>bounds.min.y-.002);
  const {near,sweep:[start,end]}=plane.userData.studio;
  assert.ok(start>bounds.getSize(new Vector3()).length()/2&&end>start&&end*2<plane.scale.x/2);
  for(const camera of [new PerspectiveCamera(45,1.5,6,12),new OrthographicCamera(-3,3,2,-2,6,12)]){
    camera.position.set(9,4,11);
    camera.lookAt(plane.position);
    camera.updateMatrixWorld();
    const traced=studioTraceCamera(camera,plane);
    assert.equal(camera.near,6);
    assert.equal(traced.near,near);
    assert.equal(traced.far,camera.far);
    assert.ok(traced.matrixWorld.equals(camera.matrixWorld));
    for(const axis of [0,5])assert.ok(Math.abs(traced.projectionMatrix.elements[axis]-camera.projectionMatrix.elements[axis])<1e-12);
    assert.equal(studioTraceCamera(traced,plane),traced);
  }
  assert.throws(()=>checkRenderLighting({...source,ground:{enabled:true,color:'unknown'}}),/地面/);
  plane.geometry.dispose();plane.material.dispose();
});

test('the viewport shares the render rig and derives helper geometry from its model bounds',()=>{
  const settings=sceneOptions({environment:'studio',rotation:90,lightStrength:.5,
    environmentStrength:.8,exposure:2,groundHeight:.1});
  const plan=processRenderLighting({operation:'viewport',settings,bounds:[[-3,-4,0],[3,4,0]]});
  assert.deepEqual([plan.exposure,plan.rotation,plan.environment,plan.ambient],[4,Math.PI/2,1.6,.2]);
  assert.deepEqual(plan.model.center,[0,0,0]);
  const rig=projectLightRig({...renderLightingDefaults,rotation:90,lightStrength:.5},new Vector3(),5);
  assert.deepEqual(plan.model.lights,rig.map(light=>({position:light.position.toArray(),intensity:light.intensity})));
  const {radius,floor,grid,gridStep,shadowExtent,shadowNear,shadowFar}=plan.model;
  assert.deepEqual([radius,shadowExtent,shadowNear,shadowFar,gridStep],[5,7.5,.05,40,1]);
  assert.ok(Math.abs(floor+3.515)<1e-12);
  assert.ok(Math.abs(grid-floor-.0005)<1e-12);
  assert.equal(viewportGridFade(radius,floor+1,floor),80);
  assert.equal(viewportGridFade(radius,floor+20,floor),160);
  assert.equal(processRenderLighting({operation:'viewport',settings}).model,null);
});

test('physical light kinds instantiate distinct Three.js lights and scene plan keeps disabled lights for helpers',()=>{
  const setup=checkRenderLighting({...renderLightingDefaults,preset:'custom',lights:[
    {id:'l-pt',name:'点光 1',kind:'point',enabled:true,color:'#fff0dd',position:[1,-1,2],intensity:3,width:.2,height:.2},
    {id:'l-sun',name:'日光 1',kind:'sun',enabled:true,color:'#fff4de',position:[2,-2,4],intensity:4,width:.4,height:.4},
    {id:'l-spot',name:'聚光 1',kind:'spot',enabled:true,color:'#ffffff',position:[1,-2,3],intensity:3.5,width:.3,height:.3,spotAngle:60,spotBlend:.25},
    {id:'l-area',name:'面光 1',kind:'area',enabled:false,color:'#d8e8ff',position:[-2,1,2],intensity:2,width:1.4,height:.8}
  ]});
  assert.equal(setup.lights[0].kind,'point');
  assert.equal(setup.lights[2].spotAngle,60);
  assert.equal(setup.lights[2].spotBlend,.25);
  assert.equal(resolvedLightKind(setup.lights[1]),'sun');
  assert.throws(()=>checkRenderLighting({...setup,lights:[{...setup.lights[0],kind:'laser'}]}),/区域灯/);
  assert.throws(()=>checkRenderLighting({...setup,lights:[{...setup.lights[2],spotAngle:200}]}),/区域灯/);

  const rig=projectLightRig(setup,new Vector3(0,0,0),2);
  assert.equal(rig.length,3);
  assert.equal(rig[0].isPointLight,true);
  assert.equal(rig[1].isDirectionalLight,true);
  assert.equal(rig[2].isSpotLight,true);
  assert.ok(Math.abs(rig[2].angle-Math.PI/6)<1e-6);
  assert.equal(rig[2].penumbra,.25);

  const scenePlan=renderSceneLightPlan(setup,[0,0,0],2);
  assert.equal(scenePlan.length,4);
  assert.equal(scenePlan[3].enabled,false);
  assert.equal(scenePlan[3].kind,'area');
});

test('Rust 36mm full-frame focal length and vertical FOV convert accurately',()=>{
  const fov50=fovFromFocalLength(50,16/9);
  assert.ok(fov50>22&&fov50<24,'50mm on 16:9 horizontal-fit 36mm sensor is ~22.9 deg vertical FOV');
  const back50=focalLengthFromFov(fov50,16/9);
  assert.ok(Math.abs(back50-50)<1e-6);
  const fov35=fovFromFocalLength(35,4/3);
  const back35=focalLengthFromFov(fov35,4/3);
  assert.ok(Math.abs(back35-35)<1e-6);
});
