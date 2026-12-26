import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {sceneShot} from '../public/composition-project.mjs';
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

function scene(t,clip){
  const frames=[];
  const view={
    loadProject(){},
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
    createElement:()=>({view,style:{},dataset:{state:'ready'},remove(){}})
  };
  t.after(()=>{if(original===undefined)delete globalThis.document;else globalThis.document=original;});
  const doc={paint:{animation:clip}};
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
