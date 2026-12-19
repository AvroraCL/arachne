import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from 'three';
import {PhysicalPathTracingMaterial} from 'three-gpu-pathtracer';
import {installMotion} from '../public/trace-motion.mjs';
import {installTraceGuides} from '../public/trace-guides.mjs';
import {jitter,useTraceHistory} from '../public/trace-temporal.mjs';

test('motion keeps prior vertices on BVH refits, discarding mismatched objects and camera cuts',()=>{
  const material=new PhysicalPathTracingMaterial();
  const engine={_pathTracer:{material,_primaryTarget:new T.WebGLRenderTarget(2,2)},scene:new T.Scene(),camera:new T.PerspectiveCamera()};
  engine.scene.add(new T.Mesh(new T.BoxGeometry()));
  installTraceGuides(engine,{extensions:{has:()=>true},getContext:()=>({getParameter:()=>4})},true,true);
  assert.deepEqual(engine._pathTracer._primaryTarget.textures.map(t=>t.type),[T.FloatType,T.UnsignedByteType,T.UnsignedByteType,T.FloatType]);
  const motion=installMotion(engine,3);
  const vertices=material.bvh.position;
  vertices.image={width:1,height:1,data:new Float32Array([1,0,0,1])};
  assert.ok(motion.begin(false,jitter(0)));
  motion.save();
  vertices.image.data[0]=2;vertices.needsUpdate=true;
  assert.equal(motion.begin(false,jitter(1)),false);
  assert.equal(material.uniforms.sameVertices.value,false);
  assert.equal(material.uniforms.priorVertices.value.image.data[0],1);
  motion.save();
  assert.equal(motion.begin(false,jitter(2)),false);
  assert.equal(material.uniforms.sameVertices.value,true);
  engine.scene.add(new T.Mesh(new T.BoxGeometry()));
  assert.ok(motion.begin(false,jitter(3)));
  assert.ok(motion.begin(true,jitter(0)));
  motion.dispose();engine._pathTracer._primaryTarget.dispose();material.dispose();
});
test('only continuous opaque trace exports allocate motion history',()=>{
  const config={trace:true,temporal:.65};
  assert.ok(useTraceHistory(config));
  for(const opt of [{trace:false},{temporal:0},{resume:true},{blur:2},{transparent:true}]){
    assert.ok(!useTraceHistory({...config,...opt}));
  }
  assert.deepEqual(jitter(0),jitter(16));
  assert.notDeepEqual(jitter(1),jitter(0));
});

test('reconstruction only changes tracing scale for compatible jobs',async()=>{
  const {traceScale}=await import('../public/trace-temporal.mjs');
  const job={trace:true,temporal:.65};
  assert.equal(traceScale({}),1);
  assert.equal(traceScale({...job,upscale:'quality'}),.75);
  assert.equal(traceScale({...job,upscale:'balanced'}),2/3);
  assert.throws(()=>traceScale({...job,blur:2,upscale:'quality'}));
  assert.throws(()=>traceScale({...job,upscale:'unknown'}));
});
