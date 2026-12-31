import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {spawnViewportWorker,stopOwnedWorker} from '../owned-worker.mjs';
import {readPreviewReplies} from '../paint-live-reply.mjs';
import {paintToolsPath} from '../paint-tools.mjs';

const tools=paintToolsPath();
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const f32=values=>{
  const bytes=Buffer.alloc(values.length*4);
  values.forEach((value,i)=>bytes.writeFloatLE(value,i*4));
  return bytes;
};
const packed=(bytes,padding=0)=>Buffer.concat([bytes,Buffer.alloc((4-bytes.length%4)%4,padding)]);
const onePixelPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ZHymNwAAAABJRU5ErkJggg==','base64');

test('Rust demo generation preserves the shipped source and model binding without Python', {
  skip:fs.existsSync(tools)?false:'build the Rust workbench tools for demo generation'
},t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-demo-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const input=path.join(temp,'原始示例.glb'),out=path.join(temp,'登记'),config=path.join(temp,'登记.json');
  const env={...process.env,ARACHNE_PYTHON:path.join(temp,'missing-python')};
  const run=(...args)=>{
    const result=spawnSync(tools,args,{encoding:'utf8',env});
    assert.ifError(result.error);
    assert.equal(result.status,0,result.stderr);
  };
  run('demo-glb',input);
  assert.equal(sha(fs.readFileSync(input)),'738a8fb85bdaa7ccba4417af322cb0f51be5279ebd1a5c679d03bb93e2fa4fb9');
  fs.mkdirSync(out);
  fs.writeFileSync(config,JSON.stringify({input,out}));
  run('glb-register',config);
  const registered=fs.readFileSync(path.join(out,'model.glb'));
  assert.equal(sha(registered),'dec557d75b8f18854a8aafc3a0fb1f8c6c28a38022a62a066dba5a93c8225b67');
  const metadata=JSON.parse(fs.readFileSync(path.join(out,'metadata.json'),'utf8'));
  assert.equal(metadata.uv_before,'667fa47e1062a174659ea7cbdfc9aa4bf94301d38c8fce2dd356424e1aafec91');
  assert.equal(metadata.uv_after,metadata.uv_before);
  assert.deepEqual(metadata.base,{color:'#464f5e',metallic:0,roughness:.46});
});

test('native viewport topology publishes only the verified GLB and records a worker failure', {
  skip:fs.existsSync(tools)?false:'build the Rust workbench tools for viewport topology'
},async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-topology-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const baseline=path.join(temp,'示例.glb');
  const generated=spawnSync(tools,['demo-glb',baseline],{encoding:'utf8'});
  assert.ifError(generated.error);
  assert.equal(generated.status,0,generated.stderr);
  const out=path.join(temp,'原拓扑','topology.json'),log=path.join(temp,'原拓扑','topology.log');
  const digest=sha(fs.readFileSync(baseline));
  async function build(modelSha256){
    const worker=spawnViewportWorker(log,{baseline,modelSha256,out});
    try{return (await once(worker,'close',{signal:AbortSignal.timeout(10_000)}))[0];}
    finally{stopOwnedWorker(worker);}
  }
  assert.equal(await build('0'.repeat(64)),1);
  assert.match(fs.readFileSync(log,'utf8'),/登记 GLB 指纹变化/);
  assert.equal(fs.existsSync(out),false);
  assert.equal(await build(digest),0);
  const topology=JSON.parse(fs.readFileSync(out,'utf8'));
  assert.equal(topology.modelSha256,digest);
  assert.ok(Object.values(topology.primitives).every(part=>part.vertices.length>0));
  assert.ok(Object.keys(topology.primitives).length>0);
  assert.equal(fs.readFileSync(log,'utf8'),'');

  const original=fs.readFileSync(baseline),jsonEnd=20+original.readUInt32LE(12);
  const description=JSON.parse(original.subarray(20,jsonEnd));
  const geometry=original.subarray(jsonEnd+8);
  const image=onePixelPng;
  const view=description.bufferViews.push({buffer:0,byteOffset:geometry.length,byteLength:image.length})-1;
  description.images=[{bufferView:view,mimeType:'image/png'}];
  const binary=Buffer.concat([geometry,packed(image)]);
  description.buffers[0].byteLength=binary.length;
  const json=packed(Buffer.from(JSON.stringify(description)),32);
  const header=Buffer.from(original.subarray(0,20)),binHeader=Buffer.from(original.subarray(jsonEnd,jsonEnd+8));
  header.writeUInt32LE(28+json.length+binary.length,8);
  header.writeUInt32LE(json.length,12);
  binHeader.writeUInt32LE(binary.length);
  const textured=Buffer.concat([header,json,binHeader,binary]),texturedDigest=sha(textured);
  fs.writeFileSync(baseline,textured);
  assert.equal(await build(texturedDigest),0);
  const published=fs.readFileSync(out);
  assert.deepEqual(JSON.parse(published),{...topology,modelSha256:texturedDigest});
  textured[28+json.length+geometry.length+image.length-1]^=1;
  fs.writeFileSync(baseline,textured);
  assert.equal(await build(texturedDigest),1);
  assert.match(fs.readFileSync(log,'utf8'),/登记 GLB 指纹变化/);
  assert.deepEqual(fs.readFileSync(out),published);
});

