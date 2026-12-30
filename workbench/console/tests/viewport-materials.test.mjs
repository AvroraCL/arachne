import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {sameSurfaceMarkPixels,applySourceFactors,createUnlitMaterial,livePaintTextureSpaces,updateLivePaintTextures,fillLivePaintTextures,prepareLivePaintProxy,patchLivePaintProxy,prepareLiveColor} from '../public/viewport-materials.mjs';
import {createHash} from 'node:crypto';
import {createViewportModelLoader,workspaceViewportCache} from '../public/viewport-model-loader.mjs';
import {reduceMaterial} from '../public/uv-selection-geometry.mjs';

test('split views share exact slot previews, never a draft or a different project revision',async()=>{
  const cache=workspaceViewportCache(),first=new AbortController(),second=new AbortController();
  const slot={},pixels=new Uint8Array([2,3,4]);
  const req={key:'["p",3,"Alloy"]',textureSet:'Alloy',size:512};
  cache.connect(first.signal);
  cache.rememberSlot(slot,req,pixels);
  assert.equal(cache.readSlot(slot,{...req}),pixels);
  assert.equal(cache.readSlot({},req),undefined);
  for(const change of [{key:'["p",4,"Alloy"]'},{key:'["other",3,"Alloy"]'},
    {operation:{op:'shader'}},{inspectMask:'mask'},{isolatedLayer:'base'},
    {window:[0,0,16,16]},{savedWindow:[0,0,16,16]},{size:1024},{size:256}]){
    const other={...req,...change};
    assert.equal(cache.readSlot(slot,other),undefined);
    if(other.operation||other.window||other.savedWindow||other.isolatedLayer||other.inspectMask||other.size>512)
      cache.rememberSlot(slot,other,new Uint8Array(3));
    assert.equal(cache.readSlot(slot,req),pixels);
  }
  first.abort();cache.connect(second.signal);
  await Promise.resolve();
  assert.equal(cache.readSlot(slot,req),pixels);
  second.abort();await Promise.resolve();
  assert.equal(cache.readSlot(slot,req),undefined);
});

test('split material transfers survive closing one viewport, cancel on last exit and retry failures',async()=>{
  const cache=workspaceViewportCache(),slot={},tasks=[];
  const start=(changes={})=>{
    const controller=new AbortController();
    const request={controller,textureSet:'Signal',key:'revision-1',size:512,...changes};
    const result=cache.loadSlot(slot,request,(signal,shared)=>new Promise((resolve,reject)=>{
      tasks.push({signal,shared,resolve,reject});
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    }));
    return {result,close:()=>controller.abort()};
  };
  const left=start(),right=start();
  assert.equal(tasks.length,1);
  left.close();
  await assert.rejects(left.result,{name:'AbortError'});
  assert.equal(tasks[0].signal.aborted,false);
  tasks[0].resolve('pixels');
  assert.equal(await right.result,'pixels');
  const again=start(),draft=start({operation:{op:'shader'}}),updated=start({key:'revision-2'});
  assert.equal(tasks.length,4);
  assert.equal(tasks[2].shared,undefined);
  again.close();
  await assert.rejects(again.result,{name:'AbortError'});
  assert.equal(tasks[1].signal.aborted,true);
  tasks[2].resolve('draft');assert.equal(await draft.result,'draft');
  const sibling=start({key:'revision-2'});
  assert.equal(tasks.length,4);
  tasks[3].reject(Error('offline'));
  await Promise.all([updated,sibling].map(r=>assert.rejects(r.result,/offline/)));
  const retry=start({key:'revision-2'});
  assert.equal(tasks.length,5);
  tasks[4].resolve('restored');assert.equal(await retry.result,'restored');
});

