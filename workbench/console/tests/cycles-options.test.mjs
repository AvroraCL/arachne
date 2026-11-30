import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cyclesOptions} from '../cycles-options.mjs';
import {cyclesViewRequest} from '../paint-cycles-view.mjs';
import {createCyclesSessionProtocol} from '../public/uv-selection-geometry.mjs';
import {checkRenderRegion,renderRegionPixels} from '../public/render-region.mjs';
import {checkRenderVisibility,updateRenderVisibility} from '../public/render-visibility.mjs';
import {cyclesLightPathDefaults,checkCyclesLightPaths} from '../public/cycles-light-paths.mjs';
const camera={projection:'perspective',eye:[1,2,3],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:10};
test('Cycles accepts a finite perspective or orthographic camera and preserves its values',()=>{for(const projection of ['perspective','orthographic']){const result=cyclesOptions({camera:{...camera,projection},samples:128,width:1200,height:800});assert.equal(result.camera.projection,projection);assert.deepEqual(result.camera.eye,[1,2,3]);assert.equal(result.samples,128);}});
test('Cycles rejects degenerate cameras, nonfinite vectors, invalid resolution and texture traversal',()=>{for(const value of [{camera:{...camera,eye:[0,0,0]}},{camera:{...camera,up:[1,2,3]}},{camera:{...camera,eye:[NaN,2,3]}},{width:4097},{samples:0},{samples:4097},{bitDepth:12},{textureJobId:'../other-project'}])assert.throws(()=>cyclesOptions(value));});
test('Cycles defaults do not imply that the current 2D revision is baked',()=>{const result=cyclesOptions();assert.equal(result.textureJobId,null);assert.equal(result.camera,null);assert.equal(result.samples,64);});
test('Cycles keeps the explicit denoising choice and rejects invalid values',()=>{assert.equal(cyclesOptions({denoise:false}).denoise,false);assert.equal(cyclesOptions({denoise:true}).denoise,true);assert.equal(cyclesOptions().denoise,undefined);assert.throws(()=>cyclesOptions({denoise:'false'}),/降噪/);});
test('advanced Cycles controls validate and preserve explicit settings without changing old requests',()=>{
  const advanced={device:'cpu',adaptive:false,noiseThreshold:.035,maxBounces:5,transparent:true};
  const result=cyclesOptions(advanced);for(const [key,value] of Object.entries(advanced))assert.equal(result[key],value);
  for(const key of Object.keys(advanced))assert.equal(cyclesOptions()[key],undefined);
  for(const bad of [{device:'metal'},{adaptive:1},{transparent:'true'},{noiseThreshold:NaN},{noiseThreshold:-1},{noiseThreshold:1.1},{maxBounces:1.1},{maxBounces:65}])assert.throws(()=>cyclesOptions(bad));
});

test('render requests preserve the viewport minimum and validate pass memory at the exact limit',()=>{
  const lights={...cyclesLightPathDefaults,volumeBounces:0,refractiveCaustics:false};
  const viewport=cyclesOptions({width:16,height:17,samples:1,lightPaths:lights},{minDimension:16});
  assert.deepEqual(viewport.lightPaths,checkCyclesLightPaths(lights));
  assert.throws(()=>cyclesOptions({width:16,height:17}),/超出范围/);
  assert.throws(()=>cyclesOptions({lightPaths:{...lights,glossyBounces:.5}}),/光泽设置无效/);
  const square={width:4096,height:4096,fileFormat:'OPEN_EXR'};
  assert.deepEqual(cyclesOptions({...square,renderPasses:['environment','ao']}).renderPasses,['ao','environment']);
  assert.throws(()=>cyclesOptions({...square,renderPasses:['environment','ao','depth']}),/占用较大/);
  assert.throws(()=>cyclesOptions({textureJobId:NaN}),/贴图任务编号无效/);
  assert.throws(()=>cyclesOptions({camera:Infinity}),/相机投影无效/);
});

