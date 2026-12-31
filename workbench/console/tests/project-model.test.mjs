import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Group,Mesh,BufferAttribute,BufferGeometry,Float32BufferAttribute,InterleavedBuffer,InterleavedBufferAttribute,Matrix4,Vector3,Box3,Color,Path,Shape,Raycaster} from 'three';
import {applyModelState,captureModelHistory,replayModelVertices} from '../public/paint-model-state.mjs';
import {nativeModelSteps,validateModelState,modelFingerprint} from '../project-model.mjs';
import {bindModelFile} from '../model-binding.mjs';
import {writer} from '../mesh-glb.mjs';
import {bindingFingerprint} from '../demo-source.mjs';
import {modelCacheCommand,planProjectViewport,readViewportFiles} from '../project-transaction.mjs';
import {primitiveTopology} from '../public/paint-model-topology.mjs';
import {prepareMoveKernel} from '../public/image-move-kernel.mjs';
import {captureVertexPositions,transformVertexPositions,writeVertexPositions} from '../public/model-edit-steps.mjs';

import {profileFile,profileScene} from '../public/profile-model.mjs';
import {checkModelGeometryReport,inspectObj,legacyViewportCacheKeys,modelGeometryCacheKey,modelGeometryCacheKind,planModelCacheFileChecks,processPaintFingerprint,
  openModelVertexDrag,openViewportReadCache,planViewportState,recoverModelStepsGeometry,smoothModelTopology} from '../public/uv-selection-geometry.mjs';

test.before(async()=>{
  const originalFetch=globalThis.fetch;
  try{
    const wasm=await readFile(new URL('../public/image-move-kernel.wasm',import.meta.url));
    globalThis.fetch=async()=>new Response(wasm,{headers:{'Content-Type':'application/wasm'}});
    await prepareMoveKernel();
  }finally{
    globalThis.fetch=originalFetch;
  }
});

const matrix=new Matrix4().makeTranslation(2,3,4).toArray();
test('model cache planning preserves published native and legacy cache identities',()=>{
  const source='a'.repeat(64),material='壳体 / 🚁';
  const files=[['/工程 外壳/稿件.glb',source],['/工程 外壳/A.png','b'.repeat(64)]];
  assert.equal(modelGeometryCacheKey({material,files,fingerprint:null,legacyScene:true}),
    '173186d427ee3bc1a9931b59bf4f8d0f1af3222af90f704368519a1930c75487');
  assert.equal(modelGeometryCacheKey({material,files,fingerprint:source,legacyScene:false,worker:'c'.repeat(64)}),
    '62abb97ab9810677ca45a89145ea41c0f49b18f4132c9b26062afb63839f9ba4');
  assert.deepEqual(legacyViewportCacheKeys(source,material),[
    'fc1d4f92b23a8da1beb323bf250eb23b','2596af2c858798c5d84325e180da01e6',
  ]);
  assert.equal(modelGeometryCacheKind(false,false,true,true,true),0);
  assert.equal(modelGeometryCacheKind(false,false,true,false,true),1);
  assert.equal(modelGeometryCacheKind(false,false,true,false,false),2);
  assert.equal(modelGeometryCacheKind(false,true,false,false,false),2);
  const registered=Object.fromEntries(files);
  const sha=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
  for(const material of ['壳体 / 🚁',null,undefined]){
    assert.equal(bindingFingerprint({source:{material,files:registered}}),sha({
      material,files:[...files].sort(([a],[b])=>a.localeCompare(b))
    }));
  }
  assert.equal(processPaintFingerprint({kind:'projectionSurface',files:registered,key:'original'}),
    sha([registered,'original']));
});

test('model cache reports reject a stale fingerprint and invalid registered file entries',()=>{
  const source='a'.repeat(64),file='b'.repeat(64);
  const report={modelFingerprint:null,sourceSha256:source,uvUnchanged:true,files:{'cache/mapping/surface.npz':file}};
  const check=(value,fingerprint=null)=>checkModelGeometryReport(Buffer.from(JSON.stringify(value)),fingerprint,source);
  assert.equal(check(report),true);
  assert.throws(()=>check(report,'c'.repeat(64)),/修订或 UV/);
  assert.throws(()=>check({...report,files:{'cache/../base.png':file}}),/文件清单/);
  assert.throws(()=>check({...report,files:{'cache/guide.png':'wrong'}}),/文件清单/);
  const stamp={file:'/工作区/cache/guide.png',stamps:[9,614,1764007254.23456,1764007255.3],sha256:file};
  const key=[...stamp.stamps,file].join(':');
  const first=planModelCacheFileChecks([stamp]);
  assert.equal(first.checks[0].key,key);
  assert.equal(first.signature,JSON.stringify([[stamp.file,key]]));
  assert.deepEqual(planModelCacheFileChecks([{...stamp,previous:key}]),{checks:[],signature:'[]'});
  assert.equal(planModelCacheFileChecks([{...stamp,previous:key,sha256:source}]).checks[0].sha256,source);
});

test('model cache verifies changed files again and refuses invalid reports',async t=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'arachne-surface-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const sourceSha256='a'.repeat(64),fileSha256='b'.repeat(64);
  const request={action:'read',windows:process.platform==='win32',folder,sourceSha256};
  const inspect=()=>modelCacheCommand(folder,request);
  assert.equal(inspect(),null);
  await mkdir(path.join(folder,'cache'));
  const file=path.join(folder,'cache','表面数据.bin'),report=path.join(folder,'report.json');
  await writeFile(file,'geometry');
  const document={sourceSha256,modelFingerprint:null,uvUnchanged:true,files:{'cache/表面数据.bin':fileSha256}};
  await writeFile(report,JSON.stringify(document));
  const prepared=inspect();
  assert.deepEqual(prepared.report,document);
  assert.deepEqual(prepared.checks.map(item=>[item.file,item.sha256]),[[file,fileSha256]]);
  modelCacheCommand(folder,{action:'confirm',checks:prepared.checks});
  assert.deepEqual(inspect().checks,[]);
  await appendFile(file,' modified');
  assert.notEqual(inspect().signature,prepared.signature);
  await writeFile(report,JSON.stringify({...document,files:{'cache/../project.json':fileSha256}}));
  assert.throws(inspect,/文件清单无效/);
});