test('workspace handoff shares decoded images but isolates transforms, edits and texture settings',async()=>{
  const cache=workspaceViewportCache(),first=new AbortController(),second=new AbortController();
  const manifest={projectId:'p',modelUrl:'scene.glb',modelSha256:'a'.repeat(64)};
  let loads=0;
  const loader={async loadAsync(){
    loads++;
    const geometry=new THREE.BoxGeometry(),material=new THREE.MeshStandardMaterial();
    material.map=new THREE.DataTexture(new Uint8Array([11,22,33,255]),1,1);
    const node=new THREE.Mesh(geometry,material),scene=new THREE.Group();
    scene.add(node,new THREE.Mesh(geometry,material));
    return {scene,parser:{json:{},associations:new Map([[node,{nodes:3,meshes:1}]])}};
  }};
  cache.connect(first.signal);
  const original=(await cache.load(loader,manifest)).scene.children[0];
  const image=original.material.map.image;
  original.position.x=3;
  original.material.color.set(0);
  original.material.map.offset.x=0.4;
  original.geometry.attributes.position.setX(0,9);
  first.abort();cache.connect(second.signal);
  const copy=await cache.load(loader,manifest),[node,sibling]=copy.scene.children;
  assert.equal(loads,1);
  assert.equal(node.position.x,0);
  assert.equal(node.material.color.getHex(),0xffffff);
  assert.equal(node.material.map.offset.x,0);
  assert.equal(node.material.map.image,image);
  assert.equal(node.material,sibling.material);
  assert.equal(node.geometry,sibling.geometry);
  assert.equal(node.geometry.attributes.position.getX(0),0.5);
  assert.deepEqual(copy.parser.associations.get(node),{nodes:3,meshes:1});
  node.material.map.offset.x=0.5;
  assert.equal((await cache.load(loader,manifest)).scene.children[0].material.map.offset.x,0);
  await cache.load(loader,{...manifest,modelSha256:'b'.repeat(64)});
  await cache.load(loader,{...manifest,projectId:'q',modelSha256:'b'.repeat(64)});
  assert.equal(loads,3);
  second.abort();await Promise.resolve();
  cache.connect(new AbortController().signal);
  await cache.load(loader,{...manifest,projectId:'q',modelSha256:'b'.repeat(64)});
  assert.equal(loads,4);
});

test('simultaneous split views decode one static source and isolate mutable geometry',async()=>{
  const cache=workspaceViewportCache(),manifest={projectId:'p',modelUrl:'scene.glb',modelSha256:'a'.repeat(64)};
  let calls=0;
  const loader={async loadAsync(){
    if(++calls===1)throw Error('decode failure');
    const scene=new THREE.Group();
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial()));
    return {scene,parser:{json:{},associations:new Map()}};
  }};
  const load=()=>cache.load(loader,manifest);
  const failures=await Promise.allSettled([load(),load()]);
  assert.ok(failures.every(item=>item.reason?.message==='decode failure'));
  assert.equal(calls,1);
  const [first,second]=await Promise.all([load(),load()]);
  assert.equal(calls,2);
  const a=first.scene.children[0],b=second.scene.children[0];
  a.geometry.attributes.position.setX(0,9);
  a.material.color.set(0);
  assert.equal(b.geometry.attributes.position.getX(0),.5);
  assert.equal(b.material.color.getHex(),0xffffff);
});

test('animated, externally referenced and unverified scenes are always loaded afresh',async()=>{
  const cache=workspaceViewportCache(),manifest={projectId:'p',modelUrl:'scene.glb',modelSha256:'f'.repeat(64)};
  const owner=new AbortController();
  cache.connect(owner.signal);
  for(const json of [{skins:[{}]},{images:[{uri:'paint.png'}]},{buffers:[{uri:'vertices.bin'}]},{}]){
    const source=Object.keys(json).length?manifest:{...manifest,modelSha256:null};
    let loads=0;
    const loader={async loadAsync(){
      loads++;
      return {scene:new THREE.Group(),parser:{json,associations:new Map()}};
    }};
    await cache.load(loader,source);
    await cache.load(loader,source);
    assert.equal(loads,2);
  }
  owner.abort();
});

test('only a matching published frame and size can reuse a reduced material',()=>{
  const cache=workspaceViewportCache(),frame={pixels:new Uint8Array(4)};
  let calls=0;
  const reduce=()=>++calls;
  assert.equal(cache.reduced(frame,1024,reduce),1);
  assert.equal(cache.reduced(frame,1024,reduce),1);
  assert.equal(cache.reduced({...frame},1024,reduce),2);
  assert.equal(cache.reduced(frame,512,reduce),3);
  assert.equal(cache.reduced(frame,1024,reduce),4);
  assert.equal(cache.reduced(frame,2048,reduce),5);
  assert.equal(cache.reduced(frame,2048,reduce),6);
});

