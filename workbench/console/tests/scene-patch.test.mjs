import test from 'node:test';
import assert from 'node:assert/strict';
import {applyProjectRender,normalizeProjectRender,validateProjectRender} from '../public/paint-delivery-options.mjs';
import {processRenderOptions} from '../public/uv-selection-geometry.mjs';
import {renderOptionsCatalog} from '../public/render-limits.mjs';
import {worldDefaults} from '../public/world-texture.mjs';
import {sceneSummary} from '../scene-summary.mjs';
const key=frame=>({frame,values:[1,2,3,0,0,0,0,1,0,40,4,0],interpolation:'linear'});
const patch=(paint,row)=>applyProjectRender(paint,{op:'animationPatch',patch:[{kind:'camera',target:'view',...row}]});
test('patch original keys atomically and return only requested key',()=>{
  const paint={};
  patch(paint,{keys:[key(5),key(1)]});
  patch(paint,{keys:[{frame:5,values:key(5).values.with(9,42)},key(7)],remove:[1]});
  const track=paint.animation.tracks[0];
  assert.deepEqual(track.keys.map(k=>k.frame),[5,7]);
  assert.equal(track.keys[0].interpolation,'linear');
  const summary=sceneSummary({paint},new URLSearchParams('kind=camera&target=view&frame=5'));
  assert.equal(summary.animation.rows[0].key.values[9],42);
  assert.equal(summary.animation.keys,2);
  const before=structuredClone(paint);
  for(const row of [{keys:[key(8),key(8)]},{remove:[100]},{keys:[{frame:5,values:[0]}]},{remove:[5,7]}]){
    assert.throws(()=>patch(paint,row));
    assert.deepEqual(paint,before);
  }
  track.locked=true;
  assert.throws(()=>patch(paint,{keys:[key(2)]}),/锁定/);
});
test('validation returns no heavy fields and still checks unrelated scene settings',()=>{
  const paint={};
  patch(paint,{keys:[key(1),key(2)]});
  const check=state=>processRenderOptions({operation:'project',catalog:renderOptionsCatalog,
    request:{action:'normalize',validateOnly:true,state}});
  assert.deepEqual(check(paint),{});
  assert.ok(normalizeProjectRender(paint).animation);
  const badClip={...paint,animation:{...paint.animation,fps:-1}};
  assert.throws(()=>check(badClip));
  assert.throws(()=>validateProjectRender(badClip,'environmentPatch'));
  const badWorld={...paint,renderLighting:{world:{hdr:'invalid'}}};
  assert.throws(()=>validateProjectRender(badWorld,'animationPatch'));
  assert.throws(()=>validateProjectRender(badWorld));
  const saved={...paint,renderPreset:{framing:'saved'}};
  assert.throws(()=>validateProjectRender(saved,'environmentPatch'));
  assert.throws(()=>validateProjectRender(saved,'animationPatch'));
});

test('environment merge keeps siblings and rejects out of range foam',()=>{
  const paint={};
  const edit=world=>applyProjectRender(paint,{op:'environmentPatch',patch:{world}});
  edit({...worldDefaults,ocean:{level:0,wind:9,height:1,direction:35,foam:.5}});
  edit({ocean:{foam:.2},fog:.1});
  assert.equal(paint.renderLighting.world.ocean.wind,9);
  assert.throws(()=>edit({ocean:{foam:4}}));
  assert.equal(paint.renderLighting.world.ocean.foam,.2);
  edit({ocean:null});
  assert.ok(!paint.renderLighting.world.ocean);
});

