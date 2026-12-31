import {test} from 'node:test';
import assert from 'node:assert/strict';
import {nativeInput,renderNativeFrame} from '../native-trace.mjs';
import {capacity} from '../public/uv-selection-geometry.mjs';
import {pathTraceOptions} from '../render-options.mjs';

const settings=pathTraceOptions({width:512,height:384,samples:32});
test('native renderer keeps the frozen camera and bindings, normalizes legacy lights and bounces',()=>{
  const input={settings:{...settings,maxBounces:0,camera:{fov:34}},
    lighting:{lights:[{name:'日光 1'},{name:'点光 2'},{name:'左前'},{kind:'spot'}]},
    textureSets:{Shell:{roughness:'/input/roughness.png'}}};
  const before=structuredClone(input);
  const frame=nativeInput(input);
  assert.deepEqual(input,before);
  assert.equal(frame.settings.maxBounces,1);
  assert.deepEqual(frame.settings.camera,input.settings.camera);
  assert.deepEqual(frame.lighting.lights.map(l=>l.kind),['sun','point','area','spot']);
  assert.deepEqual(frame.display,[1,1,1]);
  assert.equal(frame.referenceMemoryMiB,capacity.memoryMiB);
  assert.deepEqual(frame.textureSets,input.textureSets);
});

test('native renderer declines unsupported jobs with an actionable alternative',()=>{
  for(const option of [{device:'cpu'},{bitDepth:16},{fileFormat:'EXR'},{oidn:true},
    {transparent:true},{maxBounces:33},{samples:257},{width:8192,height:4096}]){
    assert.throws(()=>nativeInput({settings:{...settings,...option}}),/--native/);
  }
  for(const scene of [{lighting:{world:{}}},{region:{}},{optics:{enabled:true}},
    {visibility:{arm:false}},{glassSurfaces:{lens:{}}},{deliveredAtlas:{}},
    {modeling:{steps:[{}]}},{appearance:{viewTransform:'Raw'}}]){
    assert.throws(()=>nativeInput({settings,...scene}),/--native/);
  }
});

test('abort before starting the native worker does not launch an export',async()=>{
  const reason=Error('cancelled');
  await assert.rejects(renderNativeFrame({settings},{},{signal:AbortSignal.abort(reason)}),reason);
});