test('native color matches full PBR packing across bands and skips superseded frames',async()=>{
  const side=512,create=space=>({space,image:{width:side,data:new Uint8Array(side*side*4)},dispose(){}});
  for(const stride of [6,15]){
    const pixels=new Uint8Array(side*side*stride);
    for(let i=0;i<pixels.length;i++)pixels[i]=(i*29+(i>>>12))&255;
    const {maps}=updateLivePaintTextures(null,side,[],create);
    fillLivePaintTextures(pixels,side,maps);
    const color=await prepareLiveColor(pixels,side,create,()=>true);
    assert.equal(color.space,THREE.SRGBColorSpace);
    assert.deepEqual(color.image.data,maps.color.image.data);
    assert.equal(await prepareLiveColor(pixels,side,()=>assert.fail('stale allocation'),()=>false),null);
  }
});

test('zoom proxies match whole-frame PBR reduction and discard interrupted work',async()=>{
  const side=1024, size=512, channels=['color','alpha','normal','emission'];
  let disposed=0;
  const create=()=>({image:{width:size,data:new Uint8Array(size*size*4)},dispose(){disposed++;}});
  for(const stride of [6,15]){
    const pixels=new Uint8Array(side*side*stride);
    for(let i=0;i<pixels.length;i++)pixels[i]=(i*29+(i>>>12))&255;
    const expected=updateLivePaintTextures(null,size,channels,create).maps;
    fillLivePaintTextures(reduceMaterial(pixels,side,size),size,expected);
    const actual=await prepareLivePaintProxy(pixels,side,size,channels,create,()=>true);
    for(const key of Object.keys(expected))assert.deepEqual(actual[key].image.data,expected[key].image.data);
    let current=true;
    const cancelled=await prepareLivePaintProxy(pixels,side,size,channels,create,()=>current,{pause:async()=>{current=false;}});
    assert.equal(cancelled,null);
    assert.equal(disposed,5);disposed=0;
  }
});

test('fused Rust proxy bands match reference packing without allocating a throwaway color map',async()=>{
  const side=512;
  for(const stride of [6,15]){
    const pixels=new Uint8Array(side*side*stride);
    for(let i=0;i<pixels.length;i++)pixels[i]=(i*31+(i>>>9)*7+(i>>>14))&255;
    for(const scale of [2,4,8])for(const channels of [[],['height','normal','emission']]){
      const size=side/scale;
      let allocations=0,released=0;
      const create=(space,width=size)=>{
        allocations++;
        return {space,image:{width,data:new Uint8Array(width*width*4)},dispose(){released++;}};
      };
      const expected=updateLivePaintTextures(null,size,channels,create).maps;
      fillLivePaintTextures(reduceMaterial(pixels,side,size),size,expected);
      const native=await prepareLiveColor(pixels,side,space=>create(space,side),()=>true);
      for(const colorMode of ['native','reuse']){
        allocations=0;
        const maps=await prepareLivePaintProxy(pixels,side,size,channels,create,()=>true,{colorMode});
        assert.equal(allocations,Object.keys(expected).length-Number(colorMode==='reuse'));
        if(colorMode==='native')assert.deepEqual(maps.color.image.data,native.image.data);
        else assert.equal(maps.color,undefined);
        for(const key of Object.keys(expected))if(key!=='color')
          assert.deepEqual(maps[key].image.data,expected[key].image.data,key);
        allocations=released=0;
        const cancelled=await prepareLivePaintProxy(pixels,side,size,channels,create,()=>false,{colorMode});
        assert.equal(cancelled,null);
        assert.equal(released,allocations);
      }
    }
  }
});