test('Rust primitives preserve shipped GLB bytes and all template registrations', {
  skip:fs.existsSync(tools)?false:'build the Rust workbench tools for primitive generation'
},t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-primitives-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const templates=[
    ['plane','平面','0d93922c6cc36d48b1c6648ff65e17f1ab8eb0a01acb7406b41fae5561caf863'],
    ['cube','立方体','10f9270977e517b7959d894c63c5fb43c239353f5ab8c69d921e86bd656e7ead'],
    ['sphere','UV 球体','fd50e894e426d72f51e4266bb193d05525cdb0993d47131b12e523cc01985772'],
    ['cylinder','圆柱体','438b111d9282e8cc18be2d391a7e11e4403e3819cd99c3aaeabc67653e1bc1e2']
  ];
  for(const [kind,name,expected] of templates){
    const generated=spawnSync(tools,['primitive-glb',kind,name]);
    assert.ifError(generated.error);
    assert.equal(generated.status,0,String(generated.stderr));
    assert.equal(sha(generated.stdout),expected,kind);
    const input=path.join(temp,kind+'.glb'),out=path.join(temp,kind),config=out+'.json';
    fs.writeFileSync(input,generated.stdout);
    fs.mkdirSync(out);
    fs.writeFileSync(config,JSON.stringify({input,out}));
    const result=spawnSync(tools,['glb-register',config],{encoding:'utf8'});
    assert.ifError(result.error);
    assert.equal(result.status,0,result.stderr);
    const metadata=JSON.parse(fs.readFileSync(path.join(out,'metadata.json'),'utf8'));
    assert.equal(metadata.input_sha256,expected,kind);
    assert.equal(metadata.uv_after,metadata.uv_before,kind);
  }
});

