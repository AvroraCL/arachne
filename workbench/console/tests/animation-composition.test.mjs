import test from 'node:test';
import assert from 'node:assert/strict';
import {unzipSync,zipSync} from 'three/addons/libs/fflate.module.js';
import {blankComposition,encodeComposition,openComposition,isComposition,validateComposition,
  layout,duration,sampleKeys,sceneSample,sceneShot,sourceRange} from '../public/composition-project.mjs';
import {activeItem,fitLayers,releaseImage,retime,snapEdge,splitItem,trimItem,writeKey} from '../public/composition-edit.mjs';

const layer=()=>({name:'字稿',text:'交织',color:'#ffffff',start:0,end:149,mask:'circle',blend:'normal',
  keys:[{frame:0,x:0},{frame:30,rotation:45},{frame:120,x:1}]});

test('portable composition preserves editable layers, attribution and embedded media',async()=>{
  const {project,assets}=blankComposition();
  project.layers.push(layer());
  assets.license=new TextEncoder().encode('署名文字');
  assets.music=Uint8Array.of(1,2,3,4);
  const blob=new Blob([await encodeComposition(project,assets,zipSync)]);
  assert.equal(await isComposition(blob),true);
  assert.deepEqual(await openComposition(blob,unzipSync),{project,assets});
  assert.equal(await isComposition(new Blob([zipSync({'project.json':assets.music})])),false);
  assert.equal(duration(project),300);
});

test('composition import rejects altered or missing media, path entries and unsupported versions',async()=>{
  const {project,assets}=blankComposition();
  assets.music=Uint8Array.of(1,2,3);
  const entries=unzipSync(await encodeComposition(project,assets,zipSync));
  const read=patch=>openComposition(new Blob([zipSync(patch,{level:0})]),unzipSync);
  entries.music[0]^=1;
  await assert.rejects(read(entries),/素材校验/);
  await assert.rejects(read({...entries,'.._bad':entries.music}),/文件名/);
  delete entries.music;
  await assert.rejects(read(entries),/素材清单/);
  project.version++;
  assert.throws(()=>validateComposition(project,assets),/格式版本/);
});

test('clip timing is contiguous even after trims and a one-frame shot',()=>{
  const shots=[{start:80,end:139,duration:30},{start:140,end:140,duration:1},{start:141,end:149,duration:18}];
  const project={profile:'interlace',shots};
  assert.deepEqual(layout(project).map(s=>[s.start,s.end,s.rate]),[[0,29,2],[30,30,1],[31,48,.5]]);
  assert.equal(duration(project),49);
  shots.reverse();
  assert.equal(layout(project)[1].start,18);
});

test('keyframes interpolate per channel, support easing and hold the endpoints',()=>{
  const item=layer();
  assert.equal(sampleKeys(item,30).x,.15625);
  assert.equal(sampleKeys(item,30).rotation,45);
  item.linear=true;
  assert.equal(sampleKeys(item,30).x,.25);
  assert.equal(sampleKeys(item,-10).x,0);
  assert.equal(sampleKeys(item,130).x,1);
  assert.equal(sampleKeys(item,90).opacity,1);
});

test('invalid keys and missing or invalid media references cannot be saved',async()=>{
  const {project,assets}=blankComposition();
  const item=layer();project.layers.push(item);
  item.keys[1].frame=0;
  assert.throws(()=>validateComposition(project,assets),/关键帧/);
  item.keys=[{frame:0,scale:Infinity}];
  await assert.rejects(encodeComposition(project,assets,zipSync),/关键帧/);
  item.keys=[];item.asset='img_1';
  assert.throws(()=>validateComposition(project,assets),/素材/);
  item.asset='../img_1';
  assert.throws(()=>validateComposition(project,assets),/图层资源/);
});

