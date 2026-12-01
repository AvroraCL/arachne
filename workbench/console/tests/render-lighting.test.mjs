import test from 'node:test';
import assert from 'node:assert/strict';
import {Box3,Vector3} from 'three';
import {checkRenderLighting,presetRenderLights,renderLightingDefaults} from '../public/render-lighting.mjs';
import {projectLightRig,studioGroundVisible,createStudioGround,placeStudioGround} from '../public/path-trace-lighting.mjs';
import {processRenderLighting,viewportGridFade} from '../public/uv-selection-geometry.mjs';
import {sceneOptions} from '../public/scene-options.mjs';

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