test('native GLB registration preserves embedded data, selects drawable UVs and checks update history',{
  skip:fs.existsSync(tools)?false:'build the Rust workbench tools for model registration'
},t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-native-glb-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const make=(name,{x=1,v=1,image}={})=>{
    const positions=f32([0,0,0,x,0,0,0,0,1,400,400,400]);
    const uv=f32([0,0,1,0,0,v,.5,.5]);
    const indices=Buffer.from([0,0,1,0,2,0]);
    const geometry=packed(Buffer.concat([positions,uv,indices]));
    const bytes=image?Buffer.concat([geometry,packed(image)]):geometry;
    let nested='自定义资料';
    for(let level=0;level<160;level++)nested=[nested];
    const scene={
      asset:{version:'2.0',extras:{nested}},
      scenes:[{nodes:[0]}],
      nodes:[{name:'__proto__',mesh:0,translation:[1,2,3]},{name:'物体 1'}],
      meshes:[{primitives:[{attributes:{POSITION:0,TEXCOORD_0:1},indices:2}]}],
      materials:[{name:'材质 2',extras:{note:'保留'}}],
      buffers:[{byteLength:positions.length+uv.length+indices.length}],
      bufferViews:[{buffer:0,byteLength:positions.length},{buffer:0,byteOffset:positions.length,byteLength:uv.length},
        {buffer:0,byteOffset:positions.length+uv.length,byteLength:indices.length}],
      accessors:[{type:'VEC3',componentType:5126,bufferView:0,count:4},
        {type:'VEC2',componentType:5126,bufferView:1,count:4},{type:'SCALAR',componentType:5123,bufferView:2,count:3}]
    };
    if(image){
      const view=scene.bufferViews.push({buffer:0,byteOffset:geometry.length,byteLength:image.length})-1;
      scene.images=[{bufferView:view,mimeType:'image/png'}];
      scene.buffers[0].byteLength=bytes.length;
    }
    const json=packed(Buffer.from(JSON.stringify(scene)),32);
    const header=Buffer.alloc(20);header.write('glTF');header.writeUInt32LE(2,4);
    header.writeUInt32LE(header.length+json.length+8+bytes.length,8);
    header.writeUInt32LE(json.length,12);header.write('JSON',16);
    const binHeader=Buffer.alloc(8);binHeader.writeUInt32LE(bytes.length,0);binHeader.write('BIN\0',4);
    const file=path.join(temp,name+'.glb');fs.writeFileSync(file,Buffer.concat([header,json,binHeader,bytes]));
    return {file,bytes,scene,uv};
  };
  const register=(source,folder,options={})=>{
    const out=path.join(temp,folder),config=out+'.json';
    fs.mkdirSync(out);
    fs.writeFileSync(config,JSON.stringify({input:source.file,out,...options}));
    const command=spawnSync(tools,['glb-register',config],{encoding:'utf8',
      env:{...process.env,ARACHNE_PYTHON:path.join(temp,'missing-python')}});
    assert.ifError(command.error);
    return {out,...command};
  };
  const json=(out,name)=>JSON.parse(fs.readFileSync(path.join(out,name+'.json'),'utf8'));
  function describe(input,folder=input){
    const result=spawnSync(tools,['describe-glb-registration',folder,input],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  }
  const source=make('原始模型',{image:onePixelPng});
  const first=register(source,'首次登记',{material:'default'});
  assert.equal(first.status,0,first.stderr);
  const baseline=path.join(first.out,'model.glb'),registered=fs.readFileSync(baseline);
  const jsonEnd=20+registered.readUInt32LE(12);
  const scene=JSON.parse(registered.subarray(20,jsonEnd));
  assert.deepEqual(registered.subarray(jsonEnd+8),source.bytes);
  assert.deepEqual(scene.asset,source.scene.asset);
  assert.deepEqual(scene.nodes.map(node=>node.name),['物体 1','物体 1 (2)']);
  assert.deepEqual(scene.materials.map(material=>material.extras.sourceMaterial),['材质 2','材质 2 (2)']);
  assert.equal(scene.materials[0].extras.note,'保留');
  assert.equal(scene.meshes[0].primitives[0].material,1);
  const meta=json(first.out,'metadata'),topology=json(first.out,'topology');
  assert.equal(meta.source_sha256,sha(registered));
  assert.equal(meta.input_sha256,sha(fs.readFileSync(source.file)));
  assert.equal(meta.material,'材质 2 (2)');
  const uvBytes=Buffer.alloc(16);[0,0,1,2].forEach((id,i)=>uvBytes.writeUInt32LE(id,i*4));
  assert.equal(meta.uv_before,sha(Buffer.concat([uvBytes,source.uv])));
  assert.deepEqual(topology,{modelSha256:meta.source_sha256,primitives:{'0:0':{vertices:[0,1,2,3],polygons:[0]}}});
  assert.deepEqual(json(first.out,'registration').cameras.center,[1.5,-3.5,2]);

  const options={previousModel:baseline,targetMaterial:meta.material};
  const updated=make('移动一个顶点',{x:2});
  const core=['model.glb','base.png','metadata.json','registration.json'];
  const parentFile=name=>path.join(first.out,name);
  const historyFingerprints=Object.fromEntries(core.map(name=>[parentFile(name),sha(fs.readFileSync(parentFile(name)))]));
  const retention={oldSha:meta.source_sha256,baseImage:parentFile('base.png'),files:historyFingerprints,
    surfaces:[['original',null],['edited',meta.source_sha256]]};
  const allowed=register(updated,'允许更新',{...options,retention,
    positionReplay:[{type:'vertexPositions',targets:[{mesh:0,vertices:[0],positions:[.25,0,0]}]}]});
  assert.equal(allowed.status,0,allowed.stderr);
  assert.equal(json(allowed.out,'metadata').uv_before,meta.uv_before);
  assert.deepEqual(json(allowed.out,'metadata').history,[meta.source_sha256]);
  for(const name of core){
    const file=path.join(allowed.out,'history',meta.source_sha256,name);
    assert.equal(sha(fs.readFileSync(file)),historyFingerprints[parentFile(name)]);
  }
  assert.equal(sha(fs.readFileSync(path.join(allowed.out,'base.png'))),historyFingerprints[parentFile('base.png')]);
  assert.deepEqual(json(allowed.out,'registration').cameras.center,[2,-3.5,2]);
  const final=path.join(temp,'发布目录'),description=describe(allowed.out,final);
  const historical=path.join('history',meta.source_sha256,'model.glb');
  assert.equal(description.source.reviewSource,path.join(final,'model.glb'));
  assert.equal(description.source.files[path.join(final,historical)],meta.source_sha256);
  assert.deepEqual(Object.keys(description.source.files),
    [...core,...core.map(name=>path.join('history',meta.source_sha256,name))].map(name=>path.join(final,name)));
  fs.appendFileSync(path.join(allowed.out,historical),'altered');
  assert.match(describe(allowed.out,final).error,/指纹不一致/);
  assert.equal(describe(path.join(temp,'不存在')).code,'ENOENT');
  const corrupt=register(updated,'拒绝损坏历史',{...options,retention:{
    ...retention,files:{...historyFingerprints,[parentFile('registration.json')]:'0'.repeat(64)}
  }});
  assert.notEqual(corrupt.status,0);
  assert.match(corrupt.stderr,/历史投影模型的登记文件已改变/);
  assert.equal(fs.existsSync(path.join(corrupt.out,'metadata.json')),false);
  const conflicted=register(updated,'冲突更新',{...options,
    positionReplay:[{type:'vertexPositions',targets:[{mesh:0,vertices:[1],positions:[.25,0,0]}]}]});
  assert.notEqual(conflicted.status,0);
  assert.match(conflicted.stderr,/同时修改了「物体 1」/);
  assert.deepEqual(fs.readdirSync(conflicted.out),[]);
  const uvChanged=register(make('UV 已改变',{v:.75}),'拒绝 UV',options);
  assert.notEqual(uvChanged.status,0);
  assert.match(uvChanged.stderr,/三角形索引或原 UV 已改变/);
  assert.deepEqual(fs.readdirSync(uvChanged.out),[]);

  // Rebuild from a portable registration with no cached surface and no
  // Python runtime. The report must cover the actual output files.
  const cache=path.join(temp,'冷启动表面'),config=cache+'.json';
  const rebuild=(modelSha256,out=cache,projection)=>{
    fs.writeFileSync(config,JSON.stringify({
      out,model:baseline,modelSha256,modelFingerprint:null,modeling:null,projection,
      source:{format:'glb',reviewSource:baseline,files:{[baseline]:meta.source_sha256},material:meta.material,
        bundle:path.join(cache,'guides'),cacheRun:path.join(cache,'cache'),uvSha256:meta.uv_before}
    }));
    return spawnSync(tools,['glb-surface',config],{encoding:'utf8',
      env:{...process.env,ARACHNE_PYTHON:path.join(temp,'missing-python')}});
  };
  const badHash=rebuild('0'.repeat(64));
  assert.notEqual(badHash.status,0);
  assert.match(badHash.stderr,/指纹变化/);
  assert.equal(fs.existsSync(path.join(cache,'report.json')),false);
  const rebuilt=rebuild(meta.source_sha256);
  assert.equal(rebuilt.status,0,rebuilt.stderr);
  assert.match(rebuilt.stdout,/栅格化原 UV/);
  const report=json(cache,'report');
  assert.equal(report.sourceSha256,meta.source_sha256);
  assert.ok(report.files['cache/mapping/surface.npz']);
  assert.ok(report.files['guides/top/receiver.png']);
  for(const [file,digest] of Object.entries(report.files))assert.equal(sha(fs.readFileSync(path.join(cache,file))),digest);
  const geometry=json(path.join(cache,'cache'),'geometry_report');
  assert.equal(geometry.uv_before_sha256,meta.uv_before);
  assert.equal(geometry.triangles,1);
  // Only the material-independent projection can be borrowed. A damaged
  // sibling must force a clean rebuild, never a partial or stale report.
  const sibling=path.join(temp,'同一轮投影');
  const shared=rebuild(meta.source_sha256,sibling,{folder:cache,report});
  assert.equal(shared.status,0,shared.stderr);
  assert.match(shared.stdout,/复用本次烘焙已核验的投影/);
  assert.deepEqual(json(sibling,'report'),report);
  const receiver=path.join(sibling,'guides','top','receiver.png');
  fs.writeFileSync(receiver,'damaged');
  assert.equal(sha(fs.readFileSync(path.join(cache,'guides','top','receiver.png'))),report.files['guides/top/receiver.png']);
  const recovery=path.join(temp,'重新生成投影');
  const recomputed=rebuild(meta.source_sha256,recovery,{folder:sibling,report});
  assert.equal(recomputed.status,0,recomputed.stderr);
  assert.doesNotMatch(recomputed.stdout,/复用本次烘焙已核验的投影/);
  assert.deepEqual(json(recovery,'report'),report);
  assert.equal(sha(fs.readFileSync(path.join(recovery,'guides','top','receiver.png'))),report.files['guides/top/receiver.png']);
  assert.ok(!fs.readdirSync(recovery).some(name=>name.startsWith('projection-')));

  const damaged=Buffer.from(registered);
  const imageView=scene.bufferViews[scene.images[0].bufferView];
  damaged[jsonEnd+8+imageView.byteOffset+imageView.byteLength-1]^=1;
  fs.writeFileSync(baseline,damaged);
  const corruptImage=rebuild(meta.source_sha256);
  assert.notEqual(corruptImage.status,0);
  assert.match(corruptImage.stderr,/指纹变化/);
  assert.deepEqual(json(cache,'report'),report);
  fs.writeFileSync(baseline,registered);

  const bakeDir=path.join(temp,'网格烘焙'),cacheRun=path.join(cache,'cache');
  const guide=hash=>spawnSync(tools,['uv-guide',cacheRun,meta.material,hash],{
    env:{...process.env,ARACHNE_PYTHON:path.join(temp,'missing-python')}
  });
  const guidePng=guide(meta.uv_before);
  assert.equal(guidePng.status,0,guidePng.stderr.toString());
  assert.deepEqual([guidePng.stdout.readUInt32BE(16),guidePng.stdout.readUInt32BE(20),guidePng.stdout[25]],[1024,1024,6]);
  const wrongGuide=guide('0'.repeat(64));
  assert.notEqual(wrongGuide.status,0);
  assert.match(wrongGuide.stderr.toString(),/UV 参考与登记模型的原 UV 不一致/);
  assert.equal(wrongGuide.stdout.length,0);

  const pickSource={cacheRun,material:meta.material,uvSha256:meta.uv_before,bindingFingerprint:'before'};
  const pickRequests=[
    {id:1,source:pickSource,uv:[.125,.75]},
    {id:2,source:pickSource,uv:[.875,.875]},
    {id:3,source:{...pickSource,uvSha256:'0'.repeat(64)},uv:[.125,.75]},
    {id:4,source:pickSource,uv:[2,.875]},
    {id:5,source:{...pickSource,bindingFingerprint:'after'},uv:[.125,.75]}
  ];
  const picked=spawnSync(tools,['uv-pick'],{input:pickRequests.map(({id,...config})=>JSON.stringify({id,config})).join('\n')+'\n',
    env:{...process.env,ARACHNE_PYTHON:path.join(temp,'missing-python')}});
  assert.ifError(picked.error);
  assert.equal(picked.status,0,picked.stderr.toString());
  const replies=[];
  const consume=readPreviewReplies((id,kind,body)=>{
    if(kind===1){replies.push({id,error:body.toString('utf8')});return;}
    assert.equal(kind,0);
    assert.equal(body.length,1);
    replies.push({id,code:body[0]});
  });
  try{
    // Split the stream inside both its first header and a later payload.
    for(let offset=0;offset<picked.stdout.length;offset+=7)consume(picked.stdout.subarray(offset,offset+7));
  }finally{consume.close();}
  assert.deepEqual(replies,[
    {id:1,code:0},{id:2,code:3},{id:3,error:'UV 参考与登记模型的原 UV 不一致'},
    {id:4,error:'表面 UV 坐标无效'},{id:5,code:0}
  ]);

  const geometryPath=path.join(cacheRun,'geometry_report.json');
  fs.mkdirSync(bakeDir);
  fs.writeFileSync(path.join(bakeDir,'input.json'),JSON.stringify({
    source:{format:'glb',cacheRun,bundle:path.join(cache,'guides'),material:meta.material,reviewSource:baseline},
    resolution:512,idSource:'object'
  }));
  const bake=()=>spawnSync(tools,['mesh-bake',bakeDir],{encoding:'utf8',
    env:{...process.env,ARACHNE_PYTHON:path.join(temp,'missing-python')}});
  fs.writeFileSync(geometryPath,JSON.stringify({...geometry,uv_unchanged:false}));
  const mismatch=bake();
  assert.notEqual(mismatch.status,0);
  assert.match(mismatch.stderr,/原 UV 校验/);
  assert.deepEqual(fs.readdirSync(bakeDir),['input.json']);
  fs.writeFileSync(geometryPath,JSON.stringify(geometry));
  const baked=bake();
  assert.equal(baked.status,0,baked.stderr);
  for(const name of ['ao','curvature','id']){
    const png=fs.readFileSync(path.join(bakeDir,name+'.png'));
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[512,512]);
  }
});