test('geometry build state coalesces requests and rejects stale revisions and completions',()=>{
  const key='fixture geometry build';
  const command=(event,fields)=>modelCacheCommand(null,{action:'build',key,event,...fields});
  assert.deepEqual(command('status'),{build:null});
  const {id,started}=command('claim',{frozen:false});
  assert.equal(started,true);
  assert.equal(command('needsRevision',{id}),true);
  assert.equal(command('start',{id,matchesRevision:false}),false);
  assert.deepEqual(command('status').build,{id,status:'queued',stage:'等待模型表面准备'});
  assert.deepEqual(command('claim',{frozen:true}),{id,started:false});
  assert.equal(command('needsRevision',{id}),false);
  assert.equal(command('start',{id,matchesRevision:false}),true);
  command('stage',{id,stage:'合成原 UV 表面'});
  assert.deepEqual(command('status').build,{id,status:'running',stage:'合成原 UV 表面'});
  command('fail',{id,cancelled:true,error:'已取消'});
  assert.deepEqual(command('status').build,{id,status:'cancelled',stage:'合成原 UV 表面',error:'已取消'});
  const retry=command('claim',{frozen:false});
  assert.equal(retry.started,true);
  assert.notEqual(retry.id,id);
  assert.equal(command('start',{id:retry.id,matchesRevision:true}),true);
  command('complete',{id});
  command('fail',{id,cancelled:false,error:'旧进程已退出'});
  assert.deepEqual(command('status').build,{id:retry.id,status:'running',stage:'保存模型副本'});
  command('complete',{id:retry.id});
  assert.deepEqual(command('status').build,{id:retry.id,status:'ready',stage:'模型表面已就绪'});
});

test('viewport reads coalesce per file version and stale failures cannot drop replacements',t=>{
  const cache=openViewportReadCache();
  t.after(cache.close);
  const key=['/工程/模型',null],stamp=['9007199254740993','42','1000','1010'];
  const begin=(files,scope=key)=>cache.command({action:'begin',key:scope,files});
  const reject=lease=>cache.command({action:'reject',key,lease});
  const old=begin([stamp,null]);
  assert.equal(old.read,true);
  assert.deepEqual(begin([stamp,null]),{lease:old.lease,read:false});
  const replacement=begin([stamp,['2','16','20','21']]);
  assert.equal(replacement.replaced,old.lease);
  reject(old.lease);
  assert.deepEqual(begin([stamp,['2','16','20','21']]),{lease:replacement.lease,read:false});
  assert.equal(begin([stamp],['/工程/模型']).read,true);
  reject(replacement.lease);
  assert.notEqual(begin([stamp,['2','16','20','21']]).lease,replacement.lease);
});

test('viewport paths preserve Windows filenames and skip unusable legacy caches',async t=>{
  const registeredSha='a'.repeat(64),projectId='demo',material='壳体 / 🚁';
  const windowsFolder=String.raw`D:\工作区\原 稿`;
  const native=planProjectViewport({operation:'location',windows:true,data:windowsFolder,projectId,
    reviewSource:windowsFolder+String.raw`\model.glb`,bundle:windowsFolder+String.raw`\guides`,
    native:true,registeredSha,material});
  assert.equal(native.file,windowsFolder+String.raw`\model.glb`);
  assert.equal(native.cacheFiles[3],windowsFolder+String.raw`\guides\resolved_config.json`);
  assert.equal(native.key,registeredSha.slice(0,32));
  const file=name=>({operation:'file',key:native.key,file:native.file,metadataFile:native.metadataFile,name});
  assert.equal(planProjectViewport({...file('metadata.json'),expectedKey:native.key}),native.metadataFile);
  assert.throws(()=>planProjectViewport({...file('model.glb'),expectedKey:'old'}),
    error=>error.status===409&&/视口模型版本/.test(error.message));
  assert.throws(()=>planProjectViewport(file('../private.json')),/三维文件不存在/);

  const data=await mkdtemp(path.join(os.tmpdir(),'arachne-viewport-'));
  t.after(()=>rm(data,{recursive:true,force:true}));
  const [current,historical]=legacyViewportCacheKeys(registeredSha,material);
  const folder=key=>path.join(data,'viewport',key);
  const write=(key,name,bytes)=>writeFile(path.join(folder(key),name),bytes);
  // A minimal GLB header and JSON/BIN chunk pair is enough for a path check.
  const glb=Buffer.alloc(32);
  glb.write('glTF',0);glb.writeUInt32LE(2,4);glb.writeUInt32LE(glb.length,8);
  glb.writeUInt32LE(4,12);glb.write('JSON{}  ',16);glb.write('BIN\0',28);
  const uv='b'.repeat(64);
  const metadata=source=>JSON.stringify({source_sha256:source,uv_before:uv,uv_after:uv,uv_unchanged:true});
  await mkdir(folder(current),{recursive:true});
  await mkdir(folder(historical),{recursive:true});
  await write(current,'metadata.json',metadata(registeredSha));
  await Promise.all([write(historical,'metadata.json',metadata(registeredSha)),write(historical,'model.glb',glb)]);
  const locate=bound=>planProjectViewport({operation:'location',windows:process.platform==='win32',data,projectId,
    reviewSource:path.join(data,'旧工程.blend'),registeredSha,legacySha:registeredSha,material,bound,native:false});
  assert.equal(locate().key,historical);
  await write(current,'model.glb',glb);
  assert.equal(locate().key,current);
  assert.equal(locate(historical).key,historical);
  await write(current,'metadata.json','{"source_sha256":');
  assert.equal(locate().key,historical);
  await write(current,'metadata.json',metadata('f'.repeat(64)));
  assert.equal(locate().key,historical);
  await write(current,'metadata.json',metadata(registeredSha));
  await write(current,'model.glb',glb.subarray(0,20));
  assert.equal(locate().key,historical);
  await write(historical,'metadata.json','null');
  assert.equal(locate().ready,false);
});

test('viewport state keeps baked revisions distinct and preserves topology rules',()=>{
  const base={operation:'manifest',projectId:'demo',revision:7,native:true,modelReady:true,jobs:[]};
  assert.equal(planViewportState(base).textureUrl,null);
  assert.equal(planViewportState({...base,native:false}).textureUrl,'/api/projects/demo/viewport/base');
  const completed={status:'completed',revision:6,colorUrl:'/published',paintReport:{activeChannels:['color']}};
  const stale=planViewportState({...base,jobs:[{...completed,status:'running',colorUrl:'/partial'},completed]});
  assert.deepEqual([stale.status,stale.textureUrl,stale.textureRevision,stale.textureCurrent,stale.activeChannels],
    ['ready','/published',6,false,['color']]);
  assert.equal(planViewportState({...base,revision:6,jobs:[completed]}).textureCurrent,true);
  const topology={operation:'topology',registered:true,available:false,start:true};
  assert.deepEqual(planViewportState(topology),{status:'running',launch:true});
  assert.deepEqual(planViewportState({...topology,available:true}),{status:'ready'});
});

