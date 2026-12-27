import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {PhysicalPathTracingMaterial} from 'three-gpu-pathtracer';
import {PathTracingSceneGenerator} from 'three-gpu-pathtracer/src/core/PathTracingSceneGenerator.js';
import {installSecondaryUv,updateSecondaryUv} from '../public/trace-secondary-uv.mjs';
import {installTraceUnlit} from '../public/trace-unlit.mjs';
import {installGlassOptics} from '../public/path-trace-glass.mjs';
import {installTraceMapUsage} from '../public/trace-map-usage.mjs';
import {refreshFrameAttributes} from '../public/trace-frame-attributes.mjs';
import {traceGeometryRevisions} from '../public/trace-geometry-state.mjs';

function material(){
  const shader=new PhysicalPathTracingMaterial();
  installGlassOptics(shader);
  installTraceUnlit(shader);
  installTraceMapUsage(shader);
  installSecondaryUv(shader);
  return shader;
}

test('the animation atlas uses the selected UV axes for each map after installing the tracer adapters',async()=>{
  const {renderTextureShader}=await import('../public/uv-selection-geometry.mjs');
  const shader=material();
  try{
    const film=renderTextureShader(shader.fragmentShader,2,true);
    assert.equal(film.match(/arachneFiltered\(vec3\(uvPrime/g)?.length,4);
    assert.match(film,/mat2\(abUV\.zw, acUV\.zw\)/);
    for(const key of ['map','normalMap','metalnessMap','roughnessMap'])
      assert.ok(film.includes('material.'+key+'Transform[0].z > 0.5 ? secondaryFootprint : footprint'));
    const still=renderTextureShader(shader.fragmentShader,2);
    assert.doesNotMatch(still,/secondaryFootprint/);
    assert.equal(still.split('arachneSampleTexture(uvPrime.z,').length-1,20);
    assert.equal(film.split('arachneSampleTexture(uvPrime.z,').length-1,16);
  }finally{shader.dispose();}
});

test('secondary maps read a per-transform selector for both surface and shadow rays',()=>{
  const m=material(),source=m.fragmentShader;
  assert.equal(source.match(/arachneUv\.zw/g).length,20);
  for(const key of ['map','alphaMap','metalnessMap','transmissionMap']){
    assert.equal(source.split('material.'+key+'Transform[0].z').length,3);
  }
  const uv0=new T.Texture(),uv1=uv0.clone();
  uv1.channel=1;uv1.offset.set(.25,.5);
  const paint=new T.MeshPhysicalMaterial({map:uv0,emissiveMap:uv1});
  const ref=new T.MeshPhysicalMaterial({map:uv1});
  m.materials.updateFrom([paint,ref],[uv0]);
  const data=m.materials.image.data;
  assert.equal(data[15*4+3],0);
  assert.equal(data[23*4+3],1);
  assert.equal(data[23*4+2],.25);
  assert.equal(data[(47+15)*4+3],1);
  assert.equal(m.defines.ARACHNE_SECONDARY_UV,1);
  uv1.channel=0;
  m.materials.updateFrom([paint,ref],[uv0]);
  assert.equal(m.defines.ARACHNE_SECONDARY_UV,0);
  assert.equal(data[23*4+3],0);
  assert.equal(data[(47+15)*4+3],0);
  m.dispose();
});

test('one texture can be sampled with different UV sets and masks without duplicating atlas data',()=>{
  const m=material();
  const repeated=new T.Texture();
  repeated.wrapS=repeated.wrapT=T.RepeatWrapping;
  const cutout=repeated.clone();
  cutout.channel=1;cutout.wrapS=T.MirroredRepeatWrapping;cutout.wrapT=T.ClampToEdgeWrapping;
  const paint=new T.MeshPhysicalMaterial({map:repeated,emissiveMap:cutout});
  try{
    m.materials.updateFrom([paint],[repeated]);
    assert.equal(m.defines.ARACHNE_ALIAS_WRAP,1);
    assert.equal(m.materials.image.data[23*4+3],1+2*(1+2+3));
    m.materials.updateFrom([paint],[cutout]);
    assert.equal(m.materials.image.data[15*4+3],2);
    assert.equal(m.materials.image.data[23*4+3],1);
    cutout.wrapS=cutout.wrapT=T.RepeatWrapping;
    m.materials.updateFrom([paint],[cutout]);
    assert.equal(m.defines.ARACHNE_ALIAS_WRAP,0);
    assert.equal(m.materials.image.data[15*4+3],0);
    assert.equal(m.materials.image.data[23*4+3],1);
  }finally{m.dispose();paint.dispose();repeated.dispose();cutout.dispose();}
});

test('merged BVH keeps true vertex order, normalized interleaved data, and uploads only changed UVs',()=>{
  const m=material(),generator=new PathTracingSceneGenerator();
  const engine={_generator:generator,_pathTracer:{material:m},_renderer:{properties:{get:()=>({__version:m.attributesArray.version})}}};
  const uv1=new T.Texture();uv1.channel=1;
  const shared=new T.PlaneGeometry();
  const data=new T.InterleavedBuffer(new Uint8Array([1,2,3,4,5,6,7,8,9,10,11,12]),3);
  shared.setAttribute('uv1',new T.InterleavedBufferAttribute(data,2,1,true));
  const plain=new T.Mesh(new T.PlaneGeometry());
  const a=new T.Mesh(shared,new T.MeshStandardMaterial({map:uv1}));
  const b=new T.Mesh(shared,a.material);
  a.uuid='a';plain.uuid='b';b.uuid='c';
  const scene=new T.Scene();scene.add(plain,b,a);
  generator.setObjects(scene);
  const result=generator.generate(),attrs=result.geometry.attributes;
  const table=m.attributesArray,list=[attrs.normal,attrs.tangent,attrs.uv,attrs.color];
  table.updateFrom(...list);
  m.materials.updateFrom(result.materials,[uv1]);
  const offset=8*table.image.width*table.image.height;
  updateSecondaryUv(engine);
  for(let i=0;i<12;i++){
    const j=offset+i*4;
    assert.equal(table.image.data[j],attrs.uv.getX(i));
    assert.equal(table.image.data[j+1],attrs.uv.getY(i));
    if(i>=4&&i<8)continue;
    assert.equal(table.image.data[j+2],Math.fround((i%4*3+2)/255));
    assert.equal(table.image.data[j+3],Math.fround((i%4*3+3)/255));
  }
  table.clearLayerUpdates();
  const version=table.version;
  assert.ok(refreshFrameAttributes(table,list,true));
  updateSecondaryUv(engine);
  assert.equal(table.version,version);
  const stamp=traceGeometryRevisions(new WeakMap()),before=stamp(a);
  data.array[1]=254;data.needsUpdate=true;
  assert.notEqual(stamp(a),before);
  updateSecondaryUv(engine);
  assert.equal(table.image.data[offset+2],Math.fround(254/255));
  assert.deepEqual([...table.layerUpdates],[2]);
  shared.deleteAttribute('uv1');
  assert.throws(()=>updateSecondaryUv(engine),/TEXCOORD_1/);
  m.dispose();
});

test('unrecognized path tracer layouts fail explicitly',()=>{
  const m=new PhysicalPathTracingMaterial();
  m.defines.MATERIAL_PIXELS=48;
  assert.throws(()=>installSecondaryUv(m),/材质布局/);
  m.dispose();
});


test('unlit flags preserve vertex alpha and do not survive reuse by a lit slot',()=>{
  const m=material(),basic=new T.MeshBasicMaterial({vertexColors:true}),lit=new T.MeshStandardMaterial();
  const field=i=>m.materials.image.data[(47*i+14)*4+2];
  try{
    m.materials.updateFrom([basic,lit],[]);
    assert.equal(field(0),9);
    assert.equal(field(1),0);
    m.materials.updateFrom([lit,basic],[]);
    assert.equal(field(0),0);
    assert.equal(field(1),9);
    m.materials.updateFrom([lit,lit],[]);
    assert.equal(field(1),0);
  }finally{m.dispose();basic.dispose();lit.dispose();}
});

test('AO occupies only second-row padding, tracks UV and strength, and does not alter the base map',async()=>{
  const {installTraceOcclusion}=await import('../public/trace-occlusion.mjs');
  const {renderTextureShader}=await import('../public/uv-selection-geometry.mjs');
  const {traceMaterialRevisions}=await import('../public/trace-material-state.mjs');
  const shader=material(),map=new T.Texture(),aoMap=map.clone();
  map.wrapS=T.RepeatWrapping;
  map.offset.x=.125;
  aoMap.channel=1;
  aoMap.offset.x=.25;
  const paint=new T.MeshStandardMaterial({map,aoMap,aoMapIntensity:.75});
  const version=traceMaterialRevisions();
  try{
    installTraceOcclusion(shader);
    const compile=()=>shader.materials.updateFrom([paint],[map]);
    compile();
    assert.equal(shader.defines.ARACHNE_AO,1);
    assert.equal(shader.defines.ARACHNE_SECONDARY_UV,1);
    assert.equal(shader.defines.ARACHNE_ALIAS_WRAP,1);
    const packed=shader.materials.image.data;
    assert.deepEqual([...packed.slice(60,64)],[1,0,.125,0]);
    assert.equal(packed[16*4+3],1);
    assert.equal(packed[18*4+3],.75);
    assert.equal(packed[20*4+3],1+2*(1+1+3));
    assert.equal(packed[26*4+3],.25);
    for(const sequence of [false,true]){
      const src=renderTextureShader(shader.fragmentShader,1,sequence);
      assert.match(src,/arachneSampleTexture\(uvPrime.z, vec3\( uvPrime.xy, material.aoMap \) \).r/);
    }
    const start=version(paint);
    paint.aoMapIntensity=0;
    assert.notEqual(version(paint),start);
    compile();
    assert.equal(packed[16*4+3],0);
    for(const feature of ['ARACHNE_AO','ARACHNE_SECONDARY_UV','ARACHNE_ALIAS_WRAP'])assert.equal(shader.defines[feature],0);
  }finally{paint.dispose();map.dispose();aoMap.dispose();shader.dispose();}
});
