import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import {paintToolsPath} from '../paint-tools.mjs';
import {writer,unpack,rows} from '../mesh-glb.mjs';
import {createTestRun} from './test-run-directory.mjs';

const sha=data=>createHash('sha256').update(data).digest('hex');

test('an override reads each receiving primitive’s own tile before splitting the render copy',async t=>{
  const exe=paintToolsPath();
  if(!existsSync(exe))return t.skip('请先构建 Rust 工作台工具');
  await using tmp=await createTestRun('view-layer-tiles-');
  const file=name=>path.join(tmp.path,name);
  const doc={asset:{version:'2.0'},scenes:[{nodes:[0]}],nodes:[{mesh:0}],materials:[{name:'Base'},{name:'Signal'}],
    buffers:[{}],bufferViews:[],accessors:[]};
  const writerGLB=writer(doc,Buffer.alloc(0));
  doc.meshes=[{primitives:[0,1,0].map((material,i)=>{
    const u=i===0?0:9;
    return {material,attributes:{
      POSITION:writerGLB.attribute([i,0,0,i+1,0,0,i,1,0],'VEC3',5126),
      TEXCOORD_0:writerGLB.attribute([u,0,u+1,0,u,1],'VEC2',5126)
    }};
  })}];
  const bytes=writerGLB.finish(),bake={files:{},activeChannels:[]};
  await writeFile(file('in.glb'),bytes);
  const request={model:{file:file('in.glb'),sha256:sha(bytes),uvSha256:''},revision:5,textureSize:512,
    material:'Base',bake,textureRoot:tmp.path,textureSetBakes:{Signal:{report:bake}},
    renderUdimTiles:true,renderMaterial:'Signal',
    textureLayout:{Signal:{tiles:[{number:1001,color:'#ff0000'},{number:1010,color:'#00ff00'}]},
      Base:{tiles:[{number:1001,color:'#0000ff'}]}}};
  const out=file('render.glb');
  const make=()=>execFileSync(exe,['export-baked-glb',file('input.json')],{stdio:'pipe'});
  for(const invalid of [{renderUdimTiles:false},{textureSetBakes:{}},{renderMaterial:'gone'}]){
    await writeFile(file('input.json'),JSON.stringify({...request,out,...invalid}));
    assert.throws(make,/视图层/);
    assert.equal(existsSync(out),false);
  }
  await writeFile(file('input.json'),JSON.stringify({...request,out}));
  make();
  const result=unpack(await readFile(out)),{materials,meshes,images,textures,bufferViews}=result.doc;
  const parts=meshes[0].primitives;
  assert.notEqual(parts[0].material,parts[1].material);
  assert.equal(parts[1].material,parts[2].material);
  for(const [i,part] of parts.entries()){
    assert.deepEqual(rows(result,part.attributes.TEXCOORD_0,'VEC2'),[[0,0],[1,0],[0,1]]);
    const material=materials[part.material];
    assert.equal(material.name,'Signal');
    const info=material.pbrMetallicRoughness.baseColorTexture;
    const view=bufferViews[images[textures[info.index].source].bufferView];
    const pixel=await sharp(result.bin.subarray(view.byteOffset,view.byteOffset+view.byteLength))
      .extract({left:0,top:0,width:1,height:1}).removeAlpha().raw().toBuffer();
    assert.deepEqual([...pixel],i?[0,255,0]:[255,0,0]);
  }
  assert.equal(sha(await readFile(file('in.glb'))),sha(bytes));
});

test('reject an edge through missing tile 2000 while accepting the rim and corner of 1999',async t=>{
  const exe=paintToolsPath();
  if(!existsSync(exe))return t.skip('请先构建 Rust 工作台工具');
  await using tmp=await createTestRun('udim-terminal-');
  const file=name=>path.join(tmp.path,name);
  const cases={
    last:[8.75,-98.75,9,-99,8.25,-98.875],
    tangent:[8.5,-98.5,9.5,-97.5,8.05,-97.6],
    crosses:[8.75,-98.75,9.75,-97.75,8.05,-97.6],
  };
  for(const [key,uv] of Object.entries(cases)){
    const doc={asset:{version:'2.0'},scenes:[{nodes:[0]}],nodes:[{mesh:0}],materials:[{name:'A'}],
      buffers:[{}],bufferViews:[],accessors:[]};
    const mesh=writer(doc,Buffer.alloc(0));
    doc.meshes=[{primitives:[{material:0,attributes:{
      POSITION:mesh.attribute([0,0,0,1,0,0,0,1,0],'VEC3',5126),
      TEXCOORD_0:mesh.attribute(uv,'VEC2',5126)
    }}]}];
    const bytes=mesh.finish();
    await writeFile(file('in.glb'),bytes);
    for(const separate of [false,true]){
      const out=file(key+separate+'.glb');
      await writeFile(file('config.json'),JSON.stringify({
        model:{file:file('in.glb'),sha256:sha(bytes),uvSha256:''},revision:1,out,textureSize:512,
        material:'A',bake:{files:{},activeChannels:[]},textureRoot:tmp.path,textureSetBakes:{},
        renderUdimTiles:separate,textureLayout:{A:{tiles:[{number:1999,color:'#204080'}]}}
      }));
      const run=()=>execFileSync(exe,['export-baked-glb',file('config.json')],{stdio:'pipe'});
      if(key==='crosses'){
        assert.throws(run,/1999/);
        assert.equal(existsSync(out),false);
      }else{
        run();
        const copy=unpack(await readFile(out));
        const mapped=rows(copy,copy.doc.meshes[0].primitives[0].attributes.TEXCOORD_0,'VEC2');
        assert.ok(mapped.flat().every(n=>n>=0&&n<=1));
        if(key==='last')assert.deepEqual(mapped[1],[1,0]);
      }
    }
  }
});