test('viewport records keep arbitrary metadata and resolve optional bundle orientation in Rust',async t=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'arachne-viewport-files-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const bundle=path.join(folder,'布局');
  const metadataFile=path.join(folder,'metadata.json');
  assert.deepEqual(readViewportFiles(folder,true),{report:null,topUp:[0,0,-1]});
  const metadata={source_sha256:'a'.repeat(64),file:'登记模型.glb',render_visibility:{'外壳':true}};
  await writeFile(metadataFile,JSON.stringify(metadata));
  await mkdir(bundle);
  await writeFile(path.join(bundle,'cameras.json'),JSON.stringify({views:{top:{up:[1,2,3]}}}));
  assert.deepEqual(readViewportFiles(folder,true,bundle),{report:[metadata],topUp:[0,0,-1]});
  await writeFile(path.join(bundle,'resolved_config.json'),JSON.stringify({designs:{top:{flip_v:true}}}));
  assert.deepEqual(readViewportFiles(folder,true,bundle),{report:[metadata],topUp:[-1,-3,2]});
  await writeFile(metadataFile,'null');
  assert.deepEqual(readViewportFiles(folder,true),{report:[null],topUp:[0,0,-1]});
  await writeFile(metadataFile,'{');
  assert.throws(()=>readViewportFiles(folder,true,bundle),/登记元数据无效/);
  assert.deepEqual(readViewportFiles(folder,false,bundle),{report:null,topUp:[-1,-3,2]});
});

