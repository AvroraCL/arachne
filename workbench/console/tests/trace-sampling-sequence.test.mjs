import assert from 'node:assert/strict';
import test from 'node:test';
import {Vector2} from 'three';
import {PhysicalPathTracingMaterial} from 'three-gpu-pathtracer';
import {imageTraceSamples,isolateTraceDraft,stableTraceSamples,stableTraceLights} from '../public/trace-sampling-sequence.mjs';
import {renderBands} from '../public/render-bands.mjs';

test('cropped 8K denoise padding and its neighbour use the same global sample rows',()=>{
  const bands=renderBands({width:8192,height:6000,oidn:true},
    {frame:[8192,6000],crop:true,pixels:[405,2033,7605,3633],output:[7200,1600]});
  const material=new PhysicalPathTracingMaterial();
  const set=imageTraceSamples({_pathTracer:{material}});
  const row=(band,y)=>{
    set(band);
    const local=band.size-1-(y-band.offset);
    assert.ok(local>=0&&local<band.size);
    const frame=material.uniforms.arachneFrame.value;
    assert.deepEqual([...frame.slice(0,3)],[8192,6000,277]);
    return local+frame[3];
  };
  assert.ok(bands.length>2);
  for(let i=1;i<bands.length;i++){
    const y=bands[i].start;
    assert.equal(row(bands[i],y),5999-y);
    assert.equal(row(bands[i-1],y),row(bands[i],y));
  }
  assert.match(material.fragmentShader,/uint\( gl_FragCoord.y \+ arachneFrame.w \)/);
  assert.match(material.fragmentShader,/uint\( gl_FragCoord.x \+ arachneFrame.z \)/);
  assert.match(material.fragmentShader,/jitteredUv = \(gl_FragCoord.xy \+ arachneFrame.zw\)/);
  material.dispose();
});

test('rebuilding the lamp rig preserves sampling order and IES associations across new UUIDs',()=>{
  const table={updateFrom(lights,textures){
    assert.equal(this,table);
    return lights.map(l=>[l.name,textures.indexOf(l.ies)]);
  }};
  stableTraceLights({_pathTracer:{material:{lights:table}}});
  const ies=[{},{}];
  for(const [uuid,other] of [['a','b'],['d','c']]){
    const rig=[{id:8,uuid,name:'sun',ies:ies[1]},{id:20,uuid:other,name:'rim',ies:ies[0]}];
    const list=[...rig].sort((a,b)=>b.uuid.localeCompare(a.uuid));
    assert.deepEqual(table.updateFrom(list,ies),[['sun',1],['rim',0]]);
    assert.equal(rig[0].uuid,uuid);
  }
});

test('quarter-size preview cannot alter the remaining full size tiles or consume a Sobol sample',()=>{
  const m={seed:1,resolution:new Vector2(1536,720),blending:1,opacity:1,sobolTexture:{id:13},
    defines:{RANDOM_TYPE:2},fragmentShader:'sobolPathIndex = uint( seed );'};
  const main=m.sobolTexture;
  let calls=0;
  const draft={material:m,update(){
    assert.equal(this,draft);
    calls++;
    this.material.resolution.set(384,180);
    Object.assign(m,{blending:0,opacity:.5,sobolTexture:{id:21},seed:m.seed+1});
    if(calls===2)throw Error('context interrupted');
  }};
  const engine={_pathTracer:{material:m},_lowResPathTracer:draft};
  stableTraceSamples(engine);
  isolateTraceDraft(engine);
  assert.ok(engine.stableNoise&&draft.stableNoise);
  assert.equal(m.defines.RANDOM_TYPE,1);
  assert.equal(m.fragmentShader,'sobolPathIndex = uint( seed - 1 );');
  for(let i=0;i<2;i++){
    if(i===0)draft.update();
    else assert.throws(()=>draft.update(),/context interrupted/);
    assert.equal(m.seed,1);
    assert.equal(m.sobolTexture,main);
    assert.deepEqual(m.resolution.toArray(),[1536,720]);
    assert.equal(m.opacity,1);
    assert.equal(m.blending,1);
  }
});
