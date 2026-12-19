import test from 'node:test';
import assert from 'node:assert/strict';
import {createPatchHistory} from '../paint-detail-patch.mjs';
import {applyMaterialWindow,applySparseMaterial,readMaterialPages} from '../public/material-frame.mjs';

function config(){
  const layers=['a','b'].map(id=>({id,kind:'fill',visible:true,maskEnabled:true,maskBase:0,
    channels:{color:false,roughness:true},maskStrokes:[{uv:true,rect:[0,.25,.5,.5]}]}));
  return {revision:1,paint:{layers}};
}
test('only a single pointwise fill with a proven base is eligible',()=>{
  const describe=createPatchHistory(),a=config(),{token}=describe(a);
  const b=config();
  b.revision++;
  b.paint.layers[0].visible=false;
  assert.deepEqual(describe(b,token).patch.window,[0,1024,2048,1024,3]);
  assert.equal(describe(b,'bad').patch,undefined);
  assert.equal(describe(b,token,'new worker').patch,undefined);
  b.paint.layers[1].opacity=.1;
  assert.equal(describe(b,token).patch,undefined);
  delete b.paint.layers[1].opacity;
  b.paint.layers[0].maskStrokes[0].rect[1]=.1;
  assert.equal(describe(b,token).patch,undefined);
  b.paint.layers[0].effects=[{kind:'blur'}];
  assert.deepEqual(describe(b,token),{});
  assert.deepEqual(describe({...a,materialPlan:{}}),{});
});
test('patch application preserves unaffected channels, immutable input and rejects invalid extents',()=>{
  const base=new Uint8Array(60).fill(9);
  const pixels=applyMaterialWindow(base,new Uint8Array(6),[1,0,1,2,3],2);
  assert.ok(base.every(x=>x===9));
  assert.deepEqual(pixels,base.slice().fill(0,18,21).fill(0,48,51));
  assert.deepEqual(applyMaterialWindow(base,new Uint8Array(15),[0,1,1,1,15],2),base.slice().fill(0,30,45));
  for(const box of [[1,0,2,1,3],[0,0,1,1,3],[0,-1,1,2,3]])
    assert.throws(()=>applyMaterialWindow(base,new Uint8Array(6),box,2));
});

test('material revisions share untouched pages and preserve old readers across a page boundary',async()=>{
  const side=128,bytes=Uint8Array.from({length:side**2*15},(_,i)=>i%251);
  const stream=new ReadableStream({start(c){c.enqueue(bytes.subarray(0,7));c.enqueue(bytes.subarray(7));c.close();}});
  const original=await readMaterialPages(stream,side);
  for(const stride of [3,15]){
    const box=[15,60,7,10,stride],patch=new Uint8Array(70*stride).fill(254);
    const next=applyMaterialWindow(original,patch,box,side);
    assert.equal(next.pages[0],original.pages[0]);
    assert.equal(next.pages[3],original.pages[3]);
    assert.notEqual(next.pages[1],original.pages[1]);
    assert.notEqual(next.pages[2],original.pages[2]);
    assert.deepEqual(next.subarray(0,bytes.length),applyMaterialWindow(bytes,patch,box,side));
    assert.deepEqual(original.subarray(0,bytes.length),bytes);
  }
});

test('PNG mask edits need negotiated support and unchanged mask identity',()=>{
  const describe=createPatchHistory(),a=config(),layer=a.paint.layers[0];
  delete layer.maskStrokes;
  layer.mask='image';
  const {token}=describe(a);
  layer.visible=false;
  assert.equal(describe(a,token).patch,undefined);
  assert.deepEqual(describe(a,token,undefined,true).patch,{maskIndex:0});
  layer.mask='changed';
  assert.equal(describe(a,token,undefined,true).patch,undefined);
});

