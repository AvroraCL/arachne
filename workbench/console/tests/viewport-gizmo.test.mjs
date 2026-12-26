import test from 'node:test';
import assert from 'node:assert/strict';
import {viewportAxisProjection} from '../public/uv-selection-geometry.mjs';
import * as THREE from 'three';
import {createElementGizmo} from '../public/viewport-element-gizmo.mjs';
import {checkRenderLighting,renderLightingDefaults,presetRenderLights} from '../public/render-lighting.mjs';
test('symmetric axes keep a deterministic SVG order despite floating-point camera drift',()=>{
  const axes=[0,2,1].flatMap(component=>[-1,1].map(sign=>({component,direction:component===2?-sign:sign})));
  const matrix=[1,0,1,0, 0,1,0,0, -1,0,1,0, 0,0,0,1];
  const order=p=>Array.from({length:6},(_,index)=>p[index*4+3]);
  const first=viewportAxisProjection(matrix,axes);
  matrix[2]+=1e-14;
  const second=viewportAxisProjection(matrix,axes);
  assert.deepEqual(order(first),[0,3,4,5,1,2]);
  assert.deepEqual(order(second),order(first));
  assert.deepEqual(Array.from(first.subarray(16,19)),[36,60,0]);
});

test('moving a close light along X keeps its valid height in preview and on commit',()=>{
  const light={...presetRenderLights('studio')[0],position:[.07,0,.02]};
  const lighting=checkRenderLighting({...renderLightingDefaults,preset:'custom',lights:[light]});
  const scene=new THREE.Scene(),domElement=Object.assign(new EventTarget(),{style:{}}),camera=new THREE.PerspectiveCamera();
  let preview,commit;
  const editor=createElementGizmo({scene,domElement,getCamera:()=>camera,setNavigation(){},request(){},
    onLivePreview:(spec,data)=>preview=data.position,onCommit:(spec,data)=>commit=data.position});
  editor.sync({visible:true,activeElement:{kind:'light',id:light.id},lighting});
  const {controls}=scene.children.find(child=>child.isTransformControlsRoot);
  controls.dispatchEvent({type:'dragging-changed',value:true});
  controls.object.position.x=.03;
  controls.dispatchEvent({type:'objectChange'});
  controls.dispatchEvent({type:'dragging-changed',value:false});
  editor.dispose();
  const expected=checkRenderLighting({...lighting,lights:[{...light,position:[.03,0,.02]}]}).lights[0].position;
  assert.deepEqual(preview,expected);
  assert.deepEqual(commit,expected);
});
