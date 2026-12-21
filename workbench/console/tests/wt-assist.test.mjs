import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {inventory,render,similar,width,height} from '../public/wt-assist-core.mjs';
const wasm=await WebAssembly.compile(await readFile(new URL('../public/chromove-dds.wasm',import.meta.url)));

function quad(id,z,mirror=false){
  return {id,name:'part'+id,active:true,same:true,
    positions:[0,0,z,1,0,z,1,1,z,0,1,z],
    indices:new Uint32Array([0,1,2,0,2,3]),
    uv:mirror?[1,0,0,0,0,1,1,1]:[0,0,1,0,1,1,0,1]};
}
function setup(parts,protectedNames=[]){
  const e=new WebAssembly.Instance(wasm).exports;
  const scene=inventory(e,{targets:()=>[[128,64]],geometry:(_,fn)=>parts.forEach(fn)},'body',protectedNames);
  return {scene,draw:params=>render(e,scene,{selected:[0],kind:0,axis:2,center:50,band:25,count:12,
    view:0,front:false,focus:false,shared:false,color:'#ffcaff',...params})};
}
test('rectangular WT UV and component selection keep hard edges, original indices and mirrored risk',()=>{
  const parts=[quad(0,-1),quad(1,1,true)],copy=structuredClone(parts);
  const {scene,draw}=setup(parts);
  assert.deepEqual(similar(scene.parts,scene.parts[0]).map(p=>p.id),[0,1]);
  const both={selected:[0,1],shared:true};
  const n=128*64;
  const a=draw();
  assert.equal(a.overlap,n);
  assert.equal(a.mirror,n);
  assert.equal(a.pixels,0);
  assert.equal(draw({shared:true}).pixels,0);
  assert.equal(draw(both).pixels,n);
  assert.equal(draw({...both,front:true}).pixels,0);
  assert.equal(draw({...both,kind:3,axis:0,center:0}).pixels,0);
  assert.equal(draw({...both,kind:3,axis:0}).pixels,n/4);
  const b=setup(parts,['part1']).draw(both);
  assert.equal(b.protectedPixels,n);assert.equal(b.pixels,0);
  assert.deepEqual(parts,copy);
});
test('other materials occlude the picked side but only same-source aliases block UV',()=>{
  const other={...quad(1,1),active:false,same:false,uv:null};
  const {draw}=setup([quad(0,-1),other]);
  const hit=width*height/2+width/2;
  assert.equal(draw({front:true}).objects[hit],2);
  assert.equal(draw({front:true}).pixels,0);
  assert.equal(draw({front:true,view:1}).objects[hit],1);
  assert.equal(draw({front:true,view:1}).pixels,8192);
  assert.equal(draw().pixels,8192);
  const alias=setup([quad(0,-1),{...quad(1,1),active:false}]);
  assert.equal(alias.draw({shared:true}).pixels,0);
});
test('wheel rings, ticks, axial bands and invalid input',()=>{
  const {draw}=setup([quad(0,1)]);
  const ring=draw({kind:1}),ticks=draw({kind:2});
  assert.ok(ticks.pixels>0&&ticks.pixels<ring.pixels&&ring.pixels<8192);
  assert.equal(draw({kind:3,axis:0,center:0}).pixels,1024);
  assert.throws(()=>draw({count:0}));
  assert.throws(()=>draw({selected:[]}));
  assert.throws(()=>setup([{...quad(0,1),indices:[0,1,9]}]));
  assert.throws(()=>setup([{...quad(0,1),uv:[NaN,1]}]));
});
