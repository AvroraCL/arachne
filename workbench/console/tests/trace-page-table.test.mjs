import assert from 'node:assert/strict';
import test from 'node:test';
import * as T from 'three';
import {PhysicalPathTracingMaterial} from 'three-gpu-pathtracer';
import {tracePages,traceTileCache} from '../public/trace-tiles.mjs';
import {tracePageTable} from '../public/trace-page-table.mjs';

test('disconnected UDIM islands and multiple channels share one overview and retain each fallback transform',()=>{
  const source=new T.MeshStandardMaterial({color:0x808080,roughness:.5});
  const base=new T.Texture();
  base.offset.set(.375,.125);
  source.map=base;
  const overview=new T.Texture(),pages=[{number:1001,channel:'color'},{number:1999,channel:'roughness'},
    {number:1999,channel:'color'},{number:1012,channel:'color',index:0}];
  tracePages(source,{atlas:overview,pages,cols:2,tiles:pages});
  const geo=new T.PlaneGeometry(),other=new T.PlaneGeometry();
  const uv=other.attributes.uv;
  for(let i=0;i<uv.count;i++)uv.setXY(i,8+uv.getX(i),uv.getY(i)-99);
  const cache=traceTileCache(),shader=new PhysicalPathTracingMaterial(),table=tracePageTable(shader);
  try{
    const m=cache.resolve(source,geo);
    assert.equal(cache.resolve(source,other),m);
    assert.notEqual(m,source);
    assert.equal(m.roughness,1);
    assert.equal(source.roughness,.5);
    assert.equal(source.map,base);
    const packed=table.expand([m.map,m.roughnessMap]);
    assert.deepEqual(packed.textures,[base,m.roughnessMap,overview]);
    const plan={atlas:[1024,1024],layers:[[1,1],[1,1],[511,511]],offsets:[[0,0,0],[1,0,0],[31,33,2]]};
    const rects=new Int32Array(8);
    packed.bind(plan,rects);
    assert.equal(shader.defines.ARACHNE_UDIM_PAGES,1);
    assert.deepEqual([rects[0],rects[4]],[9*1024,18*1024]);
    const {data,width,height}=shader.uniforms.arachneUdimPages.value.image;
    const read=(row,index)=>[...data.subarray(4*(row*width+index),4*(row*width+index+1))];
    assert.equal(height,2);
    assert.deepEqual(read(0,0),[4127,2081,256,-256]);
    assert.deepEqual(read(0,11),read(0,0));
    assert.deepEqual(read(1,0),[0,0,0,0]);
    assert.deepEqual(read(0,998),[4127,2337,256,-255]);
    assert.deepEqual(read(1,998),[4383,2081,255,256]);
    assert.deepEqual(read(1,999),[.5,.5,.5,1]);
    assert.deepEqual(read(0,1000),[1,0,.375,0]);
    assert.deepEqual(read(0,1001).map(x=>x+0),[0,1,.125,0]);
    assert.ok(Math.abs(read(0,999)[0]-source.color.r)<1e-6);
    base.offset.x=.125;
    assert.notEqual(cache.resolve(source,other),m);
    tracePages(source,null);
    assert.equal(cache.resolve(source,other),source);
    assert.equal(table.expand([base]),null);
    assert.equal(shader.defines.ARACHNE_UDIM_PAGES,undefined);
    assert.equal(shader.uniforms.arachneUdimPages,undefined);
  }finally{
    cache.prune(true);table.dispose();shader.dispose();geo.dispose();other.dispose();
    source.dispose();base.dispose();overview.dispose();
  }
});

test('a painted AO tile is a linear red channel with a white fallback and a revision-aware proxy',()=>{
  const source=new T.MeshStandardMaterial(),overview=new T.Texture();
  const pages=[{number:1002,channel:'ao'}];
  tracePages(source,{atlas:overview,pages,cols:1,tiles:pages});
  const cache=traceTileCache(),shader=new PhysicalPathTracingMaterial(),table=tracePageTable(shader);
  const geo=new T.PlaneGeometry();
  try{
    const active=cache.resolve(source,geo);
    assert.deepEqual([...active.aoMap.image.data],[255,255,255,255]);
    const packed=table.expand([active.aoMap]);
    assert.deepEqual(packed.textures,[active.aoMap,overview]);
    const rects=new Int32Array(4);
    packed.bind({atlas:[64,64],layers:[[1,1],[8,8]],offsets:[[0,0,0],[8,0,0]]},rects);
    const row=shader.uniforms.arachneUdimPages.value.image.data;
    assert.deepEqual([...row.slice(4,8)],[264,0,8,8]);
    source.aoMapIntensity=.5;
    assert.notEqual(cache.resolve(source,geo),active);
  }finally{
    cache.prune(true);table.dispose();shader.dispose();geo.dispose();
    source.dispose();overview.dispose();
  }
});

