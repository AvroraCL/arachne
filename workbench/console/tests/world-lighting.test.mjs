import test from 'node:test';
import assert from 'node:assert/strict';
import {Vector3} from 'three';
import {worldDefaults,daylight,importPanorama,worldTexture} from '../public/world-texture.mjs';
import {checkRenderLighting,renderLightingDefaults} from '../public/render-lighting.mjs';
import {projectEnvironment,projectLightRig} from '../public/path-trace-lighting.mjs';

const lighting=patch=>checkRenderLighting({...renderLightingDefaults,world:{...worldDefaults,...patch}});
test('Rust daylight uses one direction for the sky and scene sun',()=>{
  const l=lighting({azimuth:90,elevation:30});
  const [sun]=projectLightRig(l,new Vector3(),1);
  assert.ok(Math.abs(sun.position.x-Math.sqrt(3))<1e-6);
  assert.ok(Math.abs(daylight(l.world).direction[1]-.5)<1e-6);
  const map=projectEnvironment(null,l);
  assert.ok(map.image.data.some(n=>n>1));
  map.dispose();
  for(const patch of [{backgroundEv:11},{rotation:-1},{mixed:1},{fog:-1},{haze:2},{sky:'hdr'},{hdr:'untrusted'},{elevation:91},{invalid:1}])
    assert.throws(()=>lighting(patch));
});
test('HDR is linear, north up and retained when background is disabled',async()=>{
  const header='#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n';
  const bytes=Uint8Array.from([...Array(4).fill([128,0,0,131]),...Array(4).fill([0,128,0,129])].flat());
  const patch=await importPanorama(new File([header,bytes],'sky.hdr'));
  const l=lighting({...patch,background:false});
  assert.equal(l.world.background,false);
  const turned=lighting({...patch,rotation:90,backgroundEv:-2,mixed:true});
  const [x,y,z]=daylight(l.world).direction;
  const rotated=daylight(turned.world).direction;
  assert.ok(Math.hypot(rotated[0]-z,rotated[1]-y,rotated[2]+x)<1e-6);
  const texture=worldTexture(l.world);
  assert.ok(texture.image.data[1]>.9);
  assert.ok(texture.image.data.at(-4)>3.9);
  texture.dispose();
  await assert.rejects(importPanorama(new File(['invalid'],'sky.hdr')));
  await assert.rejects(importPanorama(new File(['invalid'],'sky.exr')));
});

test('ocean validates wave controls and evaluates time from the frame, not the wall clock',async()=>{
  const {createOcean}=await import('../public/ocean.mjs');
  const ocean={level:-8,height:1.2,wind:10,direction:60,foam:.4};
  assert.throws(()=>lighting({ocean:{...ocean,wind:-1}}));
  const [sun]=projectLightRig(lighting({ocean}),new Vector3(),1);
  const wake={x:4,z:-54,heading:90,length:244,beam:26};
  assert.throws(()=>lighting({ocean:{...ocean,wake:{...wake,beam:245}}}));
  const sea=createOcean(lighting({ocean:{...ocean,wake}}).world.ocean,sun);
  const u=sea.mesh.material.uniforms;
  assert.equal(sea.mesh.position.y,-8);
  assert.equal(u.waves.value.length,8);
  assert.deepEqual(u.wake.value.toArray(),[4,-54,244,26]);
  assert.equal(u.heading.value.x,1);
  sea.setTime(8);sea.setTime(2);assert.equal(u.time.value,2);
  assert.ok(u.waves.value.every(w=>Math.abs(w.z**2-9.81*Math.hypot(w.x,w.y))<1e-6));
  sea.dispose();
});

