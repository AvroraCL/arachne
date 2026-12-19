import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {checkScope} from '../public/neural-render.mjs';
import {bundled,unpack} from '../extension-package.mjs';
import {fileURLToPath} from 'node:url';

test('neural enhancement requires an explicit, bounded material scope',()=>{
  const scope={materials:['Hull enamel'],detail:35,stability:65,water:false};
  checkScope(scope);
  checkScope({...scope,water:true,waves:80,relief:['Hull enamel'],reliefStrength:85});
  checkScope({...scope,materials:[],water:true});
  for(const extra of [{materials:[]},{materials:['A','A']},{materials:[' ']},{materials:Array.from({length:33},(_,i)=>String(i))},
    {relief:['Deck']},{relief:['Hull enamel','Hull enamel']},{relief:null},{waves:20},
    {water:true,waves:101},{reliefStrength:-1},{stability:101},{detail:NaN},{water:'yes'}])assert.throws(()=>checkScope({...scope,...extra}));
});

test('packaged Rust kernel reconstructs selected pixels, gates ocean and clears old frames',async()=>{
  const root=fileURLToPath(new URL('../',import.meta.url));
  const {files,manifest}=unpack(await bundled(root,'neural-render'));
  assert.equal(manifest.id,'neural-render');
  assert.deepEqual(manifest.permissions,['material.read']);
  const wasm=Buffer.from(files['neural-render.wasm'],'base64');
  assert.deepEqual(wasm,await readFile(root+'/public/neural-render.wasm'));
  const {instance:{exports:k}}=await WebAssembly.instantiate(wasm);
  assert.equal(k.init(8192,8192),0);
  assert.equal(k.init(32,32),1);
  const rgba=()=>new Float32Array(k.memory.buffer,k.buffer(0),4096);
  function frame(v,reset,water){
    const depth=2048*4097;
    const motion=new Float32Array(k.memory.buffer,k.buffer(1),4096);
    const bits=new Uint32Array(motion.buffer,motion.byteOffset,4096);
    for(let i=0;i<1024;i++){
      const x=i%32;
      if(x<10)bits[4*i+2]=0x4c000000+depth;
      else motion[4*i+2]=x<20?depth:-depth;
    }
    rgba().fill(v);
    return k.reconstruct(reset,water,90,0);
  }
  assert.equal(frame(.5,1,0),8*30);
  assert.equal(frame(.52,0,1),(8+10)*30);
  assert.ok(rgba()[4*68]<.52-1e-3);
  assert.equal(rgba()[4*79+3],0);
  assert.equal(rgba()[4*88+3],1);
  frame(.52,1,0);
  assert.equal(rgba()[4*68],Math.fround(.52));
  assert.equal(rgba()[4*88+3],0);
});

test('packaged relief independently masks solid slots and waves',async()=>{
  const wasm=await readFile(new URL('../public/neural-render.wasm',import.meta.url));
  const {instance:{exports:k}}=await WebAssembly.instantiate(wasm);
  assert.ok(k.init(32,32));
  const view=(T,i)=>new T(k.memory.buffer,k.buffer(i),4096);
  const depth=2048*4097;
  const bits=view(Uint32Array,1),motion=view(Float32Array,1);
  for(let i=0;i<1024;i++){
    const x=i%32;
    if(x<20)bits[4*i+2]=0x4c000000+(x<10?0:31<<24)+depth;
    else motion[4*i+2]=-depth;
  }
  view(Uint8Array,3).fill(16);
  const frame=(mask,waves)=>{
    view(Float32Array,0).fill(.02);
    k.set_relief(mask,85,waves);
    k.reconstruct(1,1,0,0);
    const rgba=view(Float32Array,0);
    return [5,15,25].map(x=>rgba[4*(512+x)+3]);
  };
  assert.deepEqual(frame(0,0),[0,0,0]);
  assert.deepEqual(frame(1<<31,0),[0,1,0]);
  assert.deepEqual(frame(1,80),[1,0,1]);
});