test('sparse skin agrees with dense weights, including split mesh offsets and rebinding',async()=>{
  const {Group,Mesh,BoxGeometry}=await import('three');
  const {withSkin}=await import('../public/animation-skin.mjs');
  const root=new Group();
  for(let i=0;i<2;i++){
    const m=new Mesh(new BoxGeometry());m.userData.modelingId=i;m.name='body';root.add(m);
  }
  const joint=(x,weights,weight=0)=>({kind:'bone',binding:{object:'body',weights,weight},
    matrix:[[1,0,0,x],[0,1,0,0],[0,0,1,0]]});
  const evaluate=rows=>withSkin(root,rows,()=>root.children.map(m=>Array.from(m.geometry.attributes.position.array)));
  const extra=Array.from({length:12},()=>joint(0,{}));
  const a=joint(1,{0:.25,25:1}),b=joint(2,{0:.75,25:.5});
  const expected=evaluate([a,b]);
  assert.deepEqual(evaluate([a,b,...extra]),expected);
  assert.deepEqual(evaluate([a,b,...extra]),expected);
  const c=joint(3,{2:1},.01);
  assert.deepEqual(evaluate([a,b,c,...extra]),evaluate([a,b,c]));
  assert.deepEqual(evaluate([joint(1,{2:1}),b,...extra]),evaluate([joint(1,{2:1}),b]));
  assert.notDeepEqual(expected,evaluate([]));
  const deformed=withSkin(root,[a,b],()=>root.children[0].geometry);
  let disposals=0;
  deformed.addEventListener('dispose',()=>disposals++);
  evaluate([c]);
  root.children[0].geometry.dispose();
  assert.equal(disposals,1);
});

test('first world patch initializes editor defaults without embedding HDR in inspection',()=>{
  const paint={};
  applyProjectRender(paint,{op:'environmentPatch',patch:{world:{ocean:{foam:.25}}}});
  assert.equal(paint.renderLighting.world.sky,'daylight');
  assert.equal(paint.renderLighting.world.ocean.wind,10);
  paint.renderLighting.world.hdr='a'.repeat(699052);
  const summary=sceneSummary({paint},new URLSearchParams());
  assert.equal(summary.lighting.hdrWidth,512);
  assert.equal(summary.lighting.world.hdr,undefined);
});

import {sceneState} from '../scene-summary.mjs';
test('fingerprints isolate selected keys and cover the rest of the project',()=>{
  const doc={id:'p',revision:0,paint:{layers:['ink']}};
  patch(doc.paint,{keys:[key(1),key(5)]});
  const select=[{kind:'camera',target:'view',frame:5}];
  const before=sceneState(doc,{select}),all=sceneState(doc);
  assert.throws(()=>sceneState(doc,{select:select.concat(select)}),/重复/);
  assert.equal(before.keys[0].key.values[9],40);
  const track=doc.paint.animation.tracks[0];
  track.keys[1].values[9]=44;
  doc.revision++;doc.updated=123;
  assert.deepEqual(sceneState(doc,{select}).sections,before.sections);
  assert.notDeepEqual(sceneState(doc).sections,all.sections);
  track.keys[0].values[2]=3.5;
  assert.notDeepEqual(sceneState(doc,{select}).sections,before.sections);
  doc.paint.layers.push('mark');
  assert.notEqual(sceneState(doc).sections['/paint/layers'],all.sections['/paint/layers']);
});

test('environment-only queries do not inspect tracks or expose HDR bytes',()=>{
  const paint={renderLighting:{world:{hdr:'a'.repeat(699052),ocean:{height:1.15}}}};
  Object.defineProperty(paint,'animation',{get(){throw Error('unexpected timeline read');}});
  const view=sceneSummary({id:'test',revision:4,paint},new URLSearchParams('section=environment'));
  assert.deepEqual(view,{project:'test',revision:4,lighting:{hdrWidth:512,world:{ocean:{height:1.15}}}});
});

test('camera edits and light planning do not walk unrelated motion or HDR payloads',async()=>{
  const {renderLightPlan,renderSceneLightPlan,renderLightingDefaults}=await import('../public/render-lighting.mjs');
  const unread=()=>assert.fail('an unrelated asset was traversed');
  const paint={renderPreset:{framing:'saved'}};
  Object.defineProperties(paint,{animation:{get:unread},renderLighting:{get:unread}});
  applyProjectRender(paint,{op:'renderCamera',camera:null});
  assert.equal(paint.renderPreset.framing,'auto');
  const lighting={...renderLightingDefaults,get world(){return unread();}};
  for(const plan of [renderLightPlan,renderSceneLightPlan])
    assert.deepEqual(plan(lighting,[0,0,0],1),plan(renderLightingDefaults,[0,0,0],1));
});

