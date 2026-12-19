import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import sharp from 'sharp';
import {encodeDDS} from './chromove-dds-reference.mjs';
import {protectionMembers,protectionPlan,saveProtection,savedProtections,validateProtections} from '../public/wt-protection-settings.mjs';
import {readOriginalModel} from '../public/wt-original-source.mjs';

test('protection follows child collections and fails closed on membership or plugin changes',t=>{
  const store=new Map();
  const storage={getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
  for(const [key,value] of [['localStorage',storage],['window',new EventTarget()]]){
    const before=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>before?Object.defineProperty(globalThis,key,before):delete globalThis[key]);
  }
  const collections=[{id:'a',name:'A'},{id:'b',parentId:'a',name:'B'},{id:'c',name:'C'}];
  const members={z:'a',x:'b',y:'c'},doc={id:'project',paint:{sceneCollections:{collections,members}}};
  const {objects}=protectionMembers(doc,'a');
  assert.deepEqual(objects,['x','z']);
  const rule={model:'f'.repeat(64),collection:'a',objects};
  saveProtection(doc.id,'paint',rule);
  assert.deepEqual(savedProtections('other'),[]);
  const groups=[{slot:'paint'}];
  assert.deepEqual(protectionPlan(doc,groups,true),[{...rule,slot:'paint',name:'A'}]);
  assert.deepEqual(protectionPlan(doc,[{slot:'other'}],false),[]);
  assert.throws(()=>protectionPlan(doc,groups,false),/启用/);
  const preset=validateProtections(savedProtections(doc.id));
  assert.throws(()=>validateProtections([...preset,...preset]),/损坏/);
  assert.throws(()=>validateProtections(undefined),/损坏/);
  assert.deepEqual(protectionPlan({...doc,id:'copy'},groups,true,preset),[{...rule,slot:'paint',name:'A'}]);
  members.x='c';
  assert.throws(()=>protectionPlan({...doc,id:'copy'},groups,true,preset),/成员/);
  assert.throws(()=>protectionPlan(doc,groups,true),/变化/);
  collections.shift();
  assert.throws(()=>protectionPlan(doc,groups,true),/删除/);
  saveProtection(doc.id,'paint',null);
  assert.equal(store.size,0);
});

test('protected transparent RGB and all N channels take precedence over export options before mip generation',async()=>{
  const wasm=await readFile(new URL('../public/chromove-dds.wasm',import.meta.url));
  const {instance:{exports:e}}=await WebAssembly.instantiate(wasm);
  const side=32,mask=e.protection_reset(side);
  const data=Buffer.concat([Buffer.from(new Float32Array([0,0,1,0,0,1]).buffer),Buffer.from(new Uint32Array([0,1,2]).buffer)]);
  function upload(bytes){
    const p=e.protection_buffer(bytes.length);
    assert.ok(p);new Uint8Array(e.memory.buffer,p,bytes.length).set(bytes);
  }
  upload(data);
  for(const selected of [0,1])assert.equal(e.protection_mesh(24,selected),1);
  assert.equal(new Uint8Array(e.memory.buffer,mask,1)[0],3);
  const input=e.begin_skin(side,true,true,true,false,2);
  new Uint8Array(e.memory.buffer,input,side*side*15).fill(17);
  assert.equal(e.push(0),1);
  const images=[[11,22,33,0],[45,67,89,255],[0,12,34,255]];
  for(const [plane,rgba] of images.entries()){
    upload(await sharp(Buffer.from(rgba),{raw:{width:1,height:1,channels:4}}).png().toBuffer());
    assert.equal(e.protection_restore(plane),1);
  }
  for(const n of [false,true]){
    const expected=new Uint8Array(side*side*4);
    for(let i=0;i<side*side;i++){
      const inside=i%side+Math.floor(i/side)<side;
      expected.set(n?(inside?[243,188,34,45]:[238,17,17,17]):(inside?images[0]:[17,17,17,255]),4*i);
    }
    const p=e.finish(n);
    assert.ok(p);
    assert.deepEqual(new Uint8Array(e.memory.buffer,p,e.byte_len()),encodeDDS(expected,side,side));
  }
});

test('invalid source buffers cannot supply protection data',()=>{
  assert.throws(()=>readOriginalModel(new ArrayBuffer(32)),/GLB/);
});