test('film layout is an editable standard workspace and preserves the 3D animation preset',async()=>{
  const {workspacePreset,leaves,validateLayout,splitArea,changeEditor,editorNames}=await import('../public/workspace-state.mjs');
  const film=workspacePreset('composition');
  assert.deepEqual(leaves(validateLayout(film)).map(a=>a.editor),['composite','sequence','library','motion']);
  assert.equal(editorNames.composite,'合成预览');
  assert.equal(editorNames.sequence,'视频序列');
  const bigger=changeEditor(splitArea(film,'preview','x',.5,'second'),'second','sequence');
  assert.equal(leaves(validateLayout(bigger)).filter(a=>a.editor==='sequence').length,2);
  assert.deepEqual(leaves(workspacePreset('animation')).map(a=>a.editor),['viewport','timeline','scene','motion']);
});

test('live scene cameras, mixed rates, one-frame holds and overlays survive archive edits',async()=>{
  const {project:p,assets}=blankComposition();
  const shot=sceneShot({start:1,end:120,fps:24},p.fps);
  p.shots=[shot,{...shot,name:'近景',bookmark:'cam',start:60,end:60,duration:30}];
  p.layers.push(layer());
  assert.equal(duration(p),330);
  assert.equal(sceneSample(p,0).source,1);
  assert.equal(sceneSample(p,1).source,1.4);
  assert.equal(sceneSample(p,299).source,120);
  assert.equal(sceneSample(p,300).shot.bookmark,'cam');
  assert.equal(sceneSample(p,329).source,60);
  assert.equal(sceneSample(p,330),undefined);
  const blob=new Blob([await encodeComposition(p,assets,zipSync)]);
  assert.deepEqual(await openComposition(blob,unzipSync),{project:p,assets});
  p.shots.reverse();
  assert.equal(sceneSample(p,30).source,1);
  p.shots=[];
  assert.equal(duration(p),p.length);
});

test('scene shots reject malformed cameras, special effects and invalid timing',async()=>{
  const {project:p,assets}=blankComposition();
  for(const patch of [{scene:false},{bookmark:{}},{duration:0},{start:121},{end:1.5},{mode:0},{asset:'img_a'}]){
    p.shots=[{...sceneShot(null,60),...patch}];
    assert.throws(()=>validateComposition(p,assets));
  }
});

test('retiming to one frame preserves keys and auto-keying changes only the edited channel',()=>{
  const item=sceneShot(null,60);
  item.keys=[{frame:0,scale:1},{frame:149,scale:1.2},{frame:299,scale:2}];
  const saved=structuredClone(item.keys);
  retime(item,1);retime(item,300);
  assert.deepEqual(item.keys,saved);
  retime(item,91);
  const scale=sampleKeys(item,41).scale;
  writeKey(item,41,{x:.21});writeKey(item,41,{y:.1});
  assert.equal(item.keys.length,4);
  assert.deepEqual(Object.keys(item.keys[1]),['frame','x','y']);
  assert.equal(sampleKeys(item,41).scale,scale);
  assert.equal(sampleKeys(item,90).scale,2);
});

test('fractional scene cuts preserve every source sample and ease curve through save and reopen',async()=>{
  const {project:p,assets}=blankComposition(),shot=sceneShot(null,60);
  shot.keys=layer().keys;p.shots.push(shot);
  const original=structuredClone(p);
  const right=splitItem(p,shot,41);
  assert.throws(()=>splitItem(p,right,0));
  assert.equal(duration(p),300);
  const file=new Blob([await encodeComposition(p,assets,zipSync)]);
  const {project:q}=await openComposition(file,unzipSync);
  for(let f=0;f<300;f++){
    const cut=sceneSample(q,f);
    assert.ok(Math.abs(cut.source-sceneSample(original,f).source)<1e-9);
    assert.deepEqual(sampleKeys(cut.shot,f-cut.start),sampleKeys(original.shots[0],f));
  }
  const before=sceneSample(p,51).source;
  assert.equal(trimItem(p,right,true,10),10);
  assert.ok(Math.abs(sceneSample(p,41).source-before)<1e-9);
  assert.equal(trimItem(p,right,true,-10),-10);
  assert.equal(trimItem(p,right,false,-20),-20);
  assert.equal(trimItem(p,right,false,100),20);
  assert.equal(duration(p),300);
  assert.equal(sourceRange(right)[1],121);
  right.sourceRange=[7,6];
  assert.throws(()=>validateComposition(p,assets),/源帧/);
});