test('OBJ retains the first MTL and texture when the next library has a directory',{
  skip:fs.existsSync(tools)?false:'build the Rust workbench tools for OBJ import'
},t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-mtllib-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const write=(name,data)=>{const file=path.join(temp,name);fs.writeFileSync(file,data);return file;};
  const attachments=[
    {name:'Base.MTL',path:write('first','newmtl Body\nKd 1 0 0\nmap_Kd "Images/车 身.png"\n')},
    {name:'顶层.mtl',path:write('second','newmtl Roof\nKd 0 1 0\n')},
    {name:'车 身.png',path:write('paint',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP8zwACTGCSAQANHQEDgslx/wAAAABJRU5ErkJggg==','base64'))}
  ];
  function convert(names,index){
    const obj=write('source.obj',['mtllib '+names,'v 0 0 0','v 1 0 0','v 1 1 0','v 0 1 0',
      'vt 0 0','vt 1 0','vt 1 1','vt 0 1','usemtl Body','f 1/1 2/2 3/3','usemtl Roof','f 1/1 3/3 4/4'].join('\n'));
    const out=path.join(temp,index+'.glb');
    const config=write('config.json',JSON.stringify({obj,out,attachments,upAxis:'y',preserveTextures:true}));
    const result=spawnSync(tools,['obj-import',config],{encoding:'utf8'});
    assert.ifError(result.error);
    if(result.status!==0)throw Error(result.stderr);
    const bytes=fs.readFileSync(out);
    return JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
  }
  for(const [i,names] of ['base.mtl dir/顶层.mtl','"base.mtl" "my dir\\顶层.mtl"', "O'Neil/base.mtl 顶层.mtl"].entries()){
    const scene=convert(names,i);
    const [body,roof]=scene.materials.map(m=>m.pbrMetallicRoughness);
    assert.deepEqual(body.baseColorFactor,[1,0,0,1]);
    assert.equal(body.baseColorTexture.index,0);
    assert.equal(scene.images.length,1);
    assert.deepEqual(roof.baseColorFactor,[0,1,0,1]);
  }
  assert.equal(convert('my dir/base.mtl',3).images.length,1);
  assert.throws(()=>convert('missing.mtl dir/顶层.mtl',4),/缺少 MTL「missing\.mtl」/);
  assert.equal(convert('dir/"base.mtl"',5).images.length,1);
  for(const [i,texture] of ['Images/"车 身.png"', "Images/'车 身.png'", 'Images\\"车 身.png"'].entries()){
    write('first','newmtl Body\nmap_Kd '+texture+'\n');
    assert.equal(convert('base.mtl',6+i).images.length,1);
  }
  write('first','newmtl Body\nmap_Kd -s 2 2 1 Images/车 身.png\n');
  assert.throws(()=>convert('base.mtl',9),/MTL 贴图选项/);
  attachments[2].name='车 # 身.png';
  for(const [i,texture] of ['Images\\"车 # 身.png"', "Images/'车 # 身.png'", '"Images/车 # 身.png"'].entries()){
    write('first','newmtl Body\nmap_Kd '+texture+' # end\n');
    assert.equal(convert("O'Neil/base.mtl # end",10+i).images.length,1);
  }
});

function importObjFixture(t,lines,{upAxis='y',attachments=[]}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-obj-mesh-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const obj=path.join(dir,'input.obj'),out=path.join(dir,'model.glb'),config=path.join(dir,'config.json');
  fs.writeFileSync(obj,lines.join('\n'));
  fs.writeFileSync(config,JSON.stringify({obj,out,attachments,upAxis}));
  const result=spawnSync(tools,['obj-import',config],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  return fs.readFileSync(out);
}

test('OBJ resolves same-named material libraries and their maps relative to each MTL',{
  skip:!fs.existsSync(tools)
},async t=>{
  const {unpack}=await import('../mesh-glb.mjs');
  const {default:sharp}=await import('sharp');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-mtl-tree-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const attachments=[];
  function stage(name,bytes){
    const file=path.join(temp,String(attachments.length));
    fs.writeFileSync(file,bytes);
    attachments.push({name,path:file});
  }
  const colors=['#f03010','#1050e0'];
  for(const [i,side] of [[1,'Right'],[0,'Left']]){
    stage(side+'/mtl/base.mtl','newmtl '+side+'\nmap_Kd "..\\maps\\Color.PNG"\n');
    stage(side+'/maps/color.png',await sharp({create:{width:1,height:1,channels:3,background:colors[i]}}).png().toBuffer());
  }
  stage('maps/color.png',await sharp({create:{width:1,height:1,channels:3,background:'#000000'}}).png().toBuffer());
  const {doc,bin}=unpack(importObjFixture(t,['mtllib left/mtl/base.mtl Right\\mtl\\base.mtl',
    'v 0 0 0','v 1 0 0','v 1 1 0','v 0 1 0','vt 0 0','vt 1 0','vt 1 1','vt 0 1',
    'usemtl Left','f 1/1 2/2 3/3','usemtl Right','f 1/1 3/3 4/4'],{attachments}));
  assert.deepEqual(doc.materials.map(m=>m.name),['Left','Right']);
  assert.equal(doc.images.length,2);
  for(const [i,material] of doc.materials.entries()){
    const index=material.pbrMetallicRoughness.baseColorTexture.index;
    const {byteOffset=0,byteLength}=doc.bufferViews[doc.images[doc.textures[index].source].bufferView];
    const color=await sharp(bin.subarray(byteOffset,byteOffset+byteLength)).removeAlpha().raw().toBuffer();
    assert.equal('#'+color.toString('hex'),colors[i]);
  }
});

test('OBJ zero normals use the correct hard face or smoothing group before vertex sharing',{
  skip:!fs.existsSync(tools)
},async t=>{
  const {rows,unpack}=await import('../mesh-glb.mjs');
  const base=['v 0 0 0','v 1 0 0','v 0 1 0','v 0 0 1','vn 0 0 0',
    'vt 0 0','vt 1 0','vt 0 1','vt 1 1'];
  for(const smoothing of ['off','1']){
    const file=unpack(importObjFixture(t,[...base,'s '+smoothing,'f 1/1/1 2/2/1 3/3/1','f 1/1/1 4/4/1 2/2/1']));
    const part=file.doc.meshes[0].primitives[0];
    const normals=rows(file,part.attributes.NORMAL,'VEC3');
    const corners=rows(file,part.indices,'SCALAR',true).map(i=>normals[i]);
    const k=Math.fround(Math.SQRT1_2),average=[0,k,k];
    const z=[0,0,1],y=[0,1,0];
    assert.deepEqual(corners,smoothing==='off'?[z,z,z,y,y,y]:[average,average,z,average,y,average]);
  }
});

test('OBJ RGB vertex colors survive material and UV splits without tinting uncolored objects',{
  skip:!fs.existsSync(tools)
},async t=>{
  const {rows,unpack}=await import('../mesh-glb.mjs');
  for(const max of [1,255]){
    const file=unpack(importObjFixture(t,[
      'o 彩色板','v 0 0 0 '+max+' 0 0','v 1 0 0 0 '+max+' 0','v 1 1 0 0 0 '+max,'v 0 1 0',
      'vt 0 0','vt 1 0','vt 1 1','vt 0 1','vt .25 0','vn 0 0 1',
      'usemtl A','f 1/1/1 2/2/1 3/3/1','usemtl B','f -4/5/1 -2/3/1 -1/4/1',
      'o 素板','v 0 0 2 2','v 2 0 2 2','v 0 2 2 2','f -3/1 -2/2 -1/3'
    ],{upAxis:'z'}));
    const [colored,plain]=file.doc.meshes;
    const [a,b]=colored.primitives;
    const id=a.attributes.COLOR_0;
    assert.ok(Number.isInteger(id),'missing COLOR_0');
    assert.equal(b.attributes.COLOR_0,id);
    const rgb=rows(file,id,'VEC3');
    const colors=part=>rows(file,part.indices,'SCALAR',true).map(i=>rgb[i]);
    assert.deepEqual(colors(a),[[1,0,0],[0,1,0],[0,0,1]]);
    assert.deepEqual(colors(b),[[1,0,0],[0,0,1],[1,1,1]]);
    assert.equal(plain.primitives[0].attributes.COLOR_0,undefined);
    assert.equal(rows(file,plain.primitives[0].attributes.POSITION,'VEC3')[0][1],1);
  }
  const generated=unpack(importObjFixture(t,['v 0 0 0 1 0 0','v 1 0 0 255 128 0','v 0 1 0 0 0 0','f 1 2 3']));
  const attrs=generated.doc.meshes[0].primitives[0].attributes;
  assert.ok(Number.isInteger(attrs.TEXCOORD_0));
  assert.deepEqual(rows(generated,attrs.COLOR_0,'VEC3'),[[Math.fround(1/255),0,0],[1,Math.fround(128/255),0],[0,0,0]]);
});

test('OBJ shares only identical texture inputs and retains independent material factors and alpha',{
  skip:!fs.existsSync(tools)
},async t=>{
  const {default:sharp}=await import('sharp');
  const {unpack}=await import('../mesh-glb.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-obj-shared-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const attachment=(name,bytes)=>{
    const file=path.join(dir,name);
    fs.writeFileSync(file,bytes);
    return {name,path:file};
  };
  const channels='norm map.png\nmap_Ke map.png\nmap_Pr map.png';
  const mtl=['newmtl Body','Kd .6 1 1','map_Kd map.png',channels,
    'newmtl Roof','Kd 1 1 .2','d .5','map_Kd tex/MAP.png',channels,'Pr .4',
    'newmtl Trim','map_Kd map.png','map_d mask.png',channels,'map_Pm mask.png',
    'newmtl Glass','map_Kd map.png','map_d mask.png'].join('\n');
  const gray=await sharp({create:{width:1,height:1,channels:3,background:'#808080'}}).png().toBuffer();
  const red=await sharp({create:{width:1,height:1,channels:3,background:'#ff0000'}}).png().toBuffer();
  const attachments=[attachment('a.mtl',mtl),attachment('map.png',red),attachment('mask.png',gray)];
  const {doc,bin}=unpack(importObjFixture(t,['mtllib a.mtl','v 0 0 0','v 1 0 0','v 0 1 0',
    'vt 0 0','vt 1 0','vt 0 1',...['Body','Roof','Trim','Glass'].flatMap(name=>['usemtl '+name,'f 1/1 2/2 3/3'])],{attachments}));
  const [body,roof,trim,glass]=doc.materials.map(m=>m.pbrMetallicRoughness);
  assert.equal(doc.materials.length,4);
  assert.equal(doc.images.length,6,'two color and two packed maps, a normal and an emission map');
  assert.equal(doc.textures.length,6);
  for(const texture of [doc.materials[0].normalTexture,doc.materials[0].emissiveTexture]){
    assert.ok(Number.isInteger(texture.index));
  }
  assert.deepEqual(body.baseColorTexture,roof.baseColorTexture);
  assert.deepEqual(trim.baseColorTexture,glass.baseColorTexture);
  assert.notDeepEqual(body.baseColorTexture,trim.baseColorTexture);
  assert.deepEqual(body.metallicRoughnessTexture,roof.metallicRoughnessTexture);
  assert.notDeepEqual(body.metallicRoughnessTexture,trim.metallicRoughnessTexture);
  assert.deepEqual(doc.materials[0].normalTexture,doc.materials[1].normalTexture);
  assert.deepEqual(doc.materials[0].emissiveTexture,doc.materials[1].emissiveTexture);
  assert.deepEqual(doc.materials.map(m=>m.alphaMode),[undefined,'BLEND','BLEND','BLEND']);
  assert.deepEqual(roof.baseColorFactor,[1,1,.2,.5]);
  assert.deepEqual([body.roughnessFactor,roof.roughnessFactor,trim.metallicFactor],[1,.4,1]);
  const view=doc.bufferViews[doc.images[doc.textures[glass.baseColorTexture.index].source].bufferView];
  assert.deepEqual([...await sharp(bin.subarray(view.byteOffset,view.byteOffset+view.byteLength)).raw().toBuffer()],[255,0,0,128]);
});

test('OBJ preserves a finer opacity map when packing base color and transparency',{
  skip:!fs.existsSync(tools)
},async t=>{
  const {default:sharp}=await import('sharp');
  const {unpack}=await import('../mesh-glb.mjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-obj-opacity-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const attachment=(name,data)=>{
    const file=path.join(dir,name);
    fs.writeFileSync(file,data);
    return {name,path:file};
  };
  const base=await sharp(Buffer.from([255,32,17,192]),{raw:{width:1,height:1,channels:4}}).png().toBuffer();
  const alpha=await sharp(Buffer.from([0,255]),{raw:{width:2,height:1,channels:1}}).png().toBuffer();
  const attachments=[attachment('a.mtl','newmtl Panel\nmap_Kd base.png\nmap_d alpha.png'),
    attachment('base.png',base),attachment('alpha.png',alpha)];
  const {doc,bin}=unpack(importObjFixture(t,['mtllib a.mtl','v 0 0 0','v 1 0 0','v 0 1 0',
    'vt 0 0','vt 1 0','vt 0 1','usemtl Panel','f 1/1 2/2 3/3'],{attachments}));
  const mat=doc.materials[0],texture=doc.textures[mat.pbrMetallicRoughness.baseColorTexture.index];
  const view=doc.bufferViews[doc.images[texture.source].bufferView];
  const image=sharp(bin.subarray(view.byteOffset,view.byteOffset+view.byteLength));
  assert.equal(mat.alphaMode,'BLEND');
  assert.deepEqual([...await image.raw().toBuffer()],[255,32,17,0,255,32,17,192]);
});

test('native model and paint exports retain the authored base frame for skinned morph deltas',{
  skip:fs.existsSync(tools)?false:'build the Rust workbench tools for GLB delivery'
},async t=>{
  const {writer,unpack,rows}=await import('../mesh-glb.mjs');
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {Vector3}=await import('three');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-morph-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const repeat=row=>[...row,...row,...row];
  const doc={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0,1]}],
    nodes:[{name:'Panel',mesh:0,skin:0,weights:[.5]},{name:'Root',children:[2]},{name:'Tip'}],
    skins:[{skeleton:1,joints:[1,2]}],materials:[{name:'Body'}],accessors:[],bufferViews:[],buffers:[{}]};
  const w=writer(doc,Buffer.alloc(0)),vec=row=>w.attribute(repeat(row),'VEC'+row.length,5126);
  const attributes={POSITION:w.attribute([0,0,0,1,0,0,0,1,0],'VEC3',5126),
    NORMAL:vec([0,.6,.8]),TANGENT:vec([1,0,0,-1]),TEXCOORD_0:w.attribute([0,0,1,0,0,1],'VEC2',5126),
    JOINTS_0:w.attribute(repeat([0,1,0,0]),'VEC4',5123),WEIGHTS_0:vec([.25,.75,0,0])};
  const targets=[{POSITION:vec([0,0,2]),NORMAL:vec([0,-.6,.2]),TANGENT:vec([-1,1,0])}];
  doc.meshes=[{weights:[0],primitives:[{attributes,targets,material:0}]}];
  const file=path.join(temp,'input.glb'),source=w.finish(),cfg=path.join(temp,'config.json');
  fs.writeFileSync(file,source);
  for(const command of ['model-glb','paint-glb']){
    const positions=[0,0,3,1,0,command==='model-glb'?3:4,0,1,3];
    const steps=[{type:'vertexPositions',targets:[{mesh:0,vertices:[0,1,2],positions}]}];
    const out=path.join(temp,command+'.glb');
    fs.writeFileSync(cfg,JSON.stringify({out,revision:1,model:{file,sha256:sha(source),uvSha256:''},
      modeling:{modelSha256:sha(source),steps},material:'Body',maps:{},activeChannels:[]}));
    const result=spawnSync(tools,[command,cfg],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    const bytes=fs.readFileSync(out),edited=unpack(bytes),d=edited.doc;
    const p=d.meshes[d.nodes[0].mesh].primitives[0];
    assert.deepEqual(d.skins,doc.skins);
    assert.deepEqual(p.targets,targets);
    assert.deepEqual(rows(edited,p.attributes.POSITION,'VEC3').flat(),positions);
    for(const name of ['JOINTS_0','WEIGHTS_0','TANGENT','NORMAL']){
      assert.notEqual(p.attributes[name],undefined,command+' lost '+name);
      assert.deepEqual(rows(edited,p.attributes[name],doc.accessors[attributes[name]].type),
        rows(unpack(source),attributes[name],doc.accessors[attributes[name]].type));
    }
    const {scene}=await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length),'');
    const model=scene.getObjectByName('Panel');
    assert.equal(model.skeleton.bones[1].name,'Tip');
    model.skeleton.bones[1].position.x=4;
    scene.updateMatrixWorld(true);
    assert.deepEqual(model.getVertexPosition(0,new Vector3()).toArray(),[3,0,4]);
  }
});