test('material geometry replays object then vertex commands without accumulating on polling',()=>{
  const root=new Group(),node=new Group(),geometry=new BufferGeometry();
  node.userData.modelingObject=7;
  geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
  const mesh=new Mesh(geometry);node.add(mesh);root.add(node);
  const state={steps:[{targets:[{id:7}],matrix},{targets:[{mesh:0,vertices:[1]}],matrix}]};
  for(let i=0;i<3;i++){
    applyModelState(root,state);
    assert.deepEqual(new Vector3().fromBufferAttribute(geometry.attributes.position,1).applyMatrix4(mesh.matrixWorld).toArray(),[5,6,8]);
  }
  applyModelState(root,null);
  assert.deepEqual(new Vector3().fromBufferAttribute(geometry.attributes.position,1).applyMatrix4(mesh.matrixWorld).toArray(),[1,0,0]);
});
test('server resolves material-split vertices to one native edit and refuses missing topology',()=>{
  const glb={nodes:[{name:'wing',mesh:0}],scenes:[{nodes:[0]}],meshes:[{primitives:[
    {attributes:{POSITION:0}},{attributes:{POSITION:1}}]}],accessors:[{count:3},{count:3}]};
  const steps=[{matrix,targets:[{mesh:0,vertices:[1]},{mesh:1,vertices:[0]}]}];
  const topology={primitives:{'0:0':{vertices:[0,4,5]},'0:1':{vertices:[4,6,7]}}};
  const native=nativeModelSteps(glb,steps,topology);
  assert.deepEqual(native[0].targets,[{object:'wing',vertices:[4]}]);
  assert.deepEqual(nativeModelSteps(glb,steps,topology,undefined,native),native);
  assert.throws(()=>nativeModelSteps(glb,steps,topology,undefined,[
    {...native[0],targets:[{object:'wing',vertices:[5]}]},
  ]),/网格目标或共享顶点/);
  assert.throws(()=>nativeModelSteps(glb,steps,topology,undefined,null),/网格目标或共享顶点/);
  assert.throws(()=>nativeModelSteps(glb,steps),/绑定/);
  assert.throws(()=>nativeModelSteps(glb,[{matrix,targets:[{id:2}]}]),/绑定/);
});
test('native history keeps first-seen vertex order across split and instanced meshes',()=>{
  const glb={nodes:[{name:'left',mesh:0},{name:'right',mesh:0}],scenes:[{nodes:[0,1]}],meshes:[{primitives:[
    {attributes:{POSITION:0}},{attributes:{POSITION:1}}]}],accessors:[{count:3},{count:3}]};
  const base=0xfffffff0;
  for(const last of [base+2,1]){
    const topology={primitives:{'0:0':{vertices:[base,base+1,base]},'0:1':{vertices:[base,last,base+1]}}};
    const steps=[{matrix,targets:[{mesh:3,vertices:[1,0]},{mesh:0,vertices:[1,0,2]},{mesh:1,vertices:[1,2]}]},
      {matrix,targets:[{id:1}]}];
    const native=nativeModelSteps(glb,steps,topology);
    assert.deepEqual(native[0].targets,[{object:'right',vertices:[last,base]},{object:'left',vertices:[base+1,base,last]}]);
    assert.deepEqual(nativeModelSteps(glb,steps,topology,undefined,native),native);
    const check=history=>nativeModelSteps(glb,steps,topology,undefined,history);
    assert.throws(()=>check(native.slice(0,1)),/网格目标或共享顶点/);
    native[1].targets[0].object='left';
    assert.throws(()=>check(native),/网格目标或共享顶点/);
  }
});
test('file binding retains draft fields and rechecks supplied native steps against the registered file',async t=>{
  const folder=await mkdtemp(path.join(os.tmpdir(),'arachne-model-binding-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const file=path.join(folder,'model.glb');
  const glb={asset:{version:'2.0'},buffers:[{}],bufferViews:[],accessors:[],nodes:[{name:'wing',mesh:0}],
    scenes:[{nodes:[0]}],meshes:[{primitives:[{attributes:{POSITION:0}}]}]};
  const out=writer(glb,Buffer.alloc(0));
  out.attribute([0,0,0,1,0,0,0,1,0],'VEC3',5126);
  const bytes=out.finish(),sha=createHash('sha256').update(bytes).digest('hex'),binding='b'.repeat(32);
  await writeFile(file,bytes);
  await writeFile(path.join(folder,'metadata.json'),JSON.stringify({
    source_sha256:sha,uv_before:sha,uv_after:sha,uv_unchanged:true
  }));
  await writeFile(path.join(folder,'topology.json'),JSON.stringify({
    modelSha256:sha,primitives:{'0:0':{vertices:[2,0,1]}}
  }));
  const source={file,bindingKey:binding,sourceSha256:sha,glbSource:true};
  const draft={version:1,binding,modelSha256:sha,steps:[{matrix,targets:[{mesh:0,vertices:[2,0]}]}],label:'测试'};
  const bound=await bindModelFile(source,draft);
  assert.deepEqual(bound,{...draft,nativeSteps:[{matrix,targets:[{object:'wing',vertices:[1,2]}]}]});
  assert.deepEqual(await bindModelFile(source,bound),bound);
  bound.nativeSteps[0].targets[0].vertices.reverse();
  await assert.rejects(bindModelFile(source,bound),/网格目标或共享顶点/);
  bytes[bytes.length-1]^=1;
  await writeFile(file,bytes);
  await assert.rejects(bindModelFile(source,draft),/绑定/);
});
test('project geometry fingerprint invalidates on changes and rejects singular transforms',()=>{
  const state={version:1,binding:'a'.repeat(32),modelSha256:'b'.repeat(64),
    steps:[{matrix,targets:[{id:0}]}],nativeSteps:[{matrix:[...matrix],targets:[{object:'wing'}]}]};
  validateModelState(state);
  const old=modelFingerprint({modeling:state});
  assert.equal(old,createHash('sha256').update(JSON.stringify(state)).digest('hex'));
  assert.equal(modelFingerprint({modeling:{...state,steps:[]}}),null);
  const next=structuredClone(state);next.steps[0].matrix[12]++;
  assert.notEqual(modelFingerprint({modeling:next}),old);
  assert.throws(()=>validateModelState(next),/绑定/);
  const singular=structuredClone(state);singular.steps[0].matrix[0]=0;singular.nativeSteps[0].matrix[0]=0;
  assert.throws(()=>validateModelState(singular),/绑定/);
  const {nativeSteps,...pending}=state;
  assert.equal(validateModelState(pending,{pendingBinding:true}),pending);
  assert.throws(()=>validateModelState(pending),/绑定/);
  assert.throws(()=>validateModelState({...pending,nativeSteps:null},{pendingBinding:true}),/绑定/);
  const label=structuredClone(state);
  label.nativeSteps[0].targets[0].object='🧩'.repeat(128);
  assert.equal(validateModelState(label),label);
  label.nativeSteps[0].targets[0].object+='🧩';
  assert.throws(()=>validateModelState(label),/绑定/);
});


test('ambiguous or repeated viewport targets cannot diverge from native geometry',()=>{
  const state={version:1,binding:'a'.repeat(32),modelSha256:'b'.repeat(64),
    steps:[{matrix,targets:[{id:0}]}],nativeSteps:[{matrix:[...matrix],targets:[{object:'wing'}]}]};
  for(const targets of [[{id:0},{id:0}],[{id:0,mesh:0,vertices:[1]}],[{mesh:0,vertices:[1,1]}]]){
    const invalid=structuredClone(state);invalid.steps[0].targets=targets;
    assert.throws(()=>validateModelState(invalid),/绑定/);
  }
});

test('vertex validation distinguishes dense picks and sparse safe IDs at the target limit',()=>{
  const targets=Array.from({length:4096},(_,id)=>({id}));
  const state={version:1,binding:'a'.repeat(32),modelSha256:'b'.repeat(64),steps:[{matrix,targets}]};
  const valid=()=>validateModelState(state,{pendingBinding:true});
  const sparse=Number.MAX_SAFE_INTEGER;
  targets[0]={mesh:0,vertices:[2,0,1]};
  targets[1]={mesh:1,vertices:[1,sparse,0]};
  assert.equal(valid(),state);
  for(const [index,value] of [[0,2],[1,sparse]]){
    targets[index].vertices.push(value);
    assert.throws(valid,/绑定/);
    targets[index].vertices.pop();
  }
  targets.push({id:4096});
  assert.throws(valid,/绑定/);
});

test('browser draft recovery retains valid step order and drops stale scene bindings',()=>{
  const object={matrix,targets:[{id:7}]};
  const mesh={matrix,targets:[{mesh:'0',vertices:[2]}]};
  const absolute={type:'vertexPositions',targets:[{mesh:0,vertices:[0],positions:[.3,0,0]}]};
  const complete=[object,mesh,{...absolute,label:'草稿🧩'}];
  assert.deepEqual(recoverModelStepsGeometry(JSON.stringify(complete),[7],[3]),complete);
  const stale={matrix,targets:[{id:99,mesh:0,vertices:[1]}]};
  const outOfRange={matrix,targets:[{mesh:0,vertices:[3]}]};
  const truncatedAbsolute={type:'vertexPositions',targets:[{mesh:0,vertices:[1],positions:[1,2]}]};
  assert.deepEqual(recoverModelStepsGeometry(JSON.stringify([object,stale,mesh,outOfRange,absolute,truncatedAbsolute,null]),[7],[3]),
    [object,mesh,absolute]);
  const mixed={matrix,targets:[...mesh.targets,...outOfRange.targets,...object.targets]};
  assert.deepEqual(recoverModelStepsGeometry(JSON.stringify([mixed,object]),[7],[3]),[object]);
  assert.deepEqual(recoverModelStepsGeometry('[{"matrix":',[7],[3]),[]);
});


test('object transforms preserve authored shading normals and undo restores them after vertex edits',()=>{
  const root=new Group(),geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
  geometry.setAttribute('normal',new Float32BufferAttribute([1,0,0,1,0,0,1,0,0],3));
  const mesh=new Mesh(geometry);mesh.userData.modelingObject=0;root.add(mesh);
  const authored=Array.from(geometry.attributes.normal.array);
  applyModelState(root,{steps:[{matrix,targets:[{id:0}]}]});
  assert.deepEqual(Array.from(geometry.attributes.normal.array),authored);
  applyModelState(root,{steps:[{matrix,targets:[{mesh:0,vertices:[0]}]}]});
  assert.notDeepEqual(Array.from(geometry.attributes.normal.array),authored);
  applyModelState(root,null);
  assert.deepEqual(Array.from(geometry.attributes.normal.array),authored);
});

test('selective replay preserves shared interleaved lanes and clears generated normals on undo',()=>{
  const root=new Group();
  const data=new InterleavedBuffer(new Float32Array([0,0,0,.2,1,0,0,.5,0,1,0,.8]),4);
  const position=new InterleavedBufferAttribute(data,3,0),uv=new InterleavedBufferAttribute(data,1,3);
  const changed=new BufferGeometry().setAttribute('position',position).setAttribute('uv',uv);
  const untouched=new BufferGeometry().setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
  root.add(new Mesh(changed),new Mesh(untouched));
  applyModelState(root,null);
  const original=data.array.slice(),bounds=untouched.boundingBox,version=untouched.attributes.position.version;
  const edit={steps:[{type:'vertexPositions',targets:[{mesh:0,vertices:[0],positions:[2,3,4]}]}]};
  applyModelState(root,edit);
  assert.deepEqual(new Vector3().fromBufferAttribute(position,0).toArray(),[2,3,4]);
  assert.equal(uv.getX(0),original[3]);
  assert.ok(changed.attributes.normal);
  assert.deepEqual(changed.boundingBox.max.toArray(),[2,3,4]);
  applyModelState(root,null);
  assert.deepEqual(data.array,original);
  assert.equal(changed.attributes.normal,undefined);
  assert.deepEqual(changed.boundingBox.max.toArray(),[1,1,0]);
  assert.equal(untouched.boundingBox,bounds);
  assert.equal(untouched.attributes.position.version,version);
  applyModelState(root,edit);
  assert.deepEqual(new Vector3().fromBufferAttribute(position,0).toArray(),[2,3,4]);
});

test('saved hierarchy replay matches sequential transforms under a mirrored parent',()=>{
  const root=new Group(),parent=new Group(),child=new Group();
  parent.userData.modelingObject=4;
  parent.scale.set(-2,3,.5);
  parent.position.set(1,1,0);
  child.userData.modelingObject=8;
  child.position.set(2,-1,.5);
  parent.add(child);root.add(parent);
  root.updateMatrixWorld(true);
  const rotate=new Matrix4().makeRotationZ(.4),translate=new Matrix4().makeTranslation(1,3,-2);
  const step=(reference,targets,delta)=>{
    const frames=targets.map(node=>new Matrix4().copy(node.parent.matrixWorld).invert().multiply(delta).multiply(node.matrixWorld));
    targets.forEach((node,i)=>frames[i].decompose(node.position,node.quaternion,node.scale));
    reference.updateMatrixWorld(true);
  };
  const reference=root.clone(),refParent=reference.children[0],refChild=refParent.children[0];
  reference.updateMatrixWorld(true);
  step(reference,[refParent,refChild],rotate);
  step(reference,[refChild],translate);
  applyModelState(root,{steps:[
    {matrix:rotate.elements,targets:[{id:4},{id:8}]},
    {matrix:translate.elements,targets:[{id:8}]}
  ]});
  parent.matrixWorld.elements.forEach((value,i)=>assert.ok(Math.abs(value-refParent.matrixWorld.elements[i])<1e-12));
  child.matrixWorld.elements.forEach((value,i)=>assert.ok(Math.abs(value-refChild.matrixWorld.elements[i])<1e-12));
});

test('edit workspace replay retains raw affine frames and legacy draft target keys',()=>{
  const root=new Group(),parent=new Group();
  parent.scale.set(2,3,1);
  parent.userData.modelingId=-2;
  const child=new Mesh(new BufferGeometry().setAttribute('position',new Float32BufferAttribute([1,0,0],3)));
  child.userData.modelingId=-3;
  parent.add(child);root.add(parent);
  root.updateMatrixWorld(true);
  const rotate=new Matrix4().makeRotationZ(.6),move=new Matrix4().makeTranslation(1,.2,0);
  const steps=[{matrix:rotate.elements,targets:[{id:-3}]},{matrix:move.elements,targets:[{mesh:'0',vertices:[0]}]}];
  const history=captureModelHistory(root,node=>node.userData.modelingId);
  const result=history.plan(steps,true);
  assert.equal(history.nodes[result.objects[0][0]],child);
  const raw=parent.matrixWorld.clone().invert().multiply(rotate).multiply(child.matrixWorld);
  result.objects[0][1].forEach((value,i)=>assert.ok(Math.abs(value-raw.elements[i])<1e-12));
  const world=parent.matrixWorld.clone().multiply(raw);
  const expected=new Vector3(1,0,0).applyMatrix4(world).applyMatrix4(move).applyMatrix4(world.clone().invert());
  const position=child.geometry.attributes.position;
  replayModelVertices(steps,result.vertices,()=>position);
  assert.deepEqual(new Vector3().fromBufferAttribute(position,0).toArray(),expected.toArray().map(Math.fround));
});

test('smoothing follows authored polygon boundaries and preserves open edges and locked axes',()=>{
  const geometry=new BufferGeometry();
  geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,2,0,0,2,2,0,0,2,0],3));
  geometry.setIndex([0,1,2,0,2,3]);
  const topology=primitiveTopology(geometry,{vertices:[0,1,2,3],polygons:[0,0]});
  const options={factor:.5,iterations:1,axes:[true,false,false]};
  const primitives=[{mesh:0,geometry,topology}],selected=[{mesh:0,indices:[0]}];
  assert.deepEqual(smoothModelTopology(primitives,selected,{...options,keepBoundary:true}).targets,[]);
  assert.deepEqual(smoothModelTopology(primitives,selected,options),{
    type:'vertexPositions',targets:[{mesh:0,vertices:[0],positions:[.5,0,0]}]
  });
  assert.deepEqual(smoothModelTopology(primitives,selected,{...options,iterations:2}).targets[0].positions,[.75,0,0]);
  assert.throws(()=>smoothModelTopology(primitives,[{mesh:0,indices:[0,1,2,3]}],{...options,factor:1,axes:[true,true,true]}),/折叠/);

  const points=[[0,0,0],[2,0,0],[2,2,0],[0,2,0],[.6,.8,.02]];
  const panel=(mesh,ids,polygons)=>{
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute(ids.flatMap(id=>points[id]),3));
    geometry.setIndex([0,1,2,0,2,3]);
    return {mesh,geometry,topology:primitiveTopology(geometry,{vertices:ids,polygons})};
  };
  const strip=[panel(4,[4,0,1,2],[1,2]),panel(8,[4,2,3,0],[3,4])];
  for(const {topology} of strip)topology.faces.values=()=>assert.fail('smoothing must reuse the packed topology');
  const joint=smoothModelTopology(strip,[
    {mesh:4,indices:new Uint32Array([0])},{mesh:8,indices:[0]},{mesh:4,indices:[1]}
  ],{
    ...options,iterations:2,axes:[true,false,true],keepBoundary:true,
  });
  const positions=[Math.fround(.75+Math.fround(.6)/4),Math.fround(.8),Math.fround(Math.fround(.02)/4)];
  assert.deepEqual(joint.targets,[{mesh:4,vertices:[0],positions},{mesh:8,vertices:[0],positions}]);
});

