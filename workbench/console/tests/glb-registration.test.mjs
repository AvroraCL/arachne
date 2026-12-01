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
    const worker=spawnViewportWorker(log,{kind:'nativeTopology',baseline,modelSha256,out});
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
  const make=(name,{x=1,v=1}={})=>{
    const positions=f32([0,0,0,x,0,0,0,0,1,400,400,400]);
    const uv=f32([0,0,1,0,0,v,.5,.5]);
    const indices=Buffer.from([0,0,1,0,2,0]);
    const bytes=packed(Buffer.concat([positions,uv,indices]));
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
  const source=make('原始模型');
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
  const rebuild=(modelSha256)=>{
    fs.writeFileSync(config,JSON.stringify({
      out:cache,model:baseline,modelSha256,modelFingerprint:null,modeling:null,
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

  const converted=path.join(temp,'旧工程转换'),migration=path.join(temp,'迁移.json');
  const staged=path.join(temp,'迁移登记'),bundle=path.join(cache,'guides');
  const baseImage=path.join(first.out,'base.png'),audit=path.join(converted,'migration-source.json');
  const inputTriangles=path.join(converted,'migration-triangles.bin');
  const reviewSource=path.join(temp,'旧工程.blend');
  const blend=Buffer.from('registered Blender scene'),sourceSha256=sha(blend);
  const originalUv=f32([0,0,1,0,0,1]),legacySha=sha(originalUv);
  const geometryPath=path.join(cacheRun,'geometry_report.json');
  fs.mkdirSync(converted);
  fs.mkdirSync(staged);
  fs.writeFileSync(reviewSource,blend);
  fs.copyFileSync(baseline,path.join(converted,'model.glb'));
  fs.writeFileSync(path.join(converted,'viewport-uv-before.bin'),originalUv);
  fs.writeFileSync(path.join(converted,'viewport-uv-after.bin'),originalUv);
  fs.writeFileSync(path.join(converted,'migration-uv.bin'),originalUv);
  fs.writeFileSync(audit,JSON.stringify({
    objects:['物体 1'],surfaces:[{name:'物体 1',triangles:1}],
    renderVisibility:{'物体 1':true}
  }));
  // Preserve the triangle while changing its starting corner as Blender may do.
  const reference=f32([1,0,0,1,0, 0,0,1,0,1, 0,0,0,0,0]);
  const wrongUV=Buffer.from(reference);wrongUV.writeFloatLE(.25,3*4);
  fs.writeFileSync(inputTriangles,wrongUV);
  const files=Object.fromEntries(Object.entries(report.files).map(([name,digest])=>[path.join(cache,name),digest]));
  files[baseImage]=sha(fs.readFileSync(baseImage));
  fs.writeFileSync(geometryPath,JSON.stringify({...geometry,uv_before_sha256:legacySha,uv_after_sha256:legacySha}));
  files[geometryPath]=sha(fs.readFileSync(geometryPath));
  const install=files=>{
    fs.writeFileSync(migration,JSON.stringify({input:converted,out:staged,base:meta.base,sourceSha256,
      source:{reviewSource,baseImage,cacheRun,bundle,material:meta.material,files}}));
    return spawnSync(tools,['install-legacy-glb',migration],{encoding:'utf8',
      env:{...process.env,ARACHNE_PYTHON:path.join(temp,'missing-python')}});
  };
  const unverified=install(files);
  assert.notEqual(unverified.status,0);
  assert.match(unverified.stderr,/顶点或 UV/);
  assert.equal(fs.existsSync(path.join(staged,'model.glb')),false);
  fs.writeFileSync(inputTriangles,reference);
  const damaged=install({...files,[path.join(cacheRun,'mapping/faces.npz')]:'0'.repeat(64)});
  assert.notEqual(damaged.status,0);
  assert.match(damaged.stderr,/指纹变化：faces\.npz/);
  assert.equal(fs.existsSync(path.join(staged,'metadata.json')),false);
  fs.rmSync(staged,{recursive:true});
  fs.mkdirSync(staged);
  const installed=install(files);
  assert.equal(installed.status,0,installed.stderr);
  assert.equal(json(staged,'metadata').legacyModelSha256,sourceSha256);
  assert.equal(json(staged,'metadata').legacyUvSha256,legacySha);
  assert.equal(json(staged,'metadata').uv_before,meta.uv_before);
  assert.equal(sha(fs.readFileSync(path.join(staged,'model.glb'))),meta.source_sha256);
  assert.deepEqual(json(staged,'topology'),topology);
  const faces='cache/mapping/faces.npz';
  assert.equal(sha(fs.readFileSync(path.join(staged,'surface',faces))),report.files[faces]);
  const migrated=describe(staged).source;
  assert.equal(migrated.preservedSurface,true);
  assert.equal(migrated.files[path.join(staged,'surface',faces)],report.files[faces]);

  const destination=path.join(temp,'准备好的视口'),viewportConfig=path.join(temp,'视口.json');
  fs.writeFileSync(path.join(converted,'viewport-scene.json'),JSON.stringify({mesh_count:1}));
  const finishViewport=expected=>{
    fs.writeFileSync(viewportConfig,JSON.stringify({source:reviewSource,sourceSha256:expected,out:converted,destination}));
    return spawnSync(tools,['legacy-viewport',viewportConfig],{encoding:'utf8'});
  };
  const changedSource=finishViewport('0'.repeat(64));
  assert.notEqual(changedSource.status,0);
  assert.match(changedSource.stderr,/旧模型文件在导出时变化/);
  assert.equal(fs.existsSync(destination),false);
  fs.writeFileSync(path.join(converted,'viewport-uv-after.bin'),wrongUV);
  const changedUv=finishViewport(sourceSha256);
  assert.notEqual(changedUv.status,0);
  assert.match(changedUv.stderr,/旧模型的原 UV 在导出时变化/);
  assert.equal(fs.existsSync(destination),false);
  fs.writeFileSync(path.join(converted,'viewport-uv-after.bin'),originalUv);
  const originalModel=fs.readFileSync(path.join(converted,'model.glb'));
  fs.writeFileSync(path.join(converted,'model.glb'),originalModel.subarray(0,13));
  const truncated=finishViewport(sourceSha256);
  assert.notEqual(truncated.status,0);
  assert.match(truncated.stderr,/视口 GLB 无效/);
  assert.equal(fs.existsSync(destination),false);
  fs.writeFileSync(path.join(converted,'model.glb'),originalModel);
  const published=finishViewport(sourceSha256);
  assert.equal(published.status,0,published.stderr);
  const viewport=json(destination,'metadata');
  assert.deepEqual([viewport.source_sha256,viewport.uv_before,viewport.uv_after,viewport.uv_unchanged],
    [sourceSha256,legacySha,legacySha,true]);
  assert.deepEqual(fs.readFileSync(path.join(destination,'model.glb')),originalModel);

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

test('Rust legacy topology matches indexed corners, recovers n-gons and skips mismatched parts',{
  skip:fs.existsSync(tools)?false:'build the Rust workbench tools for legacy topology'
},t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-legacy-topology-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const file=name=>path.join(folder,name);
  const baseline=file('cached.glb'),annotated=file('annotated.glb'),source=file('original.blend'),out=file('topology.json');
  const points=[[0,0,0],[1,0,0],[1,0,1],[0,0,1],[99,99,99]],uvs=[[0,0],[1,0],[1,1],[0,1],[.5,.5]];
  function write(path,{order,draw,ids=[],invalid=false}){
    const views=[],accessors=[],chunks=[];
    let size=0;
    const add=(kind,n,values)=>{
      const data=f32(values),entry={type:kind,componentType:5126,count:values.length/n,bufferView:views.length};
      views.push({buffer:0,byteOffset:size,byteLength:data.length});chunks.push(data);size+=data.length;
      accessors.push(entry);return accessors.length-1;
    };
    const p=add('VEC3',3,order.flatMap(i=>points[i]));
    const tex=add('VEC2',2,order.flatMap(i=>uvs[i]));
    const index=packed(Buffer.from(draw));
    views.push({buffer:0,byteOffset:size,byteLength:draw.length});
    accessors.push({type:'SCALAR',componentType:5121,bufferView:views.length-1,count:draw.length});
    const i=accessors.length-1;
    size+=index.length;chunks.push(index);
    const attributes={POSITION:p,TEXCOORD_0:tex};
    let wrong;
    if(ids.length){
      attributes._ARACHNE_VERTEX=add('SCALAR',1,ids);
      attributes._ARACHNE_POLYGON=add('SCALAR',1,ids.map(()=>27));
      const changed=order.flatMap(j=>uvs[j]);changed[0]=.125;
      wrong={...attributes,TEXCOORD_0:add('VEC2',2,changed)};
    }
    const json=packed(Buffer.from(JSON.stringify({
      asset:{version:'2.0'},nodes:[{mesh:0,name:'旧面板'}],
      meshes:[{name:'四边面',primitives:[{attributes,indices:i},
        {attributes:invalid?wrong:attributes,indices:i}]}],
      buffers:[{byteLength:size}],accessors,bufferViews:views
    })),32);
    const header=Buffer.alloc(20);header.write('glTF');header.writeUInt32LE(2,4);
    header.writeUInt32LE(header.length+json.length+8+size,8);header.writeUInt32LE(json.length,12);header.write('JSON',16);
    const bin=Buffer.alloc(8);bin.writeUInt32LE(size);bin.write('BIN\0',4);
    fs.writeFileSync(path,Buffer.concat([header,json,bin,...chunks]));
  }
  write(baseline,{order:[0,1,2,3,4],draw:[0,1,2,0,2,3]});
  write(annotated,{order:[1,2,2,3,0,0],draw:[4,0,1,5,2,3],ids:[11,12,12,13,10,10],invalid:true});
  fs.writeFileSync(source,'fixture');
  const sourceSha256=sha(fs.readFileSync(source)),modelSha256=sha(fs.readFileSync(baseline));
  const run=overrides=>{
    const config=file('config.json');fs.writeFileSync(config,JSON.stringify({source,sourceSha256,baseline,modelSha256,annotated,out,...overrides}));
    return spawnSync(tools,['legacy-topology',config],{encoding:'utf8'});
  };
  const wrongSource=run({sourceSha256:'0'.repeat(64)});
  assert.match(wrongSource.stderr,/文件已变化/);
  assert.equal(fs.existsSync(out),false);
  const wrongModel=run({modelSha256:'0'.repeat(64)});
  assert.match(wrongModel.stderr,/视口模型指纹变化/);
  assert.equal(fs.existsSync(out),false);
  const result=run();assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(out)),{
    modelSha256,primitives:{'0:0':{vertices:[10,11,12,13,-1],polygons:[27,27]}},
    expectedPrimitives:2,matchedPrimitives:1,triangles:2,polygons:1
  });
  fs.unlinkSync(out);
  write(annotated,{order:[1,2,2,3,0,0],draw:[4,0,1,5,2,3],ids:[11,12,12,13,10,14]});
  const conflict=run();
  assert.match(conflict.stderr,/没有可验证的原拓扑/);
  assert.equal(fs.existsSync(out),false);
});
