import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// Exercise the actual Rust motion sampler with a headless viewport and a
// recording encoder that requests only frames missing from its cache.
const hook=registerHooks({resolve(id,context,next){
  if(context.parentURL?.endsWith('/film-render.mjs')){
    if(id==='./viewport3d.mjs')
      return {url:'data:text/javascript,export const createViewport=({host})=>host.view',shortCircuit:true};
    if(id==='./animation-export.mjs')
      return {url:'data:text/javascript,export const download=()=>{};export async function exportFrames({options,draw}){for(const n of options.pending)await draw(n,{})}',shortCircuit:true};
  }
  return next(id,context);
}});
const {renderFilm}=await import('../public/film-render.mjs');
hook.deregister();

function setup(t){
  const frames=[],keys=Array.from({length:8192},(_,i)=>({frame:i+1,interpolation:'linear',values:[i+1,0,0,0,0,0,1,1,1]}));
  const clip={start:1,end:8192,fps:24,tracks:[{kind:'object',target:'*',keys}]};
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({revision:1,paint:{animation:clip}})}));
  const original=globalThis.document;
  globalThis.document={
    body:{append(){}},
    createElement:()=>({style:{},dataset:{state:'ready'},remove(){},getContext:()=>({drawImage(){}}),toBlob:fn=>fn({}),
      view:{
        loadProject(){},prepareSequenceMaterials(){},setAnimationPaint(){},dispose(){},
        readCamera:()=>({eye:[2,1,2],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:2}),
        beginAnimationExport:()=>({draw(){},close(){},textureSampling(){},neuralReport(){}}),
        animationFrame(pose){
          frames.push(['object','camera'].map(kind=>pose.find(row=>row.kind===kind).values[0]));
        }
      }})
  };
  t.after(()=>{if(original===undefined)delete globalThis.document;else globalThis.document=original;});
  const render=job=>renderFilm({project:'film',revision:1,width:320,height:180,audio:'off',options:{},...job});
  return {keys,frames,render};
}

test('film resume samples only the missing frame even across large strides',async t=>{
  const {keys,frames,render}=setup(t);
  let reads=0;
  const values=keys[6144].values;
  Object.defineProperty(keys[6144],'values',{get(){reads++;return values;}});
  const run=pending=>render({type:'webm',options:{start:1,end:8191,step:4095,resume:true,pending}});
  assert.equal((await run([])).reused,3);
  assert.equal((await run([4096])).reused,2);
  assert.deepEqual(frames,[[4096,2]]);
  assert.equal(reads,0);
});

test('film sheets use the requested pose after backward jumps, overrides and errors',async t=>{
  const {frames,render}=setup(t);
  const camera=[6,1,2,0,0,0,0,1,0,45,2,0];
  const run=shots=>render({type:'png',shots});
  await assert.rejects(run([{frame:1},{frame:2,camera:[1]}]),/camera/);
  await run([{frame:7000},{frame:4,camera},{frame:4},{frame:8192}]);
  assert.deepEqual(frames,[[1,2],[7000,2],[4,6],[4,2],[8192,2]]);
});