test('Rust vertex batches preserve captured positions, exact preview bounds and normalized attributes',()=>{
  const regular=()=>new Float32BufferAttribute([0.2,0.5,-0.11,0.11,0.2,0.3,0.6,0.1,0.4,0.7,0.2,0.3],3);
  const normalized=()=>new InterleavedBufferAttribute(
    new InterleavedBuffer(new Int16Array([7,2400,512,-331,7,1941,313,872,7,5120,730,342,7,90,130,210]),4),3,1,true);
  const vertices=[3,0,2];
  for(const create of [regular,normalized]){
    const target=create(),reference=create(),captured=captureVertexPositions(target,vertices);
    if(create===regular)target.setXYZ=()=>assert.fail('dense float spans should write through the Rust kernel');
    const origin=new Box3(new Vector3(-.001,-.002,-.003),new Vector3(.004,.003,.002));
    for(const matrix of [
      new Matrix4().makeTranslation(.13,-.04,.078),
      new Matrix4().makeRotationY(.47).scale(new Vector3(-.22,1.31,.75)),
      new Matrix4().set(.2,.1,.3,.13, -.5,-.4,.1,.024, .5,.3,.7,-.09, .04,.02,.1,1.12),
      new Matrix4(),
    ]){
      const expectedBounds=origin.clone(),actualBounds=origin.clone();
      for(let i=0;i<vertices.length;i++){
        const point=new Vector3().fromArray(captured,i*3).applyMatrix4(matrix);
        expectedBounds.expandByPoint(point);
        reference.setXYZ(vertices[i],point.x,point.y,point.z);
      }
      transformVertexPositions(target,vertices,captured,matrix,actualBounds);
      assert.deepEqual(actualBounds,expectedBounds);
      assert.deepEqual(target.array,reference.array);
    }
  }
});