test('translating all skinned vertices retains custom normals and tangents, unlike deformation',{
  skip:fs.existsSync(tools)?false:'build the Rust workbench tools for GLB delivery'
},async t=>{
  const {writer,unpack,rows}=await import('../mesh-glb.mjs');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-translate-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true}));
  const doc={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0,1]}],
    nodes:[{mesh:0,skin:0},{name:'Root'}],skins:[{joints:[1]}],materials:[{name:'Body'}],
    accessors:[],bufferViews:[],buffers:[{}]};
  const w=writer(doc,Buffer.alloc(0)),vec=row=>w.attribute([...row,...row,...row],'VEC'+row.length,5126);
  const attributes={POSITION:w.attribute([0,0,0,1,0,0,0,1,0],'VEC3',5126),
    NORMAL:vec([0,.6,.8]),TANGENT:vec([1,0,0,-1]),TEXCOORD_0:w.attribute([0,0,1,0,0,1],'VEC2',5126),
    JOINTS_0:w.attribute(Array(12).fill(0),'VEC4',5123),WEIGHTS_0:vec([1,0,0,0])};
  doc.meshes=[{primitives:[{attributes,material:0}]}];
  const file=path.join(temp,'input.glb'),source=w.finish(),cfg=path.join(temp,'config.json');
  fs.writeFileSync(file,source);
  for(const vertices of [[0,1,2],[0,1]]){
    const out=path.join(temp,vertices.length+'.glb');
    const steps=[{matrix:[1,0,0,0,0,1,0,0,0,0,1,0,.1,-.2,.3,1],targets:[{mesh:0,vertices}]}];
    fs.writeFileSync(cfg,JSON.stringify({out,revision:1,model:{file,sha256:sha(source),uvSha256:''},
      modeling:{modelSha256:sha(source),steps}}));
    const result=spawnSync(tools,['model-glb',cfg],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    const edited=unpack(fs.readFileSync(out)),d=edited.doc;
    const a=d.meshes[d.nodes[0].mesh].primitives[0].attributes;
    assert.deepEqual(rows(edited,a.POSITION,'VEC3')[0],[.1,-.2,.3].map(Math.fround));
    if(vertices.length===3){
      assert.equal(a.TANGENT,attributes.TANGENT);
      assert.equal(a.NORMAL,attributes.NORMAL);
    }else{
      assert.equal(a.TANGENT,undefined);
      assert.notEqual(a.NORMAL,attributes.NORMAL);
    }
  }
});