test('hull-local wake follows the posed hierarchy and disappears with its anchor',async()=>{
  const {resolveWake}=await import('../public/ocean.mjs');
  const {Group}=await import('three');
  const root=new Group(),hull=new Group();
  root.add(hull);hull.userData.modelingObject=0;
  root.position.set(11,0,25);root.rotation.y=Math.PI/2;
  hull.scale.set(2,1,3);
  const k={anchor:0,x:1,z:2,heading:0,length:60,beam:8};
  const projected=resolveWake(k,root);
  assert.ok(Math.abs(projected.x-17)<1e-6&&Math.abs(projected.z-23)<1e-6);
  assert.ok(Math.abs(projected.heading-90)<1e-6);
  assert.equal(projected.length,180);
  assert.equal(projected.beam,16);
  hull.visible=false;
  assert.equal(resolveWake(k,root),null);
  assert.equal(resolveWake({...k,anchor:9},root),null);
  assert.equal(resolveWake({...k,anchor:null},root).heading,0);
});

test('the production path shader tracks posed water and releases the sampler on switching to dry land',async()=>{
  const {PhysicalPathTracingMaterial}=await import('three-gpu-pathtracer');
  const {Group,Box3}=await import('three');
  const {createTraceWorld}=await import('../public/trace-world.mjs');
  const {installGlassOptics}=await import('../public/path-trace-glass.mjs');
  const {drawPose}=await import('../public/animation-view.mjs');
  const {studioGroundVisible}=await import('../public/path-trace-lighting.mjs');
  const root=new Group(),ship=new Group();
  ship.userData={modelingObject:3,modelingLabel:'Hull'};
  root.add(ship);
  const wake={anchor:3,x:1,z:2,heading:0,length:60,beam:8};
  const rig=lighting({ocean:{level:-6,height:1,wind:10,direction:60,foam:.4,wake}});
  assert.equal(studioGroundVisible({...rig,ground:{enabled:true}},false),false);
  const material=new PhysicalPathTracingMaterial();
  installGlassOptics(material);
  const world=createTraceWorld({_pathTracer:{material}});
  try{
    const pose=[{kind:'object',target:'Hull',values:[3,-4,0,0,0,90,1,1,1]}];
    drawPose(root,new Map(),new Box3(),pose,()=>world.sync(rig,root,2));
    const u=material.uniforms;
    assert.ok(Math.abs(u.wake.value.x-5)<1e-6&&Math.abs(u.wake.value.y-3)<1e-6);
    assert.ok(Math.abs(u.heading.value.x-1)<1e-6);
    assert.equal(u.seaLevel.value,-6);
    assert.equal(u.time.value,2);
    assert.equal(material.defines.ARACHNE_WATER,1);
    assert.equal(material.defines.ARACHNE_WET,undefined);
    let released=0;
    u.ripples.value.addEventListener('dispose',()=>released++);
    world.pose(null,5);
    assert.equal(u.time.value,5);
    assert.ok(Math.abs(u.wake.value.x-5)<1e-6);
    const ripple=u.ripples.value;
    world.sync(lighting({ocean:{...rig.world.ocean,wetness:.9}}),root,5);
    assert.equal(u.seaWetness.value,.9);
    assert.equal(material.defines.ARACHNE_WET,1);
    assert.equal(u.ripples.value,ripple);
    world.sync(lighting({fog:.4}),root,5);
    assert.equal(released,1);
    assert.equal(material.defines.ARACHNE_WATER,undefined);
    assert.equal(material.defines.ARACHNE_WET,undefined);
    assert.equal(u.density.value,.4);
    world.sync(null,root,5);
    assert.equal(u.density.value,0);
  }finally{world.dispose();material.dispose();}
});

test('one compilation for a wet scene and no recompile on viewport disposal',async()=>{
  const {PhysicalPathTracingMaterial}=await import('three-gpu-pathtracer');
  const {createTraceWorld}=await import('../public/trace-world.mjs');
  const {installGlassOptics}=await import('../public/path-trace-glass.mjs');
  const material=new PhysicalPathTracingMaterial();
  installGlassOptics(material);
  const world=createTraceWorld({_pathTracer:{material}});
  let compiles=0,released=0;
  material.addEventListener('recompilation',()=>compiles++);
  try{
    const ocean={level:-6,height:1,wind:10,direction:50,foam:.5,wetness:.9};
    world.sync(lighting({ocean}));
    assert.equal(compiles,1);
    material.uniforms.ripples.value.addEventListener('dispose',()=>released++);
    world.sync(lighting({ocean:{...ocean,wetness:.7}}));
    assert.equal(compiles,1);
    world.dispose();
    assert.equal(released,1);
    assert.equal(compiles,1);
  }finally{world.dispose();material.dispose();}
});

