import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {sameSurfaceMarkPixels,applySourceFactors,createUnlitMaterial,livePaintTextureSpaces,updateLivePaintTextures,fillLivePaintTextures,prepareLivePaintProxy} from '../public/viewport-materials.mjs';
import {createHash} from 'node:crypto';
import {createViewportModelLoader} from '../public/viewport-model-loader.mjs';
import {reduceMaterial} from '../public/uv-selection-geometry.mjs';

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
    const cancelled=await prepareLivePaintProxy(pixels,side,size,channels,create,()=>current,async()=>{current=false;});
    assert.equal(cancelled,null);
    assert.equal(disposed,5);disposed=0;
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