test('stream UDIM bands without leaking embedded alpha, reusing the previous band, or leaving a partial GLB',async t=>{
  const exe=paintToolsPath();
  if(!existsSync(exe))return t.skip('请先构建 Rust 工作台工具');
  await using tmp=await createTestRun('udim-bands-');
  const file=name=>path.join(tmp.path,name);
  const doc={asset:{version:'2.0'},scenes:[{nodes:[0]}],nodes:[{mesh:0}],materials:[{name:'A'}],
    buffers:[{}],bufferViews:[],accessors:[]};
  const mesh=writer(doc,Buffer.alloc(0));
  doc.meshes=[{primitives:[0,1].map(v=>({material:0,attributes:{
    POSITION:mesh.attribute([0,v,0,1,v,0,0,v+1,0],'VEC3',5126),
    TEXCOORD_0:mesh.attribute([0,-v,1,-v,0,1-v],'VEC2',5126)
  }}))}];
  const bytes=mesh.finish(),out=file('out.glb');
  const raw=Buffer.alloc(256*256*4);
  for(let i=0;i<raw.length;i+=4)raw.set([(i/4)%256,Math.floor(i/1024),220,8],i);
  const png=await sharp(raw,{raw:{width:256,height:256,channels:4}}).png().toBuffer();
  await writeFile(file('map.png'),png);
  await writeFile(file('in.glb'),bytes);
  const first={number:1001,color:'#ff2020',maps:{alpha:{color:'#600000'}}};
  const config={model:{file:file('in.glb'),sha256:sha(bytes),uvSha256:''},revision:1,out,textureSize:512,
    material:'A',bake:{files:{},activeChannels:[]},textureRoot:tmp.path,textureSetBakes:{},
    assetFiles:{assetRoot:tmp.path,assets:{[sha(png)]:{file:'map.png'}}},
    textureLayout:{A:{tiles:[first,{number:1011,asset:sha(png)}]}}};
  const run=()=>execFileSync(exe,['export-baked-glb',file('config.json')],{stdio:'pipe'});
  await writeFile(file('config.json'),JSON.stringify(config));
  run();
  const result=unpack(await readFile(out));
  const {materials,bufferViews,images,textures}=result.doc;
  const map=materials[0].pbrMetallicRoughness.baseColorTexture;
  const view=bufferViews[images[textures[map.index].source].bufferView];
  const data=await sharp(result.bin.subarray(view.byteOffset,view.byteOffset+view.byteLength)).raw().toBuffer();
  const expected=Buffer.alloc(2*raw.length);
  raw.copy(expected);
  for(let i=3;i<raw.length;i+=4)expected[i]=255;
  expected.fill(Buffer.from([255,32,32,96]),raw.length);
  assert.equal(sha(data),sha(expected));
  config.out=file('broken.glb');
  first.color='invalid';
  await writeFile(file('config.json'),JSON.stringify(config));
  assert.throws(run,/瓦片颜色无效/);
  assert.equal(existsSync(config.out),false);
});