test('sky imports retain 2K detail while old lighting maps remain readable',async()=>{
  const header='#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1024 +X 2048\n';
  const bytes=new Uint8Array(2048*1024*4);
  bytes.set([128,64,32,129]);
  const patch=await importPanorama(new File([header,bytes],'detail.hdr'));
  const {panoramaWidth}=await import('../public/world-texture.mjs');
  assert.equal(panoramaWidth(patch.hdr),2048);
  assert.equal(panoramaWidth('A'.repeat(44739244)),4096);
  const reduced=await importPanorama(new File([header,bytes],'smaller.hdr'),1024);
  assert.equal(panoramaWidth(reduced.hdr),1024);
  await assert.rejects(importPanorama(new File([header,bytes],'invalid.hdr'),8192),/分辨率/);
  // An invalid block at a valid RGBE size still fails Rust validation.
  const invalid=Buffer.from(reduced.hdr,'base64');
  invalid[12288+3]=255;
  assert.throws(()=>lighting({...reduced,hdr:invalid.toString('base64')}),/RGBE/);
  assert.throws(()=>lighting({...reduced,hdr:reduced.hdr.slice(0,16383)+'='+reduced.hdr.slice(16384)}));
  assert.equal(panoramaWidth('A'.repeat(699052)),512);
  assert.throws(()=>panoramaWidth('A'.repeat(699048)));
  assert.equal(lighting(patch).world.sky,'hdr');
});

test('stern samples stay in world space across turns, seeks and cuts',async()=>{
  const {Group,Box3,Vector3}=await import('three');
  const {wakeHistory}=await import('../public/wake-history.mjs');
  const root=new Group(),ship=new Group();
  root.add(ship);ship.userData.modelingObject=0;
  const bounds=new Box3(new Vector3(-2,-2,-5),new Vector3(2,2,5));
  const wake={anchor:0,x:0,z:0,length:10,beam:4,heading:0};
  const key=(frame,x,z,a)=>({frame,values:[x,-z,0,0,0,a,1,1,1],interpolation:'linear'});
  const clip={start:1,end:301,fps:30,tracks:[{kind:'object',target:'*',keys:[
    key(1,0,0,0),key(91,0,9,0),key(181,9,9,90),key(182,300,10,0),key(301,300,15,0)
  ]}]};
  const sample=f=>wakeHistory({wake},root,bounds,clip,f);
  const first=sample(181);
  assert.deepEqual(first.at(-1),[0,-5,4,6]);
  assert.ok(Math.abs(first[0][0]-4)<1e-6&&Math.abs(first[0][1]-9)<1e-6);
  assert.ok(first.some(([x,z])=>Math.abs(x)<1e-6&&z>3));
  assert.deepEqual(sample(182),[]);
  assert.ok(sample(301).every(([x])=>x===300));
  assert.deepEqual(sample(181),first);
  assert.equal(root.matrixAutoUpdate,true);
  assert.equal(root.position.length(),0);
});

test('soloing a camera suppresses the moving hull wake until the object is soloed too',async()=>{
  const {Group,Box3,Vector3}=await import('three');
  const {wakeHistory}=await import('../public/wake-history.mjs');
  const {sampleAnimation}=await import('../public/paint-delivery-options.mjs');
  const root=new Group(),ship=new Group();
  root.add(ship);ship.userData.modelingObject=0;
  const bounds=new Box3(new Vector3(-2,-2,-5),new Vector3(2,2,5));
  const wake={anchor:0,x:0,z:0,length:10,beam:4,heading:0};
  const hull={kind:'object',target:'*',keys:[1,91].map(frame=>({
    frame,values:[0,(1-frame)/10,0,0,0,0,1,1,1],interpolation:'linear'
  }))};
  const camera={kind:'camera',target:'view',keys:[{
    frame:1,values:[1,2,3,0,0,0,0,1,0,35,2,0],interpolation:'linear'
  }]};
  const clip={start:1,end:91,fps:30,tracks:[hull,camera]};
  const trail=()=>wakeHistory({wake},root,bounds,clip,91);
  const moving=trail();
  assert.ok(moving.length>1);
  camera.solo=true;
  assert.deepEqual(sampleAnimation(clip,91).map(t=>t.kind),['camera']);
  assert.deepEqual(trail(),[]);
  hull.solo=true;
  assert.deepEqual(trail(),moving);
  hull.muted=true;
  assert.deepEqual(trail(),[]);
  clip.tracks=[camera];
  assert.equal(trail(),null);
});

