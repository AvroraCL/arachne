import {test} from 'node:test';
import assert from 'node:assert/strict';
import {pathTraceOptions} from '../render-options.mjs';
import {hardwareRenderArgs} from '../render-browser.mjs';
import {checkRenderRegion,renderRegionPixels} from '../public/render-region.mjs';
import {checkRenderVisibility,updateRenderVisibility} from '../public/render-visibility.mjs';
import {shouldReportRenderSample} from '../public/uv-selection-geometry.mjs';

test('headless film and still renders enable GPU acceleration and use Metal only on macOS',()=>{
  assert.deepEqual(hardwareRenderArgs('darwin'),['--enable-gpu','--use-angle=metal']);
  for(const os of ['linux','win32']){
    assert.deepEqual(hardwareRenderArgs(os,'auto'),['--enable-gpu','--use-angle=vulkan']);
    assert.deepEqual(hardwareRenderArgs(os,'default'),['--enable-gpu']);
  }
});

const camera={projection:'perspective',eye:[1,2,3],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:10};
test('formal output reports the first and last samples and coalesces intermediate samples',()=>{
  assert.equal(shouldReportRenderSample(0,0,1024,1000),false);
  assert.equal(shouldReportRenderSample(0,1,1024,0),true);
  assert.equal(shouldReportRenderSample(1,2,1024,249),false);
  assert.equal(shouldReportRenderSample(1,32,1024,250),true);
  assert.equal(shouldReportRenderSample(32,32,1024,500),false);
  assert.equal(shouldReportRenderSample(32,1024,1024,5),true);
});
test('native output accepts perspective and orthographic cameras',()=>{
  for(const projection of ['perspective','orthographic']){
    const result=pathTraceOptions({camera:{...camera,projection},samples:128,width:1200,height:800});
    assert.equal(result.camera.projection,projection);
    assert.deepEqual(result.camera.eye,[1,2,3]);
    assert.equal(result.samples,128);
  }
});

test('native output validates dimensions, camera, device and frozen texture inputs',()=>{
  for(const value of [{camera:{...camera,eye:[0,0,0]}},{camera:{...camera,up:[1,2,3]}},{camera:{...camera,eye:[NaN,2,3]}},
    {width:127},{width:8193},{samples:0},{samples:4097},{bitDepth:12},{device:'metal'},{maxBounces:1.25},
    {transparent:'true'},{textureJobId:'other-job'},{textureJobId:NaN},{camera:Infinity}]){
    assert.throws(()=>pathTraceOptions(value));
  }
  assert.deepEqual(pathTraceOptions(),{
    width:1200,height:900,samples:64,camera:null,maxBounces:12,transparent:false,device:'auto',fileFormat:'PNG',bitDepth:8
  });
  assert.equal(pathTraceOptions({fileFormat:'OPEN_EXR'}).bitDepth,16);
});

test('formal output rejects obsolete overrides before creating a job',()=>{
  for(const [key,value] of Object.entries({denoise:false,adaptive:true,noiseThreshold:.01,lightPaths:{},renderPasses:['depth']})){
    assert.throws(()=>pathTraceOptions({[key]:value}),new RegExp('内置出图不支持旧渲染设置：'+key));
  }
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