test('compact disconnected UVs inside one accessor only when every indexed triangle stays local',async t=>{
  const exe=paintToolsPath();
  if(!existsSync(exe))return t.skip('请先构建 Rust 工作台工具');
  await using tmp=await createTestRun('udim-islands-');
  const file=name=>path.join(tmp.path,name);
  for(const mode of ['unindexed','indexed','shared','crossing','shared-edge']){
    const doc={asset:{version:'2.0'},scenes:[{nodes:[0]}],nodes:[{mesh:0}],materials:[{name:'A'}],
      buffers:[{}],bufferViews:[],accessors:[]};
    const mesh=writer(doc,Buffer.alloc(0));
    const attributes={POSITION:mesh.attribute([0,0,0,1,0,0,0,1,0,5,0,0,6,0,0,5,1,0],'VEC3',5126),
      TEXCOORD_0:mesh.attribute([0,0,1,0,0,1,5,0,6,0,5,1],'VEC2',5126)};
    const indexed=ids=>({material:0,attributes,indices:mesh.attribute(ids,'SCALAR',5123)});
    const primitives={
      unindexed:()=>[{material:0,attributes}],
      indexed:()=>[indexed([0,1,2,3,4,5])],
      shared:()=>[indexed([0,1,2]),indexed([3,4,5])],
      crossing:()=>[indexed([0,1,2]),indexed([1,4,5])],
      'shared-edge':()=>{
        attributes.TEXCOORD_0=mesh.attribute([0,0,1,0,0,1,2,0,2,1,5,1],'VEC2',5126);
        return [indexed([0,1,2,1,3,4])];
      }
    }[mode]();
    doc.meshes=[{primitives}];
    const bytes=mesh.finish(),out=file(mode+'.glb');
    await writeFile(file('in.glb'),bytes);
    await writeFile(file('config.json'),JSON.stringify({
      model:{file:file('in.glb'),sha256:sha(bytes),uvSha256:''},revision:1,out,textureSize:512,
      material:'A',bake:{files:{},activeChannels:[]},textureRoot:tmp.path,textureSetBakes:{},
      textureLayout:{A:{tiles:[{number:1001,color:'#ff0000'},{number:1006,color:'#0000ff'}]}}
    }));
    execFileSync(exe,['export-baked-glb',file('config.json')]);
    const result=unpack(await readFile(out)),pieces=result.doc.meshes[0].primitives;
    assert.deepEqual(pieces.map(p=>p.indices),primitives.map(p=>p.indices));
    assert.ok(pieces.every(p=>p.attributes.TEXCOORD_0===pieces[0].attributes.TEXCOORD_0));
    const uv=rows(result,pieces[0].attributes.TEXCOORD_0,'VEC2');
    if(mode==='crossing'||mode==='shared-edge'){
      assert.ok(Math.abs(uv[1][0]-1/6)<1e-6,mode);
    }else{
      assert.deepEqual(uv,[[0,0],[.5,0],[0,1],[.5,0],[1,0],[.5,1]],mode);
    }
  }
});

test('sparse UDIMs preserve linear detail, local UVs and material bindings through native bake delivery',async t=>{
  const exe=paintToolsPath();
  if(!existsSync(exe))return t.skip('请先构建 Rust 工作台工具');
  await using tmp=await createTestRun('udim-delivery-');
  const file=name=>path.join(tmp.path,name);
  const doc={asset:{version:'2.0'},scenes:[{nodes:[0]}],nodes:[{mesh:0}],materials:[{name:'A'}],
    buffers:[{}],bufferViews:[],accessors:[]};
  const mesh=writer(doc,Buffer.alloc(0));
  doc.meshes=[{primitives:[0,9].map(u=>({material:0,attributes:{
    POSITION:mesh.attribute([u,0,0,u+1,0,0,u,1,0],'VEC3',5126),
    TEXCOORD_0:mesh.attribute([u,-50,u+1,-50,u,-49],'VEC2',5126)
  }}))}];
  const bytes=mesh.finish();
  await writeFile(file('in.glb'),bytes);
  const pattern=Buffer.alloc(512*512*3);
  for(let i=3;i<pattern.length;i+=6)pattern.fill(255,i,i+3);
  const png=await sharp(pattern,{raw:{width:512,height:512,channels:3}}).png().toBuffer();
  await writeFile(file('stripe.png'),png);
  for(const separate of [false,true]){
    const out=file(separate?'trace.glb':'export.glb');
    await writeFile(file('config.json'),JSON.stringify({
      model:{file:file('in.glb'),sha256:sha(bytes),uvSha256:''},revision:1,out,textureSize:512,
      material:'A',bake:{files:{},activeChannels:[]},textureRoot:tmp.path,textureSetBakes:{},
      assetFiles:{assetRoot:tmp.path,assets:{[sha(png)]:{file:'stripe.png'}}},
      textureLayout:{A:{tiles:[{number:1501,color:'#ff0000'},{number:1510,asset:sha(png)}]}},
      ...(separate&&{renderUdimTiles:true})
    }));
    execFileSync(exe,['export-baked-glb',file('config.json')]);
    const result=unpack(await readFile(out));
    const {materials,meshes,bufferViews,images,textures}=result.doc;
    assert.equal(materials.length,separate?2:1);
    const [first,last]=meshes[0].primitives;
    assert.equal(first.material,0);
    assert.equal(last.material,separate?1:0);
    assert.deepEqual(rows(result,last.attributes.TEXCOORD_0,'VEC2'),[[separate?0:.5,0],[1,0],[separate?0:.5,1]]);
    const map=materials[last.material].pbrMetallicRoughness.baseColorTexture;
    const view=bufferViews[images[textures[map.index].source].bufferView];
    const {data,info}=await sharp(result.bin.subarray(view.byteOffset,view.byteOffset+view.byteLength))
      .removeAlpha().raw().toBuffer({resolveWithObject:true});
    assert.deepEqual([info.width,info.height],[512,separate?512:256]);
    if(separate)assert.equal(sha(data),sha(pattern));
    else {
      assert.deepEqual([...data.subarray(0,3)],[255,0,0]);
      assert.deepEqual([...data.subarray(-3)],[188,188,188]);
    }
  }
  assert.equal(sha(await readFile(file('in.glb'))),sha(bytes));
});