test('waterline follows a tapered bow at the actual water level and ignores empty cuts',async()=>{
  const {BufferGeometry,Float32BufferAttribute,Mesh}=await import('three');
  const {hullWaterline}=await import('../public/hull-waterline.mjs');
  const {resolveWake}=await import('../public/ocean.mjs');
  const points=[];
  for(const side of [-1,1]){
    points.push(2*side,-1,-5, 2*side,1,-5, 0,-1,4, 0,-1,4, 2*side,1,-5, 0,1,4);
  }
  const mesh=new Mesh(new BufferGeometry().setAttribute('position',new Float32BufferAttribute(points,3)));
  mesh.userData.modelingObject=2;
  const wake={anchor:2,x:0,z:0,length:10,beam:4,heading:0};
  const atRest=hullWaterline(mesh,wake,0);
  assert.equal(atRest.bow,4);
  assert.equal(atRest.stern,-5);
  assert.ok(atRest.profile[0][1]<.001);
  assert.ok(Math.abs(atRest.profile[16][0]+.25)<1e-6);
  mesh.position.set(4,0,1);mesh.rotation.y=Math.PI/2;
  assert.equal(hullWaterline(mesh,wake,0),atRest);
  const posed=resolveWake(wake,mesh,0);
  assert.equal(posed.length,9);
  assert.ok(Math.abs(posed.x-3.5)<1e-6);
  mesh.position.y=3;
  assert.equal(hullWaterline(mesh,wake,0),null);
  assert.equal(resolveWake(wake,mesh,0).length,10);
  mesh.geometry.dispose();mesh.material.dispose();
});

test('stern sampling matches a rendered hull under object and root animation',async()=>{
  const {Group,Box3,Vector3}=await import('three');
  const {drawPose,sampleObjectMatrices}=await import('../public/animation-view.mjs');
  const root=new Group(),parent=new Group(),hull=new Group();
  root.add(parent);parent.add(hull);
  parent.name='carrier';parent.userData.modelingId=1;
  hull.name='shell';hull.userData.modelingId=2;
  parent.position.set(2,1,-1);hull.position.set(0,3,5);
  root.rotation.y=.4;
  const bounds=new Box3(new Vector3(-2,-1,-2),new Vector3(4,8,9));
  const turn=(target,yaw)=>({kind:'object',target,values:[2,-1,0,0,0,yaw,1,1,1]});
  const poses=[[turn('*',30),turn('carrier',5),turn('shell',-10)],[],[turn('carrier',-20)]];
  const samples=sampleObjectMatrices(root,hull,bounds,poses);
  for(const [i,pose] of poses.entries()){
    const rendered=drawPose(root,new Map(),bounds,pose,()=>{
      hull.updateWorldMatrix(true,false);
      return hull.matrixWorld.toArray();
    });
    assert.ok(samples[i].every((v,j)=>Math.abs(v-rendered[j])<1e-9));
  }
});

test('an unlinked shader stops export before a broken frame can be cached',async()=>{
  const {checkRenderedFrame}=await import('../public/render-validation.mjs');
  const renderer={getContext:()=>({isContextLost:()=>false}),info:{programs:[{}, {diagnostics:{runnable:true}}]}};
  checkRenderedFrame(renderer);
  renderer.info.programs.push({name:'Ocean',diagnostics:{runnable:false,vertexShader:{log:'missing uniform'}}});
  assert.throws(()=>checkRenderedFrame(renderer),/Ocean missing uniform/);
});