test('image cuts share media, retain mask progress, and release the last reference only',async()=>{
  const {project:p,assets}=blankComposition(),a={...layer(),asset:'img_a'};
  assets.img_a=new Uint8Array([1,2,3]);p.layers.push(a);
  const b=splitItem(p,a,60);
  assert.deepEqual(a.maskRange,[0,.4]);
  assert.deepEqual(b.maskRange,[.4,1]);
  assert.equal(sampleKeys(b,5).x,sampleKeys(layer(),65).x);
  const file=new Blob([await encodeComposition(p,assets,zipSync)]);
  assert.deepEqual(await openComposition(file,unzipSync),{project:p,assets});
  p.layers.shift();releaseImage(p,assets,a.asset);assert.ok(assets.img_a);
  p.layers.shift();releaseImage(p,assets,b.asset);assert.deepEqual(assets,{});
});

test('cursor selection, ripple, non-ripple tail safety and snapping both overlay edges',()=>{
  const {project:p}=blankComposition();
  const a=sceneShot(null,60),b=sceneShot(null,60);
  a.duration=100;b.duration=200;p.shots=[a,b];
  const tail={...layer(),start:289,end:299,keys:[]};
  p.layers=[tail];
  assert.equal(activeItem(p,117,a),b);
  assert.equal(activeItem(p,290,tail),tail);
  assert.equal(activeItem(p,12,tail),a);
  assert.equal(snapEdge(p,tail,98,5,3),100);
  assert.equal(snapEdge(p,tail,88,5,3,11),89);
  assert.equal(snapEdge(p,tail,85,5,3,11),85);
  retime(a,50);fitLayers(p,300,100);
  assert.deepEqual([tail.start,tail.end],[239,249]);
  retime(a,80);fitLayers(p,250);
  assert.deepEqual([tail.start,tail.end],[239,249]);
  retime(a,40);fitLayers(p,280);
  assert.deepEqual([tail.start,tail.end],[229,239]);
});

test('layers compositions support vertical/4K sizes, standard fps, styled text and shot transitions',async()=>{
  const {project:p,assets}=blankComposition();
  p.width=1080;p.height=1920;p.fps=30;
  p.shots=[
    {...sceneShot({start:1,end:60,fps:24},30,'开场'),transition:'fade',transitionFrames:12},
    {...sceneShot({start:61,end:120,fps:24},30,'特写'),transition:'dissolve',transitionFrames:15}
  ];
  p.layers=[{
    ...layer(),text:'S-09 声学信号发生器\n竖屏展示',fontSize:.055,font:'sans',align:'center',
    strokeColor:'#111111',strokeWidth:.08,shadow:true,boxColor:'#000000',boxOpacity:.6
  }];
  const blob=new Blob([await encodeComposition(p,assets,zipSync)]);
  assert.deepEqual(await openComposition(blob,unzipSync),{project:p,assets});
  for(const bad of [
    {width:1081},{height:120},{fps:45},
    {shots:[{...sceneShot(null,30),transition:'wipe'}]},
    {shots:[{...sceneShot(null,30),transitionFrames:0}]},
    {layers:[{...layer(),fontSize:.5}]},
    {layers:[{...layer(),font:'comic'}]},
    {layers:[{...layer(),align:'justify'}]},
    {layers:[{...layer(),boxOpacity:1.5}]}
  ]){
    assert.throws(()=>validateComposition({...p,...bad},assets));
  }
});

test('splitting a scene keeps the transition only at its original entrance',async()=>{
  for(const transition of ['fade','dissolve']){
    const {project,assets}=blankComposition();
    const first=sceneShot(null,60),shot={...sceneShot(null,60),transition,transitionFrames:6};
    project.shots.push(first,shot);
    const right=splitItem(project,shot,60);
    assert.equal(right.transition??'cut','cut');
    assert.equal(right.transitionFrames,undefined);
    const file=new Blob([await encodeComposition(project,assets,zipSync)]);
    const {project:{shots}}=await openComposition(file,unzipSync);
    assert.equal(shots[1].transition,transition);
    assert.equal(shots[1].transitionFrames,6);
    assert.equal(shots[2].transition??'cut','cut');
  }
});