test('history replay transforms overlapping vertex picks once and preserves attribute offsets',()=>{
  const base=Float32Array.from({length:138},(_,i)=>(i-37)/91);
  const expected=new BufferAttribute(base.slice().subarray(6,132),3);
  const original=base.slice(),actual=new BufferAttribute(base.subarray(6,132),3);
  const selected=[39,35,8,7,7,10,37,39,36,19,11,13,16,18,14,22,23,25,27,28,30,31];
  const matrices=[new Matrix4().makeScale(-1,2,.5),new Matrix4().makeTranslation(1,0,-.125)];
  const steps=matrices.map(()=>({targets:[{mesh:0,vertices:selected}]}));
  for(const matrix of matrices){
    transformVertexPositions(expected,selected,captureVertexPositions(expected,selected),matrix);
  }
  replayModelVertices(steps,matrices.map(m=>m.elements),()=>actual);
  assert.deepEqual(actual.array,expected.array);
  assert.equal(actual.version,2);
  assert.deepEqual(base.subarray(0,6),original.subarray(0,6));
  assert.deepEqual(base.subarray(132),original.subarray(132));
});

test('packed vertex drags keep one immutable baseline, preserve gaps and restore on cancel',()=>{
  const position=new Float32BufferAttribute(Array.from({length:30},(_,i)=>Math.fround((i-12)/17)),3);
  const vertices=[8,2,3,7,5,2],original=position.array.slice();
  const expected=position.clone(),actual=position.clone();
  const captured=captureVertexPositions(position,vertices);
  assert.equal(openModelVertexDrag(position,[0,9]),null);
  assert.equal(openModelVertexDrag(new InterleavedBufferAttribute(new InterleavedBuffer(original,5),3,0),[1,2]),null);
  const drag=openModelVertexDrag(position,vertices);
  assert.ok(drag);
  try{
    for(const delta of [new Matrix4().makeRotationZ(.32),
      new Matrix4().makeTranslation(-.25,1.2,.04),
      new Matrix4().set(.2,.1,.3,.13, -.5,-.4,.1,.024, .5,.3,.7,-.09, .04,.02,.1,1.12),
      new Matrix4()]){
      const expectedBounds=new Box3(),actualBounds=new Box3();
      transformVertexPositions(expected,vertices,captured,delta,expectedBounds);
      drag.apply(actual.array,delta,actualBounds);
      assert.deepEqual(actual.array,expected.array);
      assert.deepEqual(actualBounds,expectedBounds);
    }
    assert.deepEqual(actual.array,original);
  }finally{drag.dispose();}
});

test('saved vertex batches scatter exactly like Three.js and preserve untouched attributes',()=>{
  const vertices=[5,3,5],positions=[.5,1.5,2.5,-1.1,-.5/32767,.5/32767,3.5,-4,255.5];
  for(const [Type,normalized] of [[Float32Array,false],[Float64Array,false],[Int16Array,true],
    [Uint32Array,true],[Uint8ClampedArray,false]]){
    const values=new Type(40).fill(17),stride=5;
    const attribute=array=>new InterleavedBufferAttribute(new InterleavedBuffer(array,stride),3,1,normalized);
    const reference=attribute(values.slice()),actual=attribute(values.slice());
    for(let row=0;row<vertices.length;row++)reference.setXYZ(vertices[row],...positions.slice(row*3,row*3+3));
    actual.setXYZ=()=>assert.fail('a dense partial span should write through the Rust kernel');
    writeVertexPositions(actual,{vertices,positions});
    assert.deepEqual(actual.array,reference.array);
  }
  const sparse=new BufferAttribute(new Float32Array(36).fill(17),3);
  const expected=sparse.clone().setXYZ(0,.25,.5,.75).setXYZ(11,1,2,3);
  writeVertexPositions(sparse,{vertices:[0,11],positions:[.25,.5,.75,1,2,3]});
  assert.deepEqual(sparse.array,expected.array);
});

test('native smoothing positions cannot separate UV seam aliases and replay from the saved baseline',()=>{
  const glb={nodes:[{name:'wing',mesh:0}],scenes:[{nodes:[0]}],meshes:[{primitives:[
    {attributes:{POSITION:0}},{attributes:{POSITION:1}}]}],accessors:[{count:3},{count:3}]};
  const topology={primitives:{'0:0':{vertices:[0,4,5]},'0:1':{vertices:[4,6,7]}}};
  const step={type:'vertexPositions',targets:[{mesh:0,vertices:[1],positions:[.5,1,2]},
    {mesh:1,vertices:[0],positions:[.5,1,2]}]};
  const state={version:2,binding:'a'.repeat(32),modelSha256:'b'.repeat(64),steps:[step],
    nativeSteps:nativeModelSteps(glb,[step],topology)};
  assert.deepEqual(state.nativeSteps[0].targets,[{object:'wing',vertices:[4],positions:[.5,1,2]}]);
  assert.equal(validateModelState(state),state);
  assert.throws(()=>validateModelState({...state,version:1}),/绑定/);
  const missing=structuredClone(step);missing.targets.pop();
  assert.throws(()=>nativeModelSteps(glb,[missing],topology),/绑定/);
  const mismatched=structuredClone(step);mismatched.targets[1].positions[0]=.25;
  assert.throws(()=>nativeModelSteps(glb,[mismatched],topology),/接缝/);
  const root=new Group();
  for(let i=0;i<2;i++){
    const geometry=new BufferGeometry();
    geometry.setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
    root.add(new Mesh(geometry));
  }
  for(let i=0;i<2;i++){
    applyModelState(root,state);
    assert.deepEqual(new Vector3().fromBufferAttribute(root.children[0].geometry.attributes.position,1).toArray(),[.5,1,2]);
    assert.deepEqual(new Vector3().fromBufferAttribute(root.children[1].geometry.attributes.position,0).toArray(),[.5,1,2]);
  }
  applyModelState(root,null);
  assert.deepEqual(new Vector3().fromBufferAttribute(root.children[0].geometry.attributes.position,1).toArray(),[1,0,0]);
});