test('old oceans inherit foam, current oceans detach wake and conserve the spectrum',async()=>{
  const {oceanDefault}=await import('../public/world-texture.mjs');
  const {waterUniforms}=await import('../public/ocean.mjs');
  for(const patch of [{swell:.1},{swell:5},{waterColor:'blue'},{waterColor:'#aaabbbcc'},{detail:-.5},{detail:2.1},{wakeFoam:1.1},{wetness:-.1},{wetness:1.01},{wetness:null}]){
    assert.throws(()=>lighting({ocean:{...oceanDefault,...patch}}));
  }
  const l=lighting({ocean:{...oceanDefault,swell:2,detail:0,waterColor:'#003355',wakeFoam:0,wetness:.78}});
  const [sun]=projectLightRig(l,new Vector3(),1);
  const u=waterUniforms(oceanDefault,sun),v=waterUniforms(l.world.ocean,sun,.33);
  assert.equal(u.wakeFoam.value,oceanDefault.foam);
  assert.equal(v.waterColor.value.getHexString(),'003355');
  assert.equal(v.wakeFoam.value,0);
  assert.equal(u.seaWetness.value,0);
  assert.equal(v.seaWetness.value,.78);
  assert.equal(v.detail.value,0);
  assert.equal(v.skyStrength.value,.33);
  assert.equal(u.waves.value[0].x*.5,v.waves.value[0].x);
  assert.equal(u.ripples.value.image.data,v.ripples.value.image.data);
  assert.notEqual(u.ripples.value,v.ripples.value);
  u.ripples.value.dispose();v.ripples.value.dispose();
});

test('wake dynamics respect the current speed, old foam and a stationary cut',async()=>{
  const {syncTrail}=await import('../public/wake-history.mjs');
  const {waterUniforms}=await import('../public/ocean.mjs');
  const {oceanDefault}=await import('../public/world-texture.mjs');
  const [sun]=projectLightRig(lighting({}),new Vector3(),1);
  const u=waterUniforms(oceanDefault,sun);
  syncTrail(u,[[4,10,5,0],[4,10,5,1],[7,-20,5,3]]);
  assert.equal(u.wakePower.value,0);
  assert.equal(u.trailCount.value,3);
  assert.ok(u.trailBounds.value.y< -20);
  syncTrail(u,[[4,10,5,0],[4,5,5,1]]);
  assert.equal(u.wakePower.value,1);
  syncTrail(u,[]);
  assert.equal(u.wakePower.value,0);
  syncTrail(u,null);
  assert.equal(u.trailCount.value,-1);
  assert.equal(u.wakePower.value,1);
  u.ripples.value.dispose();
});

test('HDR airlight is directional, independent of the sun disk and follows exposure',async()=>{
  const {createFogPalette}=await import('../public/world-fog.mjs');
  const {worldKey}=await import('../public/world-texture.mjs');
  const fog=createFogPalette();
  for(const width of [512,1024,2048]){
    const pixels=Buffer.alloc(width*width*2);
    for(let y=width/4;y<width/4+width/16;y++)for(let x=0;x<width;x++){
      const i=4*(y*width+x);
      pixels[i]=x<width/2?128:64;
      pixels[i+1]=x<width/2?64:128;
      pixels[i+2]=32;pixels[i+3]=129;
    }
    const world={...worldDefaults,sky:'hdr',hdr:pixels.toString('base64'),backgroundEv:-2};
    const key=worldKey(world);
    assert.equal(worldKey({...world},key),key);
    const {fogHorizon,fogBasis}=fog(world);
    assert.deepEqual(Array.from(fogHorizon.slice(0,3)),[1,.5,.25]);
    assert.deepEqual(Array.from(fogHorizon.slice(45)),[.5,1,.25]);
    assert.deepEqual(Array.from(fogBasis),[0,.25]);
    world.rotation=90;
    assert.notEqual(worldKey(world,key),key);
    world.background=false;
    const hidden=fog(world,.5);
    assert.equal(hidden.fogHorizon,fogHorizon);
    assert.deepEqual(Array.from(hidden.fogBasis),[.25,.5]);
    assert.equal(fog(worldDefaults).fogBasis[1],-1);
  }
});

