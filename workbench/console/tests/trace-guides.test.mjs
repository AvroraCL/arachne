import assert from 'node:assert/strict';
import test from 'node:test';
import {WebGLRenderTarget,FloatType,UnsignedByteType} from 'three';
import {captureSamples,installTraceGuides} from '../public/trace-guides.mjs';

test('offline colour readback reuses its buffer and needs no auxiliary attachments',async()=>{
  const calls=[];
  const renderer={async readRenderTargetPixelsAsync(...args){calls.push(args);}};
  const capture=captureSamples(renderer,{width:3,height:2},false);
  const a=await capture.read({}),b=await capture.read({});
  assert.equal(a.color.data,b.color.data);
  assert.equal(a.color.data.length,24);
  assert.deepEqual(Object.keys(b),['color']);
  assert.deepEqual(calls.map(c=>c.at(-1)),[0,0]);
});

test('guide attachments are opt-in and unsupported hardware leaves the original target intact',()=>{
  const old=new WebGLRenderTarget(11,7);
  let released=0;
  old.addEventListener('dispose',()=>released++);
  const material={defines:{},fragmentShader:'void main() { scatterRec = bsdfSample( - ray.direction, surf ); }'};
  const engine={_pathTracer:{material,_primaryTarget:old}};
  const renderer={extensions:{has:()=>false},getContext:()=>({MAX_DRAW_BUFFERS:3,getParameter:()=>4})};
  assert.throws(()=>installTraceGuides(engine,renderer),/普通 OIDN/);
  assert.equal(released,0);
  renderer.extensions.has=()=>true;
  installTraceGuides(engine,renderer);
  assert.equal(released,1);
  const rt=engine._pathTracer._primaryTarget;
  assert.deepEqual([rt.width,rt.height],[11,7]);
  assert.deepEqual(rt.textures.map(t=>t.type),[FloatType,UnsignedByteType,UnsignedByteType]);
  assert.equal(material.defines.ARACHNE_GUIDES,1);
  rt.dispose();
});

test('sequence texture filtering targets camera hits only, without changing stills or shadows',async()=>{
  const {PhysicalPathTracingMaterial}=await import('three-gpu-pathtracer');
  const {renderTextureShader}=await import('../public/uv-selection-geometry.mjs');
  const material=new PhysicalPathTracingMaterial();
  try{
    const still=renderTextureShader(material.fragmentShader,3);
    const film=renderTextureShader(material.fragmentShader,3,true);
    assert.doesNotMatch(still,/arachneFootprint/);
    assert.match(film,/getSurfaceRecord\(ray, state.firstRay,/);
    assert.match(film,/arachneTiles\[3\]/);
    assert.equal(film.match(/arachneFiltered\(vec3\(uvPrime/g)?.length,4);
    assert.match(film,/arachneSampleTexture\( vec3\( uvPrime.xy, material.map \) \)/);
    for(const map of ['map','normalMap','roughnessMap','metalnessMap']){
      assert.ok(film.includes('mat2(material.'+map+'Transform) * footprint'));
    }
  }finally{material.dispose();}
});