test('extruded plates keep a true hole, distinct UV islands and a selectable local pivot',()=>{
  function square(Type,x,y,half){
    const shape=new Type();
    shape.moveTo(x-half,y-half);shape.lineTo(x+half,y-half);
    shape.lineTo(x+half,y+half);shape.lineTo(x-half,y+half);shape.closePath();
    return shape;
  }
  const plate=square(Shape,0,0,10);plate.holes.push(square(Path,0,0,3));
  const post=square(Shape,14,0,2);
  const finish={color:new Color('#f16c32'),metalness:.25,roughness:.35,bevel:0,depth:2,base:0};
  const model=profileScene([{...finish,name:'Plate',shapes:[plate]},{...finish,name:'Post',shapes:[post],base:3}]);
  model.updateMatrixWorld(true);
  const [mesh,riser]=model.children;
  const top=new Box3().setFromObject(mesh).max.y;
  assert.ok(new Box3().setFromObject(riser).min.y>top);
  assert.equal(mesh.material.roughness,.35);
  const hit=(x,from,dy)=>new Raycaster(new Vector3(mesh.position.x+x,from,mesh.position.z),
    new Vector3(0,dy,0)).intersectObject(mesh)[0];
  assert.equal(hit(0,3,-1),undefined);
  const front=hit(1,3,-1),back=hit(1,-3,1);
  assert.ok(front.uv.x<.70&&back.uv.x>=.70);
  assert.ok(Math.abs(mesh.geometry.boundingBox.getCenter(new Vector3()).length())<1e-6);
  for(const part of model.children){
    const uv=part.geometry.attributes.uv;
    assert.ok(uv.array.every(v=>v>0&&v<1));
  }
  assert.throws(()=>profileScene([{...finish,shapes:[post],bevel:1}]),/倒角/);
});

test('a curved profile shares shading normals across the UV cuts while the cap stays flat',()=>{
  const disc=new Shape();
  disc.absarc(0,0,10,0,Math.PI*2,false);
  const [part]=profileScene([{name:'Round cap',color:new Color('white'),base:0,depth:4,
    bevel:0,metalness:.75,roughness:.25,shapes:[disc]}]).children;
  const {position,normal}=part.geometry.attributes;
  const sideNormals=new Map();
  let seams=0,flat=0;
  for(let i=0;i<position.count;i++){
    const n=new Vector3().fromBufferAttribute(normal,i);
    if(Math.abs(n.y)>.9){assert.equal(Math.abs(n.y),1);flat++;continue;}
    const key=new Vector3().fromBufferAttribute(position,i).toArray().map(v=>v.toFixed(5)).join(',');
    if(sideNormals.has(key)){assert.ok(n.distanceTo(sideNormals.get(key))<1e-5);seams++;}
    sideNormals.set(key,n);
  }
  assert.ok(flat>0&&seams>3);
});

test('a pitched round housing has a curved face, outward normals and a continuous meridian',()=>{
  const outline=new Shape();
  outline.absellipse(0,0,6,3,0,Math.PI*2,false,0);
  const finish={name:'Lens',color:new Color('#304552'),base:12,depth:2,metalness:.4,roughness:.18,bevel:0,form:'dome',pitch:90};
  const model=profileScene([{...finish,shapes:[outline]}]);
  model.updateMatrixWorld(true);
  const [lens]=model.children;
  function frontAt(x){
    return new Raycaster(new Vector3(x,.037,3),new Vector3(0,0,-1)).intersectObject(lens)[0];
  }
  const centre=frontAt(.04),rim=frontAt(1.6);
  assert.ok(centre.point.z>rim.point.z+.1);
  assert.ok(centre.normal.z>.98&&rim.normal.x>.12);
  const {position,normal,uv}=lens.geometry.attributes;
  const seam=new Map();
  let pairs=0;
  for(let i=0;i<position.count;i++){
    if(Math.abs(uv.getX(i)-.01)>1e-5&&Math.abs(uv.getX(i)-.99)>1e-5)continue;
    const point=new Vector3().fromBufferAttribute(position,i).toArray().map(v=>v.toFixed(5)).join(',');
    const direction=new Vector3().fromBufferAttribute(normal,i);
    if(seam.has(point)){assert.ok(direction.distanceTo(seam.get(point))<1e-5);pairs++;}
    seam.set(point,direction);
  }
  assert.ok(pairs>=20);
  outline.holes.push(new Path());
  assert.throws(()=>profileScene([{...finish,shapes:[outline]}]),/无孔/);
});