test('water film composes with paged PBR channels and releases a removed mesh',async()=>{
  const {Mesh,MeshStandardMaterial,MeshPhysicalMaterial,Group}=await import('three');
  const {baseShader}=await import('../public/ocean-wetness.mjs');
  const {createOcean}=await import('../public/ocean.mjs');
  const {oceanDefault}=await import('../public/world-texture.mjs');
  const [sun]=projectLightRig(lighting({}),new Vector3(),1);
  const ocean=createOcean({...oceanDefault,wetness:1},sun);
  const mesh=new Mesh(),paint=new MeshStandardMaterial(),glass=new MeshPhysicalMaterial({transmission:.8});
  const root=new Group();
  mesh.material.dispose();mesh.material=[paint,glass];root.add(mesh);
  try{
    ocean.follow(root);
    assert.equal(baseShader(glass),glass);
    const layer=baseShader(paint),version=paint.version;
    let pages=2;
    const update=layer.onBeforeCompile=shader=>{shader.uniforms.pages=pages;};
    layer.customProgramCacheKey=()=>String(pages);
    assert.equal(paint.customProgramCacheKey(),'2|water-film');
    pages++;
    ocean.follow(root);
    assert.equal(paint.version,version);
    assert.equal(paint.customProgramCacheKey(),'3|water-film');
    const shader={fragmentShader:'#include <normal_fragment_begin>',uniforms:{}};
    paint.onBeforeCompile(shader);
    ocean.update({...oceanDefault,wetness:.35,level:3},sun,.8);
    assert.equal(shader.uniforms.pages,3);
    assert.equal(shader.uniforms.seaWetness.value,.35);
    assert.equal(shader.uniforms.seaLevel.value,3);
    root.remove(mesh);ocean.follow(root);
    assert.equal(paint.onBeforeCompile,update);
    assert.equal(paint.customProgramCacheKey(),'3');
  }finally{ocean.dispose();mesh.geometry.dispose();paint.dispose();glass.dispose();}
});

test('Radiance scanline runs match flat data and reject truncated or overlong runs',async()=>{
  const header='#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 4 +X 8\n';
  const file=bytes=>new File([header,Uint8Array.from(bytes)],'rle.hdr');
  const flat=[],runs=[];
  for(let y=0;y<4;y++){
    const p=[128,64,y*32,129+y];
    flat.push(...Array(8).fill(p).flat());
    runs.push(2,2,0,8,...p.flatMap(v=>[136,v]));
  }
  const patch=await importPanorama(file(runs));
  assert.deepEqual(patch,await importPanorama(file(flat)));
  const sky=worldTexture(patch),turned=worldTexture({...patch,rotation:90});
  assert.notEqual(sky.image.data,turned.image.data);
  sky.dispose();turned.dispose();
  await assert.rejects(importPanorama(file(runs.slice(0,-1))),/数据不完整/);
  runs[4]=137;
  await assert.rejects(importPanorama(file(runs)),/数据不完整/);
});

test('HDR and physical sky mix in linear space and invalidate the viewport cache',async()=>{
  const {worldKey}=await import('../public/world-texture.mjs');
  const patch={sky:'hdr',hdr:Buffer.alloc(512*512*2).toString('base64')};
  const a=lighting(patch).world,b=lighting({...patch,skyMix:.5}).world;
  assert.throws(()=>lighting({...patch,skyMix:1.01}));
  const key=worldKey(b);
  assert.notEqual(worldKey(a,key),key);
  assert.equal(worldKey({...b,backgroundEv:1},key),key);
  assert.notEqual(worldKey({...b,haze:.8},key),key);
  const half=worldTexture(b),full=projectEnvironment(null,lighting({...patch,skyMix:1}));
  assert.ok(full.image.data[0]>0);
  for(let i=0;i<half.image.data.length;i+=100)assert.equal(half.image.data[i],full.image.data[i]/2);
  half.dispose();full.dispose();
});
