import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import {drawComparedPreview} from '../public/viewport-compare.mjs';

test('live comparison covers odd drawing buffers and restores the clip even on failure',()=>{
  const clip=new T.Vector4(2,4,6,8);
  const renderer={domElement:{width:1501,height:883},test:false,getPixelRatio:()=>1.3,
    getScissor:v=>v.copy(clip),getScissorTest(){return this.test;},setScissorTest(on){this.test=on;},
    setScissor(x,y,w,h){if(x?.isVector4)clip.copy(x);else clip.set(x,y,w,h);}
  };
  const areas=[],take=()=>{assert.ok(renderer.test);areas.push(clip.clone().multiplyScalar(1.3));};
  assert.throws(()=>drawComparedPreview(renderer,.5,take,()=>{take();throw Error('aborted');}),/aborted/);
  for(const round of ['floor','round']){
    assert.deepEqual(areas.map(r=>r.clone()[round]().toArray()),[[0,0,751,883],[751,0,750,883]]);
  }
  assert.equal(renderer.test,false);
  assert.deepEqual(clip.toArray(),[2,4,6,8]);
  assert.equal(drawComparedPreview(renderer,undefined,assert.fail,()=>false),false);
  assert.equal(drawComparedPreview(renderer,1,()=>{},assert.fail),true);
  const full=()=>assert.equal(renderer.test,false);
  assert.equal(drawComparedPreview(renderer,.5,full,()=>{take();return true;},true),true);
  assert.deepEqual(areas[2].round().toArray(),[751,0,750,883]);
  assert.equal(renderer.test,false);
  assert.deepEqual(clip.toArray(),[2,4,6,8]);
});
import {createViewportAdapters,viewportAdapters,parameters,viewportChannels,channelMetadata,viewportPreset} from '../public/viewport-adapters.mjs';
import {createPaintProof} from '../public/viewport-paint-proof.mjs';

test('switching or closing a viewport cancels late loads without scheduling their frames',async()=>{
  const loads=[],drawn=[],closed=[],errors=[];
  let scheduled=0;
  const adapter={id:'reviewed',fields:[{key:'v',min:0,max:1,value:.5}],
    load:({signal,request})=>new Promise((resolve,reject)=>loads.push({resolve,reject,request,signal}))};
  const p=createViewportAdapters({request:()=>scheduled++,catalog:[adapter],fallback:e=>errors.push(e)});
  assert.throws(()=>p.select('https://example.invalid/render.js'),/未注册/);
  const handle=id=>({draw:({revision},params)=>drawn.push([id,revision,params.v]),dispose:()=>closed.push(id)});
  p.select(adapter.id);
  assert.equal(p.draw({}),false);
  p.clear();
  p.select(adapter.id,{v:7});
  assert.equal(loads[0].signal.aborted,true);
  loads[1].resolve(handle(1));
  await Promise.resolve();
  assert.equal(scheduled,1);
  loads[0].resolve(handle(0));
  loads[0].request();
  await Promise.resolve();
  assert.equal(scheduled,1);
  assert.deepEqual(closed,[0]);
  assert.ok(p.draw({revision:0}));
  p.select(adapter.id,{v:.8});
  p.draw({revision:1});
  assert.equal(loads.length,2);
  assert.deepEqual(drawn,[[1,0,1],[1,1,.8]]);
  p.clear();p.clear();
  assert.deepEqual(closed,[0,1]);
  p.select(adapter.id);p.select(null);
  loads[2].reject(Error('cancelled'));
  await Promise.resolve();
  assert.equal(errors.length,0);
  p.select(adapter.id);
  loads[3].reject(Error('unavailable'));
  await Promise.resolve();
  assert.equal(p.id,undefined);
  assert.equal(errors[0].message,'unavailable');
});

