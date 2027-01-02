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
  for(const option of [{device:'cpu'},{bitDepth:32},{fileFormat:'EXR'},
    {maxBounces:33},{samples:4097},{width:8193,height:4096}]){
    assert.throws(()=>nativeInput({settings:{...settings,...option}}),/--native/);
  }
  for(const scene of [{lighting:{world:{}}},
    {visibility:{arm:false}},{glassSurfaces:{lens:{}}},{deliveredAtlas:{}},
    {modeling:{steps:[{}]}},{appearance:{viewTransform:'Raw'}}]){
    assert.throws(()=>nativeInput({settings,...scene}),/--native/);
  }
});

test('native stills share delivery dimensions, lens, linear output and denoise settings',()=>{
  const optics={enabled:true,focusMode:'target',fStop:2.8};
  for(const fileFormat of ['OPEN_EXR','PNG']){
    const s={...settings,fileFormat,bitDepth:16,width:8192,height:8192,transparent:true,oidn:true,samples:4096};
    const plan=nativeInput({settings:s,optics});
    assert.deepEqual(plan.settings,s);assert.deepEqual(plan.optics,optics);
  }
});

test('native sky uses the same RGBE rows, sun and fog palette as the viewport',()=>{
  const world={sky:'daylight',azimuth:90,elevation:45,haze:.25,strength:1,fog:.1};
  const plan=nativeInput({settings,lighting:{world},glassSurfaces:{Lens:{ior:1.45}}});
  assert.equal(Buffer.from(plan.lighting.world.hdr,'base64').length,1024*512*4);
  assert.equal(plan.lighting.world.horizon.length,48);
  assert.ok(plan.lighting.world.sun.direction[1]>.7);
  assert.ok(!world.hdr);
  for(const value of [{lighting:{world:{...world,ocean:{}}}},{glassSurfaces:{Lens:{ior:1.5,iorMap:true}}}])
    assert.throws(()=>nativeInput({settings,...value}),/--native/);
});

test('abort before starting the native worker does not launch an export',async()=>{
  const reason=Error('cancelled');
  await assert.rejects(renderNativeFrame({settings},{},{signal:AbortSignal.abort(reason)}),reason);
});
