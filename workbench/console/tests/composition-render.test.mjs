import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {blankComposition,sceneShot} from '../public/composition-project.mjs';
import {createComposition} from '../public/composition-engine.mjs';
import {splitItem} from '../public/composition-edit.mjs';
import {simulationClip} from '../public/physics-lab.mjs';

// Keep the real scene sampler, composition draw path and WASM motion evaluator.
// Only the WebGL viewport and DOM are replaced.
const hook=registerHooks({resolve(id,context,next){
  if(id==='./viewport3d.mjs'&&context.parentURL.endsWith('/composition-viewport.mjs'))
    return {url:'data:text/javascript,export const createViewport=({host})=>host.view',shortCircuit:true};
  return next(id,context);
}});
const {compositionViewport}=await import('../public/composition-viewport.mjs');
hook.deregister();

function sceneHost(t,clip){
  const frames=[];
  const view={
    loadProject(){},
    fittedCamera:camera=>camera,
    readCamera(){return {eye:[2,1,2],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:2};},
    setAnimationPaint(){},prepareSequenceMaterials(){},
    beginAnimationExport(){
      return {draw(canvas){canvas.source=frames.at(-1);},close(){}};
    },
    animationFrame(pose,playing,motion,at){frames.push(at);},
    dispose(){}
  };
  const original=globalThis.document;
  globalThis.document={
    body:{append(){}},
    createElement:()=>({view,style:{},dataset:{state:'ready'},remove(){},
      getContext(){return {canvas:this,save(){},restore(){},rotate(){},scale(){},translate(){},fillRect(){},
        drawImage:img=>{this.source=img.source;}};}})
  };
  t.after(()=>{if(original===undefined)delete globalThis.document;else globalThis.document=original;});
  return {doc:{paint:{animation:clip}},view,frames};
}

function scene(t,clip){
  const {doc,view,frames}=sceneHost(t,clip);
  const viewport=compositionViewport(()=>doc);
  t.after(()=>viewport.dispose());
  const shot=sceneShot(clip,clip.fps);
  return {view,frames,draw:source=>viewport.draw({shot,source},512,512,true)};
}

