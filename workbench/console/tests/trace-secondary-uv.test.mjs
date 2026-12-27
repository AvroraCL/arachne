import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {PhysicalPathTracingMaterial} from 'three-gpu-pathtracer';
import {PathTracingSceneGenerator} from 'three-gpu-pathtracer/src/core/PathTracingSceneGenerator.js';
import {installSecondaryUv,updateSecondaryUv} from '../public/trace-secondary-uv.mjs';
import {installGlassOptics} from '../public/path-trace-glass.mjs';
import {installTraceMapUsage} from '../public/trace-map-usage.mjs';
import {refreshFrameAttributes} from '../public/trace-frame-attributes.mjs';
import {traceGeometryRevisions} from '../public/trace-geometry-state.mjs';

function material(){
  const shader=new PhysicalPathTracingMaterial();
  installGlassOptics(shader);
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