test('reviewed proof restores hidden lights, shared tangent maps and camera even on renderer failure',async()=>{
  const lights=[new T.DirectionalLight(),new T.AmbientLight()];
  lights[1].visible=false;
  const scene=new T.Scene(),root=new T.Group(),camera=new T.PerspectiveCamera();
  scene.add(root,...lights);scene.environmentIntensity=1.9;
  const eye=camera.position.set(1,2,3).clone();
  const material=new T.MeshStandardMaterial({normalMap:new T.Texture()});
  material.normalScale.set(1.2,-.75);
  const objectSpace=material.clone();
  objectSpace.normalMapType=T.ObjectSpaceNormalMap;
  root.add(new T.Mesh(new T.PlaneGeometry(),[material,material,objectSpace]));
  const settings=parameters(viewportAdapters[0],{invertY:true,elevation:NaN,azimuth:-9});
  assert.equal(settings.elevation,26);
  assert.equal(settings.azimuth,0);
  const errors=[];
  const preview=createViewportAdapters({catalog:[{...viewportAdapters[0],load:()=>createPaintProof()}],
    request(){},fallback:error=>errors.push(error)});
  preview.select(viewportAdapters[0].id,settings);
  await Promise.resolve();
  const frame={camera,root,scene,render(){
    assert.equal(material.normalScale.y,.75);
    assert.equal(objectSpace.normalScale.y,-.75);
    assert.equal(lights[0].visible,false);
    assert.equal(lights[1].visible,false);
    throw Error('frame interrupted');
  }};
  assert.equal(preview.draw(frame),false);
  assert.equal(preview.draw(frame),false);
  assert.deepEqual(errors.map(e=>e.message),['frame interrupted']);
  assert.equal(preview.id,undefined);
  assert.deepEqual(scene.children,[root,...lights]);
  assert.equal(scene.environmentIntensity,1.9);
  assert.equal(lights[0].visible,true);assert.equal(lights[1].visible,false);
  assert.equal(material.normalScale.y,-.75);
  assert.ok(eye.equals(camera.position));
});

test('frame bindings retain texture identity, edits, color spaces and individual revisions',()=>{
  const color=new T.Texture(),normal=new T.Texture(),rough=new T.Texture();
  color.colorSpace=T.SRGBColorSpace;
  const base={map:color,normalMap:normal};
  const material=new T.MeshStandardMaterial({...base,roughnessMap:rough});
  const a=viewportChannels(material,base);
  assert.equal(a.normal.scaleY,1);
  assert.equal(a.height.source,'missing');
  assert.equal(a.roughness.source,'edited');
  assert.equal(a.roughness.space,'data');
  assert.equal(a.color.source,'original');
  assert.equal(a.color.space,'srgb');
  assert.equal(a.color.texture,color);
  rough.needsUpdate=true;
  const b=viewportChannels(material,base);
  assert.equal(b.roughness.version,a.roughness.version+1);
  assert.equal(b.color.version,a.color.version);
  color.image={width:4096,height:2048,src:'private-url'};
  const slots=structuredClone(channelMetadata(b));
  assert.equal(slots.color.width,4096);
  assert.equal(slots.color.height,2048);
  assert.equal(slots.normal.scaleY,1);
  assert.deepEqual(slots.height,{source:'missing'});
  assert.ok(!Object.hasOwn(slots.roughness,'texture'));
  assert.ok(!JSON.stringify(slots).includes('private-url'));
});

test('AEP presets only accept registered preview fields with valid types and limits',()=>{
  const message={type:'viewport.preset',adapter:'arachne.paint-proof',settings:{azimuth:270,invertY:true}};
  const result=viewportPreset(message);
  assert.equal(result.adapter,viewportAdapters[0]);
  assert.deepEqual(result.values,{azimuth:270,elevation:26,intensity:3,invertY:true});
  for(const settings of [[],null,1,{shader:'file://'},{intensity:Infinity},{invertY:1},{azimuth:-1},
      {elevation:'12'},{elevation:4},{azimuth:361},{intensity:NaN},JSON.parse('{"__proto__":{}}')]){
    assert.throws(()=>viewportPreset({...message,settings}),/预设参数/);
  }
  assert.throws(()=>viewportPreset({...message,adapter:'https://example.invalid/renderer'}),/后端/);
  assert.throws(()=>viewportPreset({...message,shader:'unknown'}),/无效/);
  assert.throws(()=>viewportPreset({...message,type:'viewport.mips'}),/无效/);
});