test('model previews accept embedded image views but never resolve URI resources from the model',async()=>{
  const loader=createViewportModelLoader({embeddedOnly:true});
  const parse=data=>loader.parseAsync(JSON.stringify({asset:{version:'2.0'},scenes:[{}],...data}),'');
  const embedded={bufferView:0,mimeType:'image/png'};
  await parse({images:[embedded]});
  for(const uri of ['https://example.invalid/a.png','local.png','blob:untrusted','data:,invalid']){
    await assert.rejects(parse({images:[{...embedded,uri}]}),/External preview data blocked/);
    await assert.rejects(parse({buffers:[{uri,byteLength:1}]}),/External preview data blocked/);
  }
  assert.equal(loader.manager.resolveURL('blob:temporary'),'blob:temporary');
  assert.throws(()=>loader.manager.resolveURL('local.png'),/External preview data blocked/);
});

test('a projected mark only needs a new map when its pigment or underlying color changes', () => {
  const cap = {mark:{coverage:'mask-a'},color:'#202020'};
  assert.equal(sameSurfaceMarkPixels(cap,{...cap,roughness:.8}),true);
  assert.equal(sameSurfaceMarkPixels({roughness:.4},{color:'#ffcc00'}),true);
  assert.equal(sameSurfaceMarkPixels(cap,{...cap,color:'#808080'}),false);
  assert.equal(sameSurfaceMarkPixels(cap,{...cap,mark:{coverage:'mask-b'}}),false);
  assert.equal(sameSurfaceMarkPixels(cap,undefined),false);
  assert.equal(sameSurfaceMarkPixels(undefined,cap),false);
});

test('source PBR edits retain texture bindings and alpha when a cap has no paint UV', () => {
  const map=new THREE.Texture(),normalMap=new THREE.Texture();
  const cap=new THREE.MeshStandardMaterial({map,normalMap,opacity:.4,transparent:true,roughness:.32,metalness:.2});
  const unlit=createUnlitMaterial(cap);
  for(const material of [cap,unlit]){
    applySourceFactors(material,{color:'#474036',metallic:0});
    assert.deepEqual(material.color,new THREE.Color('#474036'));
    assert.equal(material.opacity,.4);
    assert.equal(material.map,map);
  }
  assert.equal(cap.normalMap,normalMap);
  assert.equal(cap.metalness,0);
  assert.equal(cap.roughness,.32);
  assert.equal('roughness' in unlit,false);
});

test('transmission edits keep the original lens map, opacity and optical thickness', () => {
  const transmissionMap=new THREE.Texture();
  const lens=new THREE.MeshPhysicalMaterial({transmission:.87,transmissionMap,opacity:.9,ior:1.57,thickness:.027});
  applySourceFactors(lens,{transmission:0});
  assert.equal(lens.transmission,0);
  assert.equal(lens.transmissionMap,transmissionMap);
  assert.deepEqual([lens.opacity,lens.ior,lens.thickness],[.9,1.57,.027]);
});

test('unlit view preserves alpha textures, cutouts and vertex colors without changing the source PBR material', () => {
  const source = new THREE.MeshPhysicalMaterial({
    color: 0x778899, map: new THREE.Texture(), normalMap: new THREE.Texture(),
    alphaMap: new THREE.Texture(), alphaTest: .4, transparent: true, opacity: .17,
    roughness: .3, metalness: .6, side: THREE.FrontSide, depthWrite: false,
    vertexColors: true
  });
  source.userData.sourceMaterial = 'glass';
  let sourceDisposed = false;
  source.addEventListener('dispose', () => { sourceDisposed = true; });
  const alternate = createUnlitMaterial(source);
  for (const key of ['map', 'alphaMap', 'alphaTest', 'transparent', 'opacity', 'side', 'depthWrite', 'vertexColors']) {
    assert.equal(alternate[key], source[key], key);
  }
  assert.deepEqual(alternate.color, source.color);
  assert.notEqual(alternate.color, source.color);
  alternate.dispose();
  assert.equal(sourceDisposed, false);
  assert.equal(source.roughness, .3);
  assert.equal(source.metalness, .6);
  assert.ok(source.normalMap);
});

