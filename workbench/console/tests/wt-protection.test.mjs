import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import sharp from 'sharp';
import {encodeDDS} from './chromove-dds-reference.mjs';
import {protectionMembers,protectionPlan,saveProtection,savedProtections,validateProtections} from '../public/wt-protection-settings.mjs';
import {readOriginalModel} from '../public/wt-original-source.mjs';
import {originalRegions} from '../public/wt-glb-source.mjs';
import {readSkin} from '../public/wt-delivery-plan.mjs';
import {vehicleTarget,vehicleTargets} from '../public/vehicle-texture-source.mjs';

test('automatic WT output respects independent source planes and a 4K long edge',()=>{
  assert.deepEqual(vehicleTarget([2048,1024]),[4096,2048]);
  assert.deepEqual(vehicleTarget([1024,256]),[2048,512]);
  assert.deepEqual(vehicleTarget([512,512]),[1024,1024]);
  assert.deepEqual(vehicleTarget([2048,8192]),[1024,4096]);
  assert.deepEqual(vehicleTargets({colorSize:[256,256],normalSize:[128,128]},true),[[512,512],[256,256]]);
  assert.throws(()=>vehicleTargets({colorSize:[512,512]},true));
  assert.throws(()=>vehicleTarget([300,400]));
});

test('multiple protection roots merge descendants and reject a missing root',()=>{
  const doc={paint:{sceneCollections:{collections:[{id:'a',name:'A'},{id:'b',parentId:'a',name:'B'},
    {id:'c',name:'C'}],members:{z:'a',x:'b',y:'c'}}}};
  const collection=['a','b','c'];
  const {objects}=protectionMembers(doc,collection);
  assert.deepEqual(objects,['x','y','z']);
  const groups=[{slot:'body'}],settings=[{slot:'body',model:'f'.repeat(64),objects,collection}];
  assert.deepEqual(protectionPlan(doc,groups,true,validateProtections(settings))[0].objects,objects);
  assert.throws(()=>validateProtections([{...settings[0],collection:[]}]));
  doc.paint.sceneCollections.collections.pop();
  assert.throws(()=>protectionPlan(doc,groups,true,settings),/删除/);
});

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

test('source-size presets expand by default, manual presets and explicit opt-out preserve legacy output',()=>{
  const doc={source:{material:'body'},paint:{layers:[]}};
  const skin={sets:[{slot:'body',name:'body',material:true}],size:'source',alpha:0,bc3:false,flip:false,wtSource:true,protections:[]};
  assert.equal(readSkin(doc,skin,false).padding,true);
  assert.equal(readSkin(doc,{...skin,padding:false},false).padding,false);
  assert.equal(readSkin(doc,{...skin,size:512},false).padding,false);
  assert.throws(()=>readSkin(doc,{...skin,padding:3},false),/膨胀/);
});

test('DDS padding copies packed bytes at the final rectangular resolution before mip generation',async()=>{
  const {instance:{exports:e}}=await WebAssembly.instantiate(await readFile(new URL('../public/chromove-dds.wasm',import.meta.url)));
  const input=e.begin_skin(32,true,false,true,false,0);
  new Uint8Array(e.memory.buffer,input,32*32*15).fill(0);
  assert.ok(e.push(0));
  const planes=[];
  for(const [plane,w,h] of [[0,32,16],[1,16,8]]){
    const ptr=e.resize_plane(plane,w,h),mask=e.protection_rect(w,h);
    assert.ok(ptr&&mask);
    new Uint8Array(e.memory.buffer,ptr,w*h*4).fill(0);
    const k=4*w+6,rgba=[11,22,33,plane?44:0];
    assert.equal(e.pad_uv_edges(plane),0);
    new Uint8Array(e.memory.buffer,mask,w*h)[k]=1;
    new Uint8Array(e.memory.buffer,ptr+k*4,4).set([33,22,11,rgba[3]]);
    assert.equal(e.pad_uv_edges(plane),1);
    const expected=new Uint8Array(w*h*4);
    for(let y=-3;y<=3;y++)for(let x=-3;x<=3;x++)
      if(x*x+y*y<=9)expected.set(rgba,(k+y*w+x)*4);
    planes.push(encodeDDS(expected,w,h));
  }
  for(const [plane,dds] of planes.entries()){
    const out=e.finish(plane);
    assert.ok(out);
    assert.deepEqual(new Uint8Array(e.memory.buffer,out,e.byte_len()),dds);
  }
});

test('invalid source buffers cannot supply protection data',()=>{
  assert.throws(()=>readOriginalModel(new ArrayBuffer(32)),/GLB/);
});

test('shared source aliases contribute to rectangular protection, unrelated N maps stay separate',async()=>{
  const png=async(width,height)=>sharp({create:{width,height,channels:4,background:'#ffffff'}}).png().toBuffer();
  const blocks=[Buffer.from(new Float32Array([0,0,1,0,0,1]).buffer),Buffer.from(new Uint32Array([0,1,2]).buffer),
    await png(32,16),await png(16,8)];
  const doc={asset:{generator:'Arachne wt-assets / wt-unpack'},
    bufferViews:blocks.map((b,i)=>({buffer:0,byteLength:b.length,byteOffset:Buffer.concat(blocks.slice(0,i)).length})),
    accessors:[{bufferView:0,count:3,type:'VEC2',componentType:5126},{bufferView:1,count:3,type:'SCALAR',componentType:5125}],
    images:['body','n_normal','n_metal_rough','other_normal','other_metal_rough'].map((name,i)=>
      ({name,mimeType:'image/png',bufferView:i===0?2:3})),
    textures:Array.from({length:5},(_,source)=>({source})),
    materials:['body','alias','other'].map((name,i)=>({name,extras:{arachneTexture:{key:'body'}},
      pbrMetallicRoughness:{baseColorTexture:{index:0},metallicRoughnessTexture:{index:i===2?4:2}},
      normalTexture:{index:i===2?3:1}})),
    meshes:[0,1,2].map(material=>({primitives:[{material,indices:1,attributes:{TEXCOORD_0:0}}]})),
    nodes:['main','equipment','separate'].map((name,mesh)=>({name,mesh}))};
  const json=Buffer.from(JSON.stringify(doc)),bin=Buffer.concat(blocks);
  const header=Buffer.alloc(20),chunk=Buffer.alloc(8);
  [0x46546c67,2,28+json.length+bin.length,json.length,0x4e4f534a].forEach((n,i)=>header.writeUInt32LE(n,i*4));
  chunk.writeUInt32LE(bin.length);chunk.writeUInt32LE(0x004e4942,4);
  const buffer=Uint8Array.from(Buffer.concat([header,json,chunk,bin])).buffer;
  assert.deepEqual(originalRegions(buffer).targets('body',true),[[64,32],[32,16]]);
  assert.equal(originalRegions(buffer).padding('body',false).length,3);
  assert.equal(originalRegions(buffer).padding('body',true).length,2);
  const {instance:{exports:e}}=await WebAssembly.instantiate(await readFile(new URL('../public/chromove-dds.wasm',import.meta.url)));
  const region=readOriginalModel(buffer)(e,'body',['equipment','separate'],[64,32],true);
  assert.equal(region.count,1);
  assert.deepEqual(region.others,['other']);
  assert.equal(region.pixels,1024);
  assert.equal(region.overlap,region.pixels);
});