const cloth=()=>simulationClip(null,{kind:0,n:24,frames:120,fps:24,seed:1,gravity:9.81,wind:.1});
test('composition waits for simulation and samples constant poses at source time',async t=>{
  const {view,draw,frames}=scene(t,cloth());
  const bake=Promise.withResolvers();
  view.prepareSimulation=()=>bake.promise;
  const first=draw(1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(frames,[]);
  bake.resolve();
  await first;
  for(const source of [2,2.5,2.5,1])assert.equal((await draw(source)).source,source);
  assert.deepEqual(frames,[1,2,2.5,1]);
});

test('composition reports simulation errors before capture',async t=>{
  const {view,draw,frames}=scene(t,cloth());
  view.prepareSimulation=async()=>{throw Error('模拟失败');};
  await assert.rejects(draw(1),/模拟失败/);
  assert.deepEqual(frames,[]);
});

test('static composition shots reuse a frame across source time',async t=>{
  const {draw,frames}=scene(t,{start:1,end:120,fps:24,tracks:[]});
  await draw(1);
  await draw(2);
  assert.deepEqual(frames,[1]);
});

for(const [fps,length,lastSource] of [[24,50,50],[60,125,50.6]]){
  test('dissolve holds the last visible source and transform after trimming at '+fps+' fps',async t=>{
    const clip={start:1,end:120,fps:24,tracks:[]};
    const {doc}=sceneHost(t,clip);
    doc.paint.renderLighting={world:{ocean:true}};
    const {project,assets}=blankComposition();
    project.fps=fps;
    project.shots=[
      {...sceneShot(clip,fps),sourceRange:[1,51],duration:length,keys:[{frame:length-1,x:0},{frame:length,x:1}]},
      {...sceneShot(clip,fps),sourceRange:[61,121],duration:60,transition:'dissolve',transitionFrames:6}
    ];
    const engine=await createComposition(project,assets,()=>doc);
    t.after(()=>engine.dispose());
    const draws=[];
    const canvas={width:512,height:512,getContext:()=>({
      canvas,fillRect(){},save(){},restore(){},rotate(){},scale(){},
      translate(x){this.x=x;},
      drawImage(img){draws.push([img.source,this.x,this.globalAlpha]);}
    })};
    for(const frame of [length,length+1]){
      draws.length=0;
      await engine.draw(frame,canvas,true);
      assert.deepEqual(draws[0],[lastSource,256,1]);
      assert.equal(draws[1][0],61+frame-length);
      assert.ok(draws[1][2]>0&&draws[1][2]<1);
    }
  });
}

test('only contiguous, unedited scene splits share transition handles',async t=>{
  const clip={start:1,end:120,fps:24,tracks:[]}, {doc}=sceneHost(t,clip);
  doc.paint.renderLighting={world:{ocean:true}};
  const {project,assets}=blankComposition(),base=sceneShot(clip,60);
  project.shots=[{...base,duration:20,sourceRange:[1,9]},
    {...base,duration:20,sourceRange:[31,39],transition:'dissolve',transitionFrames:8,
      keys:[{frame:0,x:0},{frame:17,x:.2}]},
    {...base,duration:20,sourceRange:[41,49],transition:'fade',transitionFrames:8}];
  const engine=await createComposition(project,assets,()=>doc);
  t.after(()=>engine.dispose());
  const canvas={width:512,height:512,getContext:()=>({
    canvas,fillRect(){},save(){},restore(){},rotate(){},scale(){},
    translate(x){this.x=x;},
    drawImage(img){draws.push([img.source,this.x,this.globalAlpha].map(n=>Number(n.toFixed(7))));}
  })};
  const draws=[];
  async function render(){
    const frames=[];
    for(let i=0;i<60;i++){
      await engine.draw(i,canvas,true);
      frames.push(draws.splice(0));
    }
    return frames;
  }
  const original=await render();
  splitItem(project,project.shots[2],2);
  splitItem(project,project.shots[1],18);
  splitItem(project,project.shots[1],2);
  splitItem(project,project.shots[0],18);
  assert.deepEqual(await render(),original);
  const split=structuredClone(project.shots);
  for(const change of [
    shots=>{shots[3].bookmark='fit';},
    shots=>{shots[3].keys[1].x=.8;},
    shots=>{shots[3].sourceRange[0]++;},
    shots=>{shots[3].transition='fade';},
    shots=>{[shots[3],shots[4]]=[shots[4],shots[3]];},
    shots=>{for(const shot of shots)delete shot.splitGroup;}
  ]){
    change(project.shots);
    // The new boundary now limits the two-frame first part to one dissolve frame.
    assert.equal((await render())[21].length,1);
    project.shots=structuredClone(split);
    assert.deepEqual(await render(),original);
  }
});

test('composition samples only nearby keys, including fractional and backwards cuts',async t=>{
  const keys=Array.from({length:8192},(_,i)=>({frame:i+1,interpolation:'linear',values:[i,0,0,0,0,0,1,1,1]}));
  let reads=0;
  keys[4000]={frame:4001,interpolation:'linear',get values(){reads++;return [4000,0,0,0,0,0,1,1,1];}};
  const clip={start:1,end:keys.length,fps:30,tracks:[{kind:'object',target:'*',keys}]};
  const {view,draw}=scene(t,clip);
  const poses=[];
  view.animationFrame=pose=>poses.push(pose.find(p=>p.kind==='object').values[0]);
  for(const at of [1,1.5,8100.25,1.5,1.5])await draw(at);
  assert.deepEqual(poses,[0,.5,8099.25,.5]);
  assert.equal(reads,0,'distant values stay outside the sampled window');
  await draw(4001);
  assert.equal(poses.at(-1),4000);
  assert.ok(reads>0);
});

test('releasing a composition while materials load cannot start another pose',async t=>{
  const {doc,view,frames}=sceneHost(t,{start:1,end:2,fps:30,tracks:[]});
  const viewport=compositionViewport(()=>doc),ready=Promise.withResolvers();
  view.prepareSequenceMaterials=()=>ready.promise;
  const draw=viewport.draw({shot:{},source:1},320,180,false);
  await new Promise(resolve=>setImmediate(resolve));
  viewport.dispose();ready.resolve();
  await assert.rejects(draw,{name:'AbortError'});
  assert.deepEqual(frames,[]);
});