test('unlit display keeps material identity and independent mutable display state', () => {
  const source = new THREE.MeshStandardMaterial({color: 0x334455});
  source.name = 'retained material';
  source.userData.arachne_material_id = 'material-1';
  const alternate = createUnlitMaterial(source);
  assert.equal(alternate.name, source.name);
  assert.equal(alternate.userData.arachne_material_id, 'material-1');
  alternate.color.set(0xffffff);
  alternate.userData.arachne_material_id = 'alternate';
  assert.equal(source.color.getHex(), 0x334455);
  assert.equal(source.userData.arachne_material_id, 'material-1');
});

test('live viewport allocates only texture slots needed for the enabled channels', () => {
  assert.deepEqual(livePaintTextureSpaces(['color','roughness','metallic','ao']),{
    color:THREE.SRGBColorSpace,scalar:THREE.NoColorSpace
  });
  assert.deepEqual(livePaintTextureSpaces(['color','height','alpha','normal','emission']),{
    color:THREE.SRGBColorSpace,scalar:THREE.NoColorSpace,normal:THREE.NoColorSpace,
    detail:THREE.NoColorSpace,emission:THREE.SRGBColorSpace
  });
});

test('live viewport keeps byte packing and legacy defaults with optional maps', () => {
  const frame=Uint8Array.of(10,20,30,40,50,0,60,70,80,90,100,110,120,130,140);
  const slots=keys=>Object.fromEntries(keys.map(key=>[key,{image:{data:new Uint8Array(4)}}]));
  const output=maps=>Object.fromEntries(Object.entries(maps).map(([key,map])=>[key,[...map.image.data]]));
  const standard=slots(['color','scalar']),full=slots(['color','scalar','normal','detail','emission']);
  fillLivePaintTextures(frame,1,standard);
  assert.deepEqual(output(standard),{color:[10,20,30,255],scalar:[140,50,40,255]});
  fillLivePaintTextures(frame,1,full);
  assert.deepEqual(output(full),{...output(standard),normal:[60,70,80,255],detail:[90,130,0,255],emission:[100,110,120,255]});
  fillLivePaintTextures(frame.slice(0,6),1,full,Uint8Array.of(2,4,6,255));
  assert.deepEqual(output(full),{color:[2,4,6,255],scalar:[255,50,40,255],normal:[128,128,255,255],detail:[128,255,0,255],emission:[0,0,0,255]});
});

test('Rust viewport packing matches the original live texture bytes across strips',()=>{
  const size=257,count=size*size;
  const names=['color','scalar','detail','normal','emission'];
  const cases=[names.slice(0,2),names.slice(0,3),['color','scalar','emission'],names];
  const pattern=(length,seed)=>Uint8Array.from({length},(_,i)=>(i*29+Math.floor(i/103)+seed)%256);
  const digest=createHash('sha256');
  for(const stride of [6,15]){
    const pixels=pattern(count*stride,17);
    for(const active of cases)for(const solo of [null,pattern(count*4,91)]){
      const maps=Object.fromEntries(active.map(name=>[name,{image:{data:pattern(count*4,34)}}]));
      fillLivePaintTextures(pixels,size,maps,solo);
      for(const map of Object.values(maps))digest.update(map.image.data);
    }
  }
  assert.equal(digest.digest('hex'),'db16e59322e8f9594314da83673ee1fa4507a5cd9984f18c60546ec56aa1877d');
});

test('channel and resolution changes reuse active textures and dispose released slots once', () => {
  let created=0,disposed=0,size=256;
  const create=colorSpace=>({image:{width:size},colorSpace,id:++created,dispose(){disposed++;}});
  let result=updateLivePaintTextures(null,size,[],create);
  assert.equal(created,2);
  const base=result.maps.color;
  result=updateLivePaintTextures(result.maps,size,['alpha','height','normal'],create);
  assert.equal(result.maps.color,base);assert.equal(created,4);
  const shared=result.maps.detail;
  result=updateLivePaintTextures(result.maps,size,['height'],create);
  assert.equal(result.maps.detail,shared);assert.equal(disposed,1);
  result=updateLivePaintTextures(result.maps,size,['height'],create);
  assert.equal(result.changed,false);assert.equal(created,4);assert.equal(disposed,1);
  size=4096;
  result=updateLivePaintTextures(result.maps,size,[],create);
  assert.deepEqual(Object.keys(result.maps),['color','scalar']);assert.equal(created,6);assert.equal(disposed,4);
});