test('Cycles draft enforces its resolution and sample caps and sorts hidden object names',()=>{
  const settings={camera,width:960,height:16,samples:16};
  const request=cyclesViewRequest({settings,hiddenObjects:['\ue000','😀','镜片','镜片']});
  assert.equal(request.quality,'draft');
  assert.equal(request.settings.bitDepth,8);
  assert.deepEqual(request.hiddenObjects,['镜片','😀','\ue000']);
  for(const patch of [{width:961},{samples:17},{bitDepth:16},{fileFormat:'OPEN_EXR'},{camera:null}])
    assert.throws(()=>cyclesViewRequest({settings:{...settings,...patch}}),/使用 8 位 PNG/);
});

test('render region retains the same bounds for cropped and full-frame outputs',()=>{
  const region={enabled:true,crop:true,x0:.13,y0:.23,x1:.97,y1:1};
  const frame=[149,161],pixels=[19,37,145,161];
  assert.deepEqual(renderRegionPixels(region,...frame),{frame,pixels,crop:true,output:[126,124]});
  assert.deepEqual(renderRegionPixels({...region,crop:false},...frame),{frame,pixels,crop:false,output:frame});
  assert.equal(renderRegionPixels({...region,enabled:false},...frame),null);
  for(const patch of [{x0:'0.13'},{y0:NaN},{x1:.131},{y1:1.01},{crop:1},{extra:true}])
    assert.throws(()=>checkRenderRegion({...region,...patch}),/渲染区域无效/);
});

test('render visibility saves only deviations and validates every object in a batch',()=>{
  const source={面框:true,error:false,镜片:true};
  const previous={面框:false,镜片:false};
  assert.deepEqual(updateRenderVisibility(source,previous,{面框:true,error:true}),{error:true,镜片:false});
  assert.deepEqual(updateRenderVisibility(source,{error:true},{error:false}),{});
  assert.deepEqual(previous,{面框:false,镜片:false});
  assert.throws(()=>updateRenderVisibility(source,previous,{面框:true,未知:false}),/找不到渲染物体：未知/);
  assert.throws(()=>updateRenderVisibility(source,previous,{}),/请选择/);
  assert.deepEqual(Object.keys(checkRenderVisibility({'\ue000':false,'😀':true,error:true})),['error','😀','\ue000']);
  for(const bad of [{面框:null},{面框:new Boolean(true)},{面框:undefined},{['__proto__']:true},{['😀'.repeat(129)]:false}])
    assert.throws(()=>checkRenderVisibility(bad),/渲染显隐无效/);
});


test('Cycles session acknowledgments preserve pending leases and reject frames overtaken during file reads',t=>{
  const session=createCyclesSessionProtocol();
  t.after(session.close);
  const event=value=>session.event('ARACHNE_CYCLES_VIEW '+JSON.stringify(value));
  const frame={sequence:2,revision:7,number:1,width:640,height:480,device:'CPU',quality:'draft',
    session:'a'.repeat(32),sha256:'b'.repeat(64)};
  session.target(1,7,false);session.register(1,'7:draft');
  session.target(2,7,false);session.register(2,'7:detail');
  assert.deepEqual(event({kind:'applied',sequence:1}),{kind:'applied',released:[]});

  // The client returned to draft before the detail job could be acknowledged.
  session.target(3,7,false);session.register(3,'7:draft');
  assert.deepEqual(event({kind:'applied',sequence:2}),{kind:'applied',released:[]});
  assert.deepEqual(event({kind:'applied',sequence:3}),{kind:'applied',released:['7:detail']});
  assert.deepEqual(event({kind:'applied',sequence:2}),{kind:'ignore'});
  assert.equal(event({kind:'frame',...frame}).kind,'frame');
  session.target(4,7,true);
  assert.equal(session.publish(frame),false);
  session.target(5,7,false);
  assert.equal(session.publish(frame),true);
  assert.equal(session.hasFrame(0),true);
  assert.equal(session.hasFrame(1),false);
  assert.equal(event({kind:'frame',...frame}).kind,'ignore');
  session.target(6,8,false);
  assert.equal(session.hasFrame(0),false);
  assert.equal(event({kind:'frame',...frame,number:2}).kind,'ignore');
});