test('SVG GLB preserves UV islands, typed indices, material color and local axes from the preview',async()=>{
  function triangle(x){
    const shape=new Shape();
    shape.moveTo(x,0);shape.lineTo(x+2,0);shape.lineTo(x,2);shape.closePath();
    return shape;
  }
  const ring=new Shape();
  for(let i=0;i<2700;i++){
    const angle=i*2*Math.PI/2700;
    ring[i===0?'moveTo':'lineTo'](10*Math.cos(angle),10*Math.sin(angle));
  }
  ring.closePath();
  const finish={color:new Color('white'),metalness:0,roughness:.3,base:0,depth:2,bevel:0};
  const parts=[
    {...finish,name:'检修盖',color:new Color('#c67340'),metalness:.63,bevel:.13,shapes:[triangle(12),triangle(16)]},
    {...finish,name:'Dome',form:'dome',shapes:[ring]},
    {...finish,name:'Marker',shapes:[triangle(20)]}
  ];
  const [pair,dome,marker]=profileScene(parts).children;
  const {position,uv}=pair.geometry.attributes;
  const x=position.array.filter((_value,i)=>i%3===0);
  const mid=(Math.min(...x)+Math.max(...x))/2;
  for(let i=0;i<x.length;i++)assert.equal(uv.getX(i)<.5,x[i]<mid);
  assert.ok(dome.geometry.attributes.position.count>65535);
  assert.ok(dome.geometry.index.array instanceof Uint32Array);
  assert.ok(dome.geometry.index.array.some(i=>i>=65535));
  assert.ok(marker.geometry.index.array instanceof Uint16Array);
  const original=pair.geometry.attributes.position.array.slice();
  profileScene([{...parts[0],depth:4}]);
  assert.deepEqual(pair.geometry.attributes.position.array,original);
  assert.throws(()=>profileScene([{...parts[0],shapes:[triangle(1e40)]}]),/零面积轮廓/);

  const file=profileFile(parts,'轮廓旧稿.SVG');
  assert.equal(file.name,'轮廓旧稿.glb');
  assert.equal(file.type,'model/gltf-binary');
  const glb=Buffer.from(await file.arrayBuffer()),jsonEnd=20+glb.readUInt32LE(12);
  assert.equal(glb.subarray(0,4).toString(),'glTF');
  assert.equal(glb.readUInt32LE(4),2);
  assert.equal(glb.readUInt32LE(8),glb.length);
  assert.equal(glb.subarray(16,20).toString(),'JSON');
  assert.equal(glb.subarray(jsonEnd+4,jsonEnd+8).toString(),'BIN\0');
  assert.equal(glb.readUInt32LE(jsonEnd),glb.length-jsonEnd-8);
  const doc=JSON.parse(glb.subarray(20,jsonEnd));
  assert.deepEqual(doc.scenes[doc.scene].nodes,[0]);
  assert.deepEqual(doc.nodes[0].children,[1,2,3]);
  for(const [i,mesh] of [pair,dome,marker].entries()){
    const node=doc.nodes[i+1],primitive=doc.meshes[node.mesh].primitives[0];
    assert.equal(node.name,mesh.name);
    assert.deepEqual(node.matrix?.slice(12,15)??[0,0,0],mesh.position.toArray());
    const pbr=doc.materials[primitive.material].pbrMetallicRoughness;
    assert.equal(doc.materials[primitive.material].name,parts[i].name);
    assert.deepEqual(pbr.baseColorFactor??[1,1,1,1],[...parts[i].color.toArray(),1]);
    assert.equal(pbr.metallicFactor,parts[i].metalness);
    assert.equal(pbr.roughnessFactor,parts[i].roughness);
    const views=[
      [primitive.attributes.POSITION,mesh.geometry.attributes.position,5126],
      [primitive.attributes.NORMAL,mesh.geometry.attributes.normal,5126],
      [primitive.attributes.TEXCOORD_0,mesh.geometry.attributes.uv,5126],
      [primitive.indices,mesh.geometry.index,i===1?5125:5123]
    ];
    for(const [index,{array,count},kind] of views){
      const accessor=doc.accessors[index],view=doc.bufferViews[accessor.bufferView];
      assert.equal(accessor.componentType,kind);
      assert.equal(accessor.count,count);
      assert.equal(view.byteOffset%4,0);
      assert.equal(view.byteLength,array.byteLength);
      const start=jsonEnd+8+view.byteOffset;
      assert.deepEqual(glb.subarray(start,start+view.byteLength),Buffer.from(array.buffer,array.byteOffset,array.byteLength));
    }
  }
});

test('streamed OBJ inspection keeps legacy labels, split Unicode and complete face UV references',async()=>{
  const coordinates=[
    'v 0 0 0','v 1 0 0','v 0 1 0','vt 0 0','vt 1 0','vt 0 1'
  ].join('\r\n')+'\r\n';
  const prefix=coordinates+'f 1/1 2/2 3/3\r\n';
  const material='usemtl "';
  // End the first 256 KiB chunk in the middle of the first CJK character.
  const gap='\n'.repeat(256*1024-Buffer.byteLength(prefix+material)-1);
  const utf8=new File([prefix,gap,material,'机翼#表面" # 注释\r\nf -3/-3 -2/-2 \\\r\n -1/-1\r\n',
    'usemtl 支架\r\nf 1 2 3\r\n'],'分段.obj');
  const legacy=new File([coordinates,material,Buffer.from('bbfad2ed23b1edc3e6','hex'),'" # comment\r\nf 1/1 2/2 3/3\r\n'],'旧稿.obj');
  const [split,gb]=await Promise.all([inspectObj(utf8),inspectObj(legacy)]);
  assert.deepEqual(split,[['默认材质','默认材质'],['机翼#表面','机翼#表面']]);
  assert.deepEqual(gb,[['机翼#表面','机翼#表面']]);
  const continuedFace='f 1/1 2/2 \\\r';
  const lineGap='\n'.repeat(256*1024-Buffer.byteLength(coordinates+continuedFace));
  const splitNewline=new File([coordinates,lineGap,continuedFace,'\n3/3\r\n'],'分段换行.obj');
  assert.deepEqual(await inspectObj(splitNewline),[['默认材质','默认材质']]);
  await assert.rejects(inspectObj(new File([coordinates,'f 1/1 2/2 3/4'],'bad.obj')),/编号超出范围/);
  await assert.rejects(inspectObj(new File([coordinates,'f 1/1 2/2 3 # mixed'],'mixed.obj')),/UV 引用不完整/);
  await assert.rejects(inspectObj(new File([coordinates,'f 1/1 2/2 \\\r\n'],'pending.obj')),/续行不完整/);
  assert.deepEqual(await inspectObj(new File([coordinates,'f 1 2 3'],'no-uv.obj')),[]);
  await assert.rejects(inspectObj(new File([coordinates],'empty.obj')),/没有网格面/);
});

test('shared instances copy only edited geometry and rejoin on undo',()=>{
  const root=new Group(),geo=new BufferGeometry().setAttribute('position',new Float32BufferAttribute([0,0,0,1,0,0,0,1,0],3));
  const a=new Mesh(geo),b=new Mesh(geo);
  root.add(a,b);
  applyModelState(root,null);
  assert.equal(a.geometry,b.geometry);
  for(const mesh of [0,1]){
    applyModelState(root,{steps:[{type:'vertexPositions',targets:[{mesh,vertices:[0],positions:[2,3,4]}]}]});
    assert.equal(root.children[mesh].geometry.attributes.position.getX(0),2);
    assert.equal(root.children[1-mesh].geometry,geo);
    assert.equal(geo.attributes.position.getX(0),0);
    applyModelState(root,null);
    assert.equal(a.geometry,b.geometry);
  }
});