test('paint atlas protects matching UV edges only when the model-space surfaces differ', async () => {
  const {touchingPaintBounds} = await import('../public/viewport-uv-contact.mjs');
  const material = new THREE.MeshStandardMaterial();
  material.name = 'panel';
  const root = new THREE.Group();
  function face(points) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('uv',new THREE.Float32BufferAttribute(points.flat(),2));
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(points.flatMap(([u,v])=>[u,v,0]),3));
    geometry.setIndex([0,1,2]);
    const mesh = new THREE.Mesh(geometry,material);
    root.add(mesh);
    return mesh;
  }
  const left = face([[0,0],[.5,0],[.5,1]]);
  const right = face([[.5,1],[.5,0],[1,1]]);
  right.geometry.setIndex(null);
  const rightUv = new THREE.InterleavedBuffer(new Float32Array([100,.5,1, 200,.5,0, 300,1,1]), 3);
  right.geometry.setAttribute('uv',new THREE.InterleavedBufferAttribute(rightUv,2,1));
  right.geometry.setAttribute('position',new THREE.Uint16BufferAttribute([1,2,0,1,0,0,2,2,0],3,true));
  right.scale.setScalar(65535/2);
  assert.equal(touchingPaintBounds(root,'panel').size,0);
  right.position.x = .5;
  const guards = touchingPaintBounds(root,'panel');
  assert.equal(guards.get(left).z,.5);
  assert.equal(guards.get(right).x,.5);
  assert.equal(touchingPaintBounds(root,'rivet').size,0);
});

test('unaligned patches spanning two Rust bands yield identical GPU texels at each preview scale',async()=>{
  const side=512;
  for(const scale of [2,4,8])for(const stride of [3,15]){
    const pixels=new Uint8Array(side*side*15);
    const create=(_,w)=>new THREE.DataTexture(new Uint8Array(w*w*4),w,w);
    const prepare=()=>prepareLivePaintProxy(pixels,side,side/scale,['height','normal','emission'],create,()=>true,{colorMode:'native'});
    const maps=await prepare();
    for(let y=31;y<38;y++)for(let x=7;x<16;x++){
      const at=(y*side+x)*15+(stride===3?3:0);
      pixels.fill(119,at,at+stride);
    }
    assert.equal(patchLivePaintProxy(pixels,side,maps,[7,31,9,7,stride]),true);
    const reference=await prepare();
    for(const [key,map] of Object.entries(maps)){
      assert.ok(Buffer.from(map.image.data).equals(reference[key].image.data),key);
      const changed=key==='scalar'||stride===15;
      const step=key==='color'?1:scale;
      const rows=Math.ceil(38/step)-Math.floor(31/step);
      assert.equal(map.updateRanges.length,changed?rows:0);
      for(const {count} of map.updateRanges)assert.equal(count,(16/step-Math.floor(7/step))*4);
    }
  }
});

test('sparse GPU updates match full packing across rows, map channels and proxy scales',async()=>{
  const {readMaterialPages,applySparseMaterial}=await import('../public/material-frame.mjs');
  const side=512,raw=new Uint8Array(side*side*15);
  const initial=await readMaterialPages(new Blob([raw]).stream(),side);
  const ids=[0,31*side+4,32*side+9,32*side+18,side*side-1];
  const patch=new Uint8Array(8+ids.length*19),view=new DataView(patch.buffer);
  patch.set(new TextEncoder().encode('AP01'));
  view.setUint32(4,ids.length,true);
  ids.forEach((id,i)=>{
    view.setUint32(8+i*19,id,true);
    raw.fill(100+i,id*15,id*15+15);
    patch.fill(100+i,12+i*19,27+i*19);
  });
  const {pixels,window}=applySparseMaterial(initial,patch,side);
  for(const scale of [2,4,8]){
    const create=(_,w)=>new THREE.DataTexture(new Uint8Array(w*w*4),w,w);
    const prepare=data=>prepareLivePaintProxy(data,side,side/scale,['height','normal','emission'],create,()=>true,{colorMode:'native'});
    const maps=await prepare(initial),reference=await prepare(raw);
    assert.equal(patchLivePaintProxy(pixels,side,maps,window),true);
    for(const [key,map] of Object.entries(maps)){
      assert.ok(Buffer.from(map.image.data).equals(reference[key].image.data),key);
      assert.equal(map.updateRanges.length,4);
    }
  }
});