test('AO pages override the shared strength in the raster and tracing adapters',async()=>{
  const {pageBindings}=await import('../public/texture-page-bindings.mjs');
  const {renderTextureShader}=await import('../public/uv-selection-geometry.mjs');
  const shared=new T.Texture(),sheet=new T.Texture();
  const material=new T.MeshStandardMaterial({aoMap:shared,aoMapIntensity:.5});
  const pages=[{number:1002,channel:'ao',index:0}];
  pageBindings()(material,{atlas:sheet,cols:1,cell:8,pages,tiles:pages});
  const geo=new T.PlaneGeometry(),shader=new PhysicalPathTracingMaterial();
  const cache=traceTileCache(),table=tracePageTable(shader);
  try{
    const raster={fragmentShader:T.ShaderLib.standard.fragmentShader,vertexShader:T.ShaderLib.standard.vertexShader,uniforms:{}};
    material.onBeforeCompile(raster);
    assert.doesNotMatch(raster.fragmentShader,/#include <aomap_fragment>/);
    assert.match(raster.fragmentShader,/ambientOcclusion=udimFetch\(cell_ao,localUV\).r/);
    assert.equal(raster.fragmentShader.match(/reflectedLight\.indirectDiffuse \*= ambientOcclusion/g).length,1);
    assert.match(raster.fragmentShader,/computeSpecularOcclusion/);
    const active=cache.resolve(material,geo);
    assert.equal(active.aoMapIntensity,1);
    assert.equal(material.aoMapIntensity,.5);
    const packed=table.expand([active.aoMap]);
    assert.deepEqual(packed.textures,[shared,sheet]);
    packed.bind({atlas:[64,64],layers:[[1,1],[8,8]],offsets:[[0,0,0],[8,0,0]]},new Int32Array(4));
    const row=shader.uniforms.arachneUdimPages.value.image.data;
    assert.deepEqual([...row.slice(4*999,4*1000)],[.5,1,1,-1]);
    for(const sequence of [false,true]){
      const src=renderTextureShader(shader.fragmentShader,2,sequence);
      assert.match(src,/mix\(1\., sampleValue.r, factor.r\)/);
    }
  }finally{
    cache.prune(true);table.dispose();geo.dispose();shader.dispose();
    material.dispose();shared.dispose();sheet.dispose();
  }
});

test('normal overrides use the unperturbed surface and only fallback samples carry authored scale',async()=>{
  const {pageBindings}=await import('../public/texture-page-bindings.mjs');
  const {renderTextureShader}=await import('../public/uv-selection-geometry.mjs');
  const shared=new T.Texture(),sheet=new T.Texture();
  const material=new T.MeshStandardMaterial({normalMap:shared,normalScale:new T.Vector2(.5,-.5)});
  const pages=[{number:1002,channel:'normal',index:0}];
  pageBindings()(material,{atlas:sheet,cols:1,cell:8,pages,tiles:pages});
  const geo=new T.PlaneGeometry(),shader=new PhysicalPathTracingMaterial();
  const cache=traceTileCache(),table=tracePageTable(shader);
  try{
    const raster={fragmentShader:T.ShaderLib.standard.fragmentShader,vertexShader:T.ShaderLib.standard.vertexShader,uniforms:{}};
    material.onBeforeCompile(raster);
    assert.match(raster.fragmentShader,/cell_normal>=0\.\?nonPerturbedNormal:normal/);
    const active=cache.resolve(material,geo);
    assert.deepEqual(active.normalScale.toArray(),[1,1]);
    assert.deepEqual(material.normalScale.toArray(),[.5,-.5]);
    const packed=table.expand([active.normalMap]);
    packed.bind({atlas:[64,64],layers:[[1,1],[8,8]],offsets:[[0,0,0],[8,0,0]]},new Int32Array(4));
    const row=shader.uniforms.arachneUdimPages.value.image.data;
    assert.deepEqual([...row.slice(4*999,4*1000)],[.5,-.5,1,-2]);
    const src=renderTextureShader(shader.fragmentShader,2,true);
    assert.match(src,/sampleValue.xy - 0\.5\) \* factor.xy/);
  }finally{
    cache.prune(true);table.dispose();geo.dispose();shader.dispose();
    material.dispose();shared.dispose();sheet.dispose();
  }
});

