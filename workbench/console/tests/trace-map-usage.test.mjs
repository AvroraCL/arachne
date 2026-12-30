import assert from 'node:assert/strict';
import test from 'node:test';
import {MeshPhysicalMaterial,Texture} from 'three';
import {PhysicalPathTracingMaterial} from 'three-gpu-pathtracer';
import {installGlassOptics} from '../public/path-trace-glass.mjs';
import {installTraceMapUsage} from '../public/trace-map-usage.mjs';

function setup(){
  const shader=new PhysicalPathTracingMaterial();
  installGlassOptics(shader);
  installTraceMapUsage(shader);
  return shader;
}

test('实体材质跳过无用贴图路径，逐个通道重新启用表面和阴影采样',()=>{
  const shader=setup(),source=shader.fragmentShader;
  const material=new MeshPhysicalMaterial(),tex=new Texture();
  const conditions=[...source.matchAll(/ARACHNE_MAPS & (\d+)\) != 0 && material\.(\w+) != - 1/g)];
  const maps=new Map(conditions.map(([,bit,key])=>[key,Number(bit)]));
  assert.equal(conditions.length,20);
  assert.equal(maps.size,16);
  assert.equal(new Set(maps.values()).size,maps.size);
  for(const key of ['map','metalnessMap','transmissionMap','alphaMap'])
    assert.equal(conditions.filter(m=>m[2]===key).length,2,key+' on shadow rays');
  const bits=()=>shader.defines.ARACHNE_MAPS;
  shader.materials.updateFrom([material],[]);
  assert.equal(bits(),0);
  for(const [key,bit] of maps){
    material[key]=tex;
    shader.materials.updateFrom([material],[tex]);
    assert.equal(bits(),bit,key);
    material[key]=null;
  }
  shader.materials.updateFrom([material],[]);
  assert.equal(bits(),0);
  shader.dispose();material.dispose();tex.dispose();
});

test('同一组通道换贴图、换顺序及更新纹理不会触发着色器重编',()=>{
  const shader=setup(),a=new Texture(),b=new Texture();
  const left=new MeshPhysicalMaterial({map:a}),right=new MeshPhysicalMaterial({alphaMap:b});
  let compiles=0;
  shader.addEventListener('recompilation',()=>compiles++);
  shader.materials.updateFrom([left,right],[a,b]);
  assert.equal(compiles,1);
  const both=shader.defines.ARACHNE_MAPS;
  left.map=b;b.needsUpdate=true;
  shader.materials.updateFrom([right,left],[b]);
  assert.equal(shader.defines.ARACHNE_MAPS,both);
  assert.equal(compiles,1);
  right.alphaMap=null;
  shader.materials.updateFrom([right,left],[b]);
  assert.equal(compiles,2);
  assert.notEqual(shader.defines.ARACHNE_MAPS,both);
  shader.dispose();left.dispose();right.dispose();a.dispose();b.dispose();
});

test('Rust specializes the final beauty and shadow material paths without altering the template',async()=>{
  const {specializeTraceShader}=await import('../public/uv-selection-geometry.mjs');
  const {traceMapChannels}=await import('../public/trace-map-usage.mjs');
  const shader=setup(),template=shader.fragmentShader;
  const solid=specializeTraceShader(template,0);
  assert.doesNotMatch(solid,/ARACHNE_MAPS|readTextureTransform\( tex, firstTextureTransformIdx/);
  for(const [i,name] of traceMapChannels.entries()){
    const source=specializeTraceShader(template,1<<i);
    const enabled=Array.from(source.matchAll(/ARACHNE_MAPS & \d+\) != 0 && material\.(\w+) != - 1/g),m=>m[1]);
    assert.deepEqual(enabled,Array(['map','metalnessMap','transmissionMap','alphaMap'].includes(name)?2:1).fill(name));
    assert.equal(source.split('readTextureTransform( tex, firstTextureTransformIdx').length,2);
    assert.ok(source.includes('m.'+name+'Transform = m.'+name));
  }
  assert.equal(specializeTraceShader(template,65535),template);
  assert.equal(shader.fragmentShader,template);
  shader.dispose();
});