test('reversible changes swap only affected GPU rows and leave normal and scalar mips alone',async()=>{
  const {readMaterialPages,applySparseMaterial}=await import('../public/material-frame.mjs');
  const side=512,raw=new Uint8Array(side*side*15);
  const initial=await readMaterialPages(new Blob([raw]).stream(),side);
  const patch=new Uint8Array(27);
  patch.set(new TextEncoder().encode('AX01'));
  const view=new DataView(patch.buffer);
  view.setUint32(4,side,true);
  const id=71*side+35;
  view.setUint32(8,id,true);
  patch[12]=203;
  const update=applySparseMaterial(initial,patch,side,true);
  const create=(_,w)=>new THREE.DataTexture(new Uint8Array(w*w*4),w,w);
  const maps=await prepareLivePaintProxy(initial,side,128,['normal'],create,()=>true,{colorMode:'native'});
  for(const target of [203,0,203]){
    const frame=target?update.pixels:initial;
    assert.ok(patchLivePaintProxy(frame,side,maps,update.window));
    assert.equal(maps.color.image.data[id*4],target);
    assert.equal(maps.scalar.updateRanges.length,0);
    assert.equal(maps.normal.updateRanges.length,0);
  }
});

test('GLB texture transform order agrees with UV0 seeding across differently scaled axes',async()=>{
  const loader=createViewportModelLoader();
  const source=new THREE.Texture();
  loader.register(()=>({name:'testSource',loadTexture:async()=>source}));
  const ext='KHR_texture_transform';
  const {parser}=await loader.parseAsync({
    asset:{version:'2.0'},scenes:[{}],extensionsUsed:[ext],textures:[{source:0}],images:[{}],
    materials:[{pbrMetallicRoughness:{baseColorTexture:{index:0,extensions:{[ext]:{
      texCoord:1,offset:[.8,.3],scale:[.5,-.25],rotation:Math.PI/2
    }}}},normalTexture:{index:0}}]
  },'');
  const {map,normalMap}=await parser.getDependency('material',0);
  if(map.matrixAutoUpdate)map.updateMatrix();
  const sample=new THREE.Vector2(.2,.6).applyMatrix3(map.matrix);
  assert.ok(sample.distanceTo(new THREE.Vector2(.95,.4))<1e-10,JSON.stringify(sample.toArray()));
  assert.equal(map.channel,1);
  assert.equal(normalMap.channel,0);
  assert.deepEqual(normalMap.matrix.elements,[1,0,0,0,1,0,0,0,1]);
  assert.deepEqual(map.clone().matrix.elements,map.matrix.elements);
});

test('native color stays resident when promoting all linear and emission maps',()=>{
  const side=512,create=()=>({image:{width:side,data:new Uint8Array(side*side*4)},dispose(){}});
  const make=()=>updateLivePaintTextures(null,side,['normal','height','emission'],create).maps;
  for(const stride of [6,15]){
    const pixels=Uint8Array.from({length:side*side*stride},(_,i)=>(i*31+17)&255);
    const expected=make(),promoted=make();
    fillLivePaintTextures(pixels,side,expected);
    promoted.color.image.data.fill(73);
    fillLivePaintTextures(pixels,side,promoted,null,true);
    assert.ok(promoted.color.image.data.every(v=>v===73));
    for(const key of ['scalar','normal','detail','emission'])
      assert.deepEqual(promoted[key].image.data,expected[key].image.data,key);
    fillLivePaintTextures(pixels,side,promoted,new Uint8Array(side*side*4).fill(39),true);
    assert.deepEqual([...promoted.color.image.data.slice(0,4)],[39,39,39,255]);
  }
});