test('sparse edits merge, compact dense bands and compose with rectangular edits',async()=>{
  const side=64,raw=new Uint8Array(side*side*15);
  const original=await readMaterialPages(new Blob([raw]).stream(),side);
  function patch(ids,value=7){
    const bytes=new Uint8Array(8+19*ids.length),view=new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode('AP01'));
    view.setUint32(4,ids.length,true);
    ids.forEach((id,i)=>{
      view.setUint32(8+i*19,id,true);
      bytes.fill(value,12+i*19,27+i*19);
    });
    return bytes;
  }
  const first=applySparseMaterial(original,patch([0,3,2047,2048]),side).pixels;
  const next=applySparseMaterial(first,patch([2,3,2048,4095],9),side);
  assert.deepEqual(next.window.bands,[0,1]);
  assert.equal(next.pixels.edits[0].length,4*19);
  assert.ok(first.subarray(45,60).every(x=>x===7));
  assert.ok(next.pixels.subarray(46,59).every(x=>x===9));
  const start=2048*15;
  assert.deepEqual([...next.pixels.subarray(start-2,start+1)],[7,7,9]);
  const mixed=applyMaterialWindow(next.pixels,new Uint8Array([1,2,3]),[0,32,1,1,3],side);
  assert.deepEqual([...mixed.subarray(start+2,start+7)],[9,1,2,3,9]);
  const dense=applySparseMaterial(mixed,patch(Array.from({length:1000},(_,i)=>i)),side).pixels;
  assert.equal(dense.edits[0],null);
  assert.equal(dense.pages[1],mixed.pages[1]);
  assert.ok(dense.subarray(0,15000).every(x=>x===7));
  for(const bytes of [patch([2,2]),patch([2,1]),patch([4096]),patch([2]).slice(1),new Uint8Array(8)])
    assert.throws(()=>applySparseMaterial(first,bytes,side));
  assert.deepEqual(original.subarray(0,raw.length),raw);
});

test('AX01 applies against earlier overrides, spans pages and reverses without mutating a reader',async()=>{
  const side=64,raw=new Uint8Array(side*side*15).fill(9);
  const original=await readMaterialPages(new Blob([raw]).stream(),side);
  function packet(magic,ids){
    const bytes=new Uint8Array(8+ids.length*19),view=new DataView(bytes.buffer);
    bytes.set(new TextEncoder().encode(magic));view.setUint32(4,magic==='AX01'?side:ids.length,true);
    ids.forEach((id,i)=>{view.setUint32(8+i*19,id,true);bytes.fill(3,12+i*19,27+i*19);});
    return bytes;
  }
  const base=applySparseMaterial(original,packet('AP01',[2,7]),side).pixels;
  const data=packet('AX01',[2,8,side*32]);
  const {pixels,window}=applySparseMaterial(base,data.slice(),side,true);
  assert.deepEqual(window.bands,[0,1]);
  assert.equal(pixels.subarray(30,31)[0],0);
  assert.equal(pixels.subarray(120,121)[0],10);
  assert.equal(base.subarray(30,31)[0],3);
  assert.deepEqual(applySparseMaterial(pixels,data.slice(),side,true).pixels.subarray(0,raw.length),base.subarray(0,raw.length));
  assert.throws(()=>applySparseMaterial(base,data,side));
  assert.throws(()=>applySparseMaterial(base,packet('AX01',[2,2]),side,true));
});

test('filtered AX01 skips clean bands only for isolated blur chains with an immutable mask',()=>{
  for(const neighbour of [true,false]){
    const describe=createPatchHistory(),a=config();
    const l=a.paint.layers[0];
    l.maskStrokes=[];l.mask='a'.repeat(64);l.maskEffects=[{kind:'blur',radius:11}];
    if(neighbour)a.paint.layers[1].maskEffects=[{kind:'blur',radius:3}];
    const {token}=describe(a,null,'rust',true,'base');
    l.maskEffects[0].radius=2;
    const next=describe(a,token,'rust',true,'changed');
    assert.equal(next.patch.xor,true);
    assert.deepEqual(next.patch.bandMask,neighbour?undefined:[0,45]);
    l.mask='b'.repeat(64);
    assert.equal(describe(a,token,'rust',true,'changed').patch,undefined);
  }
});