test('independent opacity replaces only coverage and keeps color-page alpha and solo dimming',async()=>{
  const {pageBindings}=await import('../public/texture-page-bindings.mjs');
  const shared=new T.Texture(),sheet=new T.Texture(),mask=new T.Texture();
  const material=new T.MeshStandardMaterial({map:shared,alphaMap:mask,opacity:.25,alphaTest:.5,vertexColors:true});
  const pages=[{number:1002,channel:'alpha',index:0},{number:1001,channel:'color',index:1}];
  const bind=pageBindings(),page={atlas:sheet,cols:2,cell:8,pages,tiles:pages};
  const geo=new T.PlaneGeometry(),shader=new PhysicalPathTracingMaterial();
  const cache=traceTileCache(),table=tracePageTable(shader);
  try{
    bind(material,page);
    const raster={fragmentShader:T.ShaderLib.standard.fragmentShader,vertexShader:T.ShaderLib.standard.vertexShader,uniforms:{}};
    material.onBeforeCompile(raster);
    assert.match(raster.fragmentShader,/diffuseColor.a=pageOpacity;/);
    assert.match(raster.fragmentShader,/diffuseColor.a\*=vColor.a;/);
    const original=cache.resolve(material,geo);
    assert.equal(raster.uniforms.pageOpacity.value,1);
    bind(material,page,'',.125);
    assert.equal(raster.uniforms.pageOpacity.value,.125);
    const active=cache.resolve(material,geo);
    assert.notEqual(active,original);
    assert.equal(active.opacity,.25);
    assert.equal(active.alphaTest,.5);
    assert.equal(active.transparent,false);
    const packed=table.expand([active.map,active.alphaMap]);
    assert.deepEqual(packed.textures,[shared,mask,sheet]);
    packed.bind({atlas:[64,64],layers:[[1,1],[1,1],[16,16]],offsets:[[0,0,0],[1,0,0],[8,0,0]]},new Int32Array(8));
    const {width,data}=shader.uniforms.arachneUdimPages.value.image;
    assert.deepEqual([...data.slice(4*999,4*1000)],[1,1,1,-4]);
    assert.deepEqual([...data.slice(4*(width+999),4*(width+1000))],[.125,1,1,-3]);
    bind(material,page,'',.125,true);
    assert.equal(raster.uniforms.pageOpaque.value,true);
    const opaque=cache.resolve(material,geo);
    assert.notEqual(opaque,active);
    table.expand([opaque.map,opaque.alphaMap]).bind(
      {atlas:[64,64],layers:[[1,1],[1,1],[16,16]],offsets:[[0,0,0],[1,0,0],[8,0,0]]},new Int32Array(8));
    assert.deepEqual([...data.slice(4*(width+999),4*(width+1000))],[.125,0,1,-3]);
  }finally{
    cache.prune(true);table.dispose();geo.dispose();shader.dispose();
    material.dispose();shared.dispose();mask.dispose();sheet.dispose();
  }
});

test('height pages reuse the normal proxy, retaining per-cell bounds and untouched fallback scales',()=>{
  const sheet=new T.Texture(),map=new T.Texture(),shader=new PhysicalPathTracingMaterial();
  const material=new T.MeshStandardMaterial({normalMap:map,normalScale:new T.Vector2(.5,-.5)});
  const cache=traceTileCache(),table=tracePageTable(shader),geo=new T.PlaneGeometry();
  try{
    const height={number:1999,channel:'height',index:3};
    const normal={number:1999,channel:'normal',index:1};
    for(const pages of [[height],[normal,height],[height,normal],[normal]]){
      tracePages(material,{atlas:sheet,cols:2,cell:8,pages,tiles:pages});
      const active=cache.resolve(material,geo);
      assert.notEqual(active.normalMap,map);
      const packed=table.expand([active.normalMap]);
      assert.deepEqual(packed.textures,[map,sheet]);
      packed.bind({atlas:[64,64],layers:[[1,1],[15,16]],offsets:[[0,0,0],[8,0,0]]},new Int32Array(4));
      const image=shader.uniforms.arachneUdimPages.value.image;
      const read=(row,cell)=>[...image.data.slice((row*image.width+cell)*4,(row*image.width+cell+1)*4)];
      assert.equal(image.height,pages.includes(height)?2:1);
      assert.deepEqual(read(0,999),[.5,-.5,image.height,-2]);
      assert.deepEqual(read(0,998),pages.includes(normal)?[272,0,7,8]:[0,0,0,0]);
      if(pages.includes(height)){
        assert.deepEqual(read(1,998),[272,8,7,8]);
        assert.deepEqual(read(1,0),[0,0,0,0]);
      }
    }
  }finally{
    cache.prune(true);table.dispose();geo.dispose();shader.dispose();material.dispose();map.dispose();sheet.dispose();
  }
});