test('HDR verification returns a digest only on an explicit import request',()=>{
  const doc={paint:{renderLighting:{world:{hdr:'abc'}}}};
  const plain=sceneSummary(doc,new URLSearchParams('section=environment'));
  const verified=sceneSummary(doc,new URLSearchParams('section=environment&panorama=digest'));
  assert.equal(plain.lighting.hdrSha256,undefined);
  assert.equal(verified.lighting.world.hdr,undefined);
  assert.equal(verified.lighting.hdrSha256,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('settings edits retain only validated HDR pixels and round-trip a tiny patch',async()=>{
  const {lightingCommand,sameLighting,sameTraceProject}=await import('../public/lighting-state.mjs');
  const {checkRenderLighting,renderLightingDefaults}=await import('../public/render-lighting.mjs');
  const hdr=Buffer.alloc(512*512*2,103).toString('base64');
  const world={...worldDefaults,sky:'hdr',hdr,ocean:{direction:9,level:0,wind:9,height:1,foam:.1}};
  const before=checkRenderLighting({...renderLightingDefaults,world});
  const after=checkRenderLighting({...before,world:{...before.world,fog:.51}});
  assert.ok(sameLighting(before,structuredClone(before)));
  assert.ok(!sameLighting(before,after));
  assert.ok(!sameTraceProject({lighting:before,seconds:1},{lighting:before,seconds:2}));
  assert.ok(sameTraceProject({lighting:after},{lighting:structuredClone(after)}));
  const patch=lightingCommand(before,after);
  assert.deepEqual(patch,{op:'environmentPatch',patch:{world:{fog:.51}}});
  const paint={renderLighting:before};
  applyProjectRender(paint,patch);
  assert.deepEqual(paint.renderLighting,after);
  assert.deepEqual(Object.keys(paint.renderLighting.world),Object.keys(world));
  const edit=world=>applyProjectRender(paint,{op:'environmentPatch',patch:{world}});
  assert.throws(()=>edit({hdr:null}));
  assert.throws(()=>edit({fog:-1}));
  assert.throws(()=>edit({hdr:hdr.slice(0,-8)+'////////'}));
  assert.deepEqual(paint.renderLighting,after);
  const different={...world,hdr:Buffer.alloc(512*512*2,53).toString('base64')};
  assert.equal(lightingCommand(before,{...before,world:different}).op,'renderLighting');
  assert.equal(sameLighting(before,{...before,world:different}),false);
  edit(different);
  assert.equal(paint.renderLighting.world.hdr,different.hdr);
  edit({sky:'daylight',hdr:null});
  assert.equal(paint.renderLighting.world.hdr,undefined);
  assert.throws(()=>edit({sky:'hdr'}));
  edit(null);
  assert.equal(paint.renderLighting.world,undefined);
  before.world.hdr='x'.repeat(hdr.length);
  assert.throws(()=>checkRenderLighting(before));
});

test('morphs run before skinning and zero overrides survive pose changes',async()=>{
  const {Mesh,BoxGeometry}=await import('three');
  const {withSkin}=await import('../public/animation-skin.mjs');
  const mesh=new Mesh(new BoxGeometry());
  mesh.userData.modelingId=0;mesh.name='body';
  const rest=mesh.geometry.attributes.position;
  const bone={kind:'bone',binding:{object:'body',weight:1,weights:{1:0}},
    matrix:[[2,0,0,1],[0,1,0,0],[0,0,1,0]]};
  const shape={kind:'shape',binding:{object:'body',deltas:{0:[2,0,0],1:[1,0,0]}},values:[0]};
  for(const value of [0,0.5,1,0]){
    shape.values[0]=value;
    withSkin(mesh,[bone,shape],()=>{
      const {position}=mesh.geometry.attributes;
      assert.equal(position.getX(0),(rest.getX(0)+2*value)*2+1);
      assert.equal(position.getX(1),rest.getX(1)+value);
    });
    assert.equal(mesh.geometry.attributes.position,rest);
  }
});

test('checked key updates enforce track validity and can round-trip a narrow receipt',async()=>{
  const {animationCommand}=await import('../public/animation-keys.mjs');
  const {applyCheckedTrackPatch}=await import('../public/paint-delivery-options.mjs');
  const {trackReceipt,mergeTrackReceipt}=await import('../public/animation-receipt.mjs');
  const camera={kind:'camera',target:'view',keys:[key(1),key(2)]};
  const other={kind:'opacity',target:'ink',keys:[{frame:1,values:[.8],interpolation:'linear'}]};
  const clip={start:1,end:2,fps:24,tracks:[camera,other]};
  const before={id:'x',revision:2,paint:{animation:clip}};
  const after={...before,revision:3,updated:'now',paint:{...before.paint}};
  const updated={...camera,keys:[{...key(1),values:key(1).values.with(9,47)}]};
  const cmd=animationCommand(clip,{...clip,tracks:[updated,other]});
  assert.equal(cmd.op,'animationPatch');
  assert.equal(applyCheckedTrackPatch(after.paint,cmd),true);
  assert.equal(after.paint.animation.tracks[1],other);
  const full={...before.paint};applyProjectRender(full,cmd);
  assert.deepEqual(full,after.paint);
  const reply=trackReceipt(before,after);
  assert.deepEqual(mergeTrackReceipt(before,reply),after);
  assert.equal(camera.keys[0].values[9],40);
  assert.equal(trackReceipt(before,{...after,paint:full}),undefined);
  assert.throws(()=>mergeTrackReceipt(before,{...reply,animationTracks:[[1,camera]]}),/轨道/);
  for(const row of [{keys:[{frame:1,values:[0]}]},{remove:[1]},{keys:[key(2),key(2)]}]){
    assert.throws(()=>applyCheckedTrackPatch(after.paint,{op:'animationPatch',patch:[{kind:'camera',target:'view',...row}]}));
    assert.deepEqual(after.paint,full);
  }
  assert.deepEqual(animationCommand(clip,{...clip,fps:30}),{op:'animationPatch',patch:{timing:{fps:30}}});
  assert.equal(animationCommand(clip,{...clip,tracks:[other]}).op,'animation');
  assert.equal(applyCheckedTrackPatch(after.paint,{...cmd,extra:true}),false);
  assert.equal(applyCheckedTrackPatch(after.paint,{...cmd,patch:[{kind:'bone',target:'unknown',keys:[key(1)]}]}),false);
});

test('changing a timeline header validates cuts and named ranges without resending baked tracks',async()=>{
  const {animationCommand}=await import('../public/animation-keys.mjs');
  const {applyCheckedTrackPatch}=await import('../public/paint-delivery-options.mjs');
  const {trackReceipt,mergeTrackReceipt}=await import('../public/animation-receipt.mjs');
  const base={start:1,end:90,fps:24,preview:[12,82],clips:[{name:'framing',start:1,end:72}],
    markers:[{frame:0,name:'cut',bookmark:'hero',camera:key(1).values}],
    tracks:[{kind:'camera',target:'view',keys:Array.from({length:3600},(_,i)=>key(i+1))}]};
  const clip=normalizeProjectRender({animation:base}).animation;
  const before={id:'m',revision:6,paint:{animation:clip}};
  for(const changes of [
    {fps:30},{end:76,preview:undefined},{preview:[1,8]},{markers:[]},{clips:[]},
    {markers:[{...clip.markers[0],frame:42,name:'机位 B'}]},
  ]){
    const cmd=animationCommand(clip,{...clip,...changes});
    assert.equal(cmd.op,'animationPatch');
    assert.ok(JSON.stringify(cmd).length<240);
    const after={id:'m',revision:7,updated:'now',paint:{animation:clip}};
    assert.equal(applyCheckedTrackPatch(after.paint,cmd),true);
    assert.equal(after.paint.animation.tracks,clip.tracks);
    const full={animation:clip};applyProjectRender(full,cmd);
    assert.deepEqual(after.paint,full);
    const receipt=trackReceipt(before,after);
    assert.ok(JSON.stringify(receipt).length<280);
    assert.deepEqual(mergeTrackReceipt(before,receipt),after);
    assert.equal(trackReceipt(before,{...after,paint:full}),undefined);
  }
  const paint={animation:clip};
  for(const timing of [{},{fps:0},{tracks:[]},{end:60,preview:null},{end:80},
    {preview:[7,3]},{markers:[...clip.markers,...clip.markers]},
    {markers:[{frame:2,name:'bad cut',bookmark:'hero'}]},{bones:[]},{fps:30,other:[]}
  ]){
    const cmd={op:'animationPatch',patch:{timing}};
    assert.throws(()=>applyCheckedTrackPatch(paint,cmd));
    assert.throws(()=>applyProjectRender(paint,cmd));
    assert.equal(paint.animation,clip);
  }
  assert.equal(animationCommand(clip,{...clip,tracks:[],markers:[]}).op,'animation');
  assert.equal(animationCommand(clip,{...clip,bones:[],fps:25}).op,'animation');
  assert.throws(()=>mergeTrackReceipt(before,{animationTiming:{tracks:[]}}),/时间轴/);
  assert.deepEqual(clip.markers,base.markers);
  assert.equal(clip.fps,24);
});

test('one existing track flag can change independently, even on a locked track',async()=>{
  const {animationCommand}=await import('../public/animation-keys.mjs');
  const {applyCheckedTrackPatch}=await import('../public/paint-delivery-options.mjs');
  const {trackReceipt,mergeTrackReceipt}=await import('../public/animation-receipt.mjs');
  const camera={kind:'camera',target:'view',keys:[key(1),key(2)],locked:true};
  const other={kind:'opacity',target:'ink',keys:[{frame:1,values:[.8],interpolation:'linear'}]};
  const clip={start:1,end:4,fps:24,tracks:[camera,other]};
  const next=changes=>({...clip,tracks:[{...camera,...changes},other]});
  for(const changes of [{locked:false},{muted:true},{solo:true}]){
    const command=animationCommand(clip,next(changes));
    assert.equal(command.op,'animationPatch');
    assert.ok(JSON.stringify(command).length<150);
    const before={id:'x',revision:2,paint:{animation:clip}};
    const after={...before,revision:3,updated:'now',paint:{animation:clip}};
    assert.ok(applyCheckedTrackPatch(after.paint,command));
    const full={animation:clip};applyProjectRender(full,{op:'animation',clip:next(changes)});
    assert.deepEqual(after.paint,full);
    const cold={animation:clip};applyProjectRender(cold,command);
    assert.deepEqual(cold,full);
    assert.equal(after.paint.animation.tracks[1],other);
    assert.deepEqual(mergeTrackReceipt(before,trackReceipt(before,after)),after);
  }
  const row={kind:'camera',target:'view',flag:'locked',value:false};
  for(const change of [{flag:'keys'},{flag:'path'},{value:1},{value:null},{keys:[key(3)]},{remove:[1]}]){
    const command={op:'animationPatch',patch:[{...row,...change}]},paint={animation:clip};
    assert.throws(()=>applyCheckedTrackPatch(paint,command));
    assert.throws(()=>applyProjectRender(paint,command));
    assert.equal(paint.animation,clip);
  }
  assert.throws(()=>patch({animation:clip},{keys:[key(3)]}),/锁定/);
  assert.throws(()=>patch({animation:clip},{...row,target:'unknown'}));
  assert.throws(()=>applyProjectRender({animation:clip},{op:'animationPatch',patch:[row,{...row,kind:'opacity',target:'ink'}]}));
  for(const changes of [{locked:false,keys:[key(3)]},{muted:true,solo:true},{path:true},{locked:null}])
    assert.equal(animationCommand(clip,next(changes)).op,'animation');
  assert.equal(animationCommand(clip,{...clip,tracks:[{...camera,muted:true},{...other,solo:true}]}).op,'animation');
  assert.equal(camera.locked,true);
});

test('replacing a clip keeps the previous deformation budget without reading its keys',async t=>{
  const {applyCapacity,capacity}=await import('../public/uv-selection-geometry.mjs');
  const previous=capacity.weights;
  t.after(()=>applyCapacity({limitWeights:previous}));
  applyCapacity({limitWeights:2});
  const bone={id:'root',name:'Root',object:'body',head:[0,0,0],tail:[0,1,0],weight:0,
    weights:{0:.5},bindings:{arm:{weight:0,weights:{1:.25}}}};
  const shape={id:'blink',name:'Blink',object:'body',deltas:{2:[1,0,0]}};
  const clip={start:1,end:24,fps:24,tracks:[],bones:[bone],shapes:[shape]};
  const paint={animation:{...clip,get tracks(){throw Error('old keyframes were read');}}};
  applyProjectRender(paint,{op:'animation',clip});
  assert.deepEqual(paint.animation.bones[0].bindings,bone.bindings);
  const old=paint.animation;
  const extra={...shape,deltas:{...shape.deltas,3:[0,.1,0]}};
  assert.throws(()=>applyProjectRender(paint,{op:'animation',clip:{...clip,shapes:[extra]}}),/超过本机预算/);
  assert.throws(()=>applyProjectRender(paint,{op:'animation',clip:{...clip,fps:0}}),/帧率/);
  assert.equal(paint.animation,old);
  assert.throws(()=>applyProjectRender({}, {op:'animation',clip}),/超过本机预算/);
});

test('cold animation receipts must reproduce every field of the committed project',async()=>{
  const {isDeepStrictEqual}=await import('node:util');
  const {trackReceipt,mergeTrackReceipt}=await import('../public/animation-receipt.mjs');
  const camera={kind:'camera',target:'view',keys:[key(1),key(2)]};
  const other={kind:'opacity',target:'ink',keys:[{frame:1,values:[.8],interpolation:'linear'}]};
  const animation={start:1,end:4,fps:24,tracks:[camera,other],preview:[1,3]};
  const before={id:'x',revision:2,paint:{animation,layers:[{id:'a'}]}};
  const keyPatch=[{kind:'camera',target:'view',keys:[key(3)]}];
  const small=structuredClone({...before,revision:3});
  applyProjectRender(small.paint,{op:'animationPatch',patch:keyPatch});
  let compared=false;
  assert.equal(trackReceipt(before,small,keyPatch,()=>{compared=true;return true;}),undefined);
  assert.equal(compared,false);
  other.keys=Array.from({length:8192},(_,i)=>({frame:i+1,values:[.8],interpolation:'linear'}));
  for(const patch of [keyPatch,[{kind:'camera',target:'view',flag:'muted',value:true}],{timing:{end:10,preview:null}}]){
    const after=structuredClone({...before,revision:3,updated:'now'});
    applyProjectRender(after.paint,{op:'animationPatch',patch});
    const receipt=trackReceipt(before,after,patch,isDeepStrictEqual);
    assert.ok(receipt?.animationTiming||receipt?.animationTracks?.length===1);
    assert.deepEqual(mergeTrackReceipt(before,receipt),after);
    assert.equal(trackReceipt(before,after),undefined);
    for(const mutate of [
      doc=>doc.paint.layers[0].id='b',doc=>doc.paint.animation.fps=30,
      doc=>doc.paint.animation.tracks[1].locked=true,doc=>doc.paint.animation.tracks.reverse(),
      doc=>doc.revision++,doc=>doc.id='other'
    ]){
      const changed=structuredClone(after);
      mutate(changed);
      assert.equal(trackReceipt(before,changed,patch,isDeepStrictEqual),undefined);
    }
  }
  const after=structuredClone({...before,revision:3,updated:'now'});
  applyProjectRender(after.paint,{op:'animationPatch',patch:keyPatch});
  for(const patch of [[{...keyPatch[0],target:'missing'}],[null],{timing:{unknown:1}}])
    assert.equal(trackReceipt(before,after,patch,isDeepStrictEqual),undefined);
  assert.equal(trackReceipt(before,after,keyPatch,()=>{throw Error('unavailable');}),undefined);
});

test('brush edits replace only existing sparse maps on the validated rig',async t=>{
  const {isDeepStrictEqual}=await import('node:util');
  const {trackReceipt,mergeTrackReceipt}=await import('../public/animation-receipt.mjs');
  const {animationCommand}=await import('../public/animation-keys.mjs');
  const {applyCheckedTrackPatch}=await import('../public/paint-delivery-options.mjs');
  const {applyCapacity,capacity}=await import('../public/uv-selection-geometry.mjs');
  const previous=capacity.weights;
  t.after(()=>applyCapacity({limitWeights:previous}));
  const bone={id:'root',name:'Root',object:'body',head:[0,0,0],tail:[0,1,0],weight:0,
    weights:{0:.5},bindings:{arm:{weight:0,weights:{1:.25}}}};
  const locked={...bone,id:'other',weightLocked:true};
  const shape={id:'blink',name:'Blink',object:'body',deltas:{2:[1,0,0]}};
  const paint={};
  applyProjectRender(paint,{op:'animation',clip:{start:1,end:24,fps:24,bones:[bone,locked],shapes:[shape],
    tracks:[{kind:'camera',target:'view',keys:[key(1)]}]}});
  const clip=paint.animation,before={id:'x',revision:2,paint};
  const replace=(list,field,values)=>({...clip,[list]:clip[list].map((b,i)=>i?b:{...b,[field]:values})});
  const original=structuredClone(before);
  applyCapacity({limitWeights:2}); // An existing rig may exceed the current budget.
  for(const [list,field,values] of [['bones','weights',{7:.8}],['shapes','deltas',{}]]){
    const next=replace(list,field,values),command=animationCommand(clip,next);
    assert.deepEqual(command.patch,{[field]:[{index:0,id:clip[list][0].id,values}]});
    for(const warm of [true,false]){
      const after={...before,revision:3,updated:'now',paint:{animation:clip}};
      if(warm){
        assert.equal(applyCheckedTrackPatch(after.paint,command),true);
        assert.equal(after.paint.animation.tracks,clip.tracks);
      }else applyProjectRender(after.paint,command);
      assert.deepEqual(after.paint.animation,next);
      const receipt=trackReceipt(before,after,command.patch,isDeepStrictEqual);
      assert.deepEqual(receipt.animationBrush,command.patch);
      assert.deepEqual(mergeTrackReceipt(before,receipt),after);
      const mismatch=structuredClone(after);
      mismatch.paint.animation.end++;
      assert.equal(trackReceipt(before,mismatch,command.patch,isDeepStrictEqual),undefined);
      assert.equal(trackReceipt(before,after),undefined);
      receipt.animationBrush[field][0].id='stale';
      assert.throws(()=>mergeTrackReceipt(before,receipt),{status:409});
    }
    assert.equal(animationCommand(clip,{...next,fps:30}).op,'animation');
    assert.equal(animationCommand(clip,{...next,tracks:[{...clip.tracks[0],muted:true}]}).op,'animation');
  }
  for(const patch of [{name:'New'},{object:'arm'},{bindings:{}},{weightLocked:true}]){
    assert.equal(animationCommand(clip,{...clip,bones:[{...bone,...patch,weights:{}},locked]}).op,'animation');
  }
  const row={index:0,id:'root',values:{}};
  const weights=[row];
  for(const patch of [{weights:[]},{weights:[[0,'root',{}]]},{weights,timing:{end:2}},{weights,deltas:[]},{weights:[row,row]},
    {weights:[row,{index:1,id:'other',values:{}}]},{deltas:[{index:0,id:'blink',values:{1:[1,2]}}]},
    ...[{index:4},{id:'bad'},{values:[]},{values:{1:2}},{values:{1:.3,2:.4}},{weightLocked:false}]
      .map(change=>({weights:[{...row,...change}]}))]){
    for(const apply of [applyCheckedTrackPatch,applyProjectRender]){
      const state={animation:clip};
      assert.throws(()=>apply(state,{op:'animationPatch',patch}));
      assert.equal(state.animation,clip);
    }
  }
  assert.deepEqual(before,original);
});
