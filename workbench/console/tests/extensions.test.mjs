import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {paintToolsExecutable} from '../paint-tools.mjs';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs/promises';
import {createTestRun} from './test-run-directory.mjs';
import {openExtensions} from '../extension-manager.mjs';
import {download,sourceUrl} from '../extension-download.mjs';
import {components,makePackage,nativePolicy,releaseExtensions,stagePackages,unpack} from '../extension-package.mjs';
const root=path.resolve(import.meta.dirname,'..');
test('AEP model sources require the active approved digest, declared RPC and exact input schema',async()=>{
  const {modelSource}=await import('../extension-runtime.mjs');
  const manifest=JSON.parse(await fs.readFile(path.resolve(root,'../../plugins/wt-assets/manifest.json')));
  const signal=new AbortController().signal;
  const active={manifest,trusted:false,digest:'current'};
  let enabled=true,reads=0;
  const manager={get:()=>({active}),enabled:()=>enabled,bytes:async()=>{reads++;return {manifest};}};
  const run=patch=>modelSource(manager,{command:'wt-assets.catalog',packageDigest:'current',args:{root:''},...patch},null,signal);
  await assert.rejects(run({}),/信任/);
  active.trusted=true;
  await assert.rejects(run({packageDigest:'stale'}),/信任/);
  await assert.rejects(run({command:'other.model'}),/来源/);
  enabled=false;
  await assert.rejects(run({}),/信任/);
  assert.equal(reads,0);
  enabled=true;
  await assert.rejects(run({args:{root:'',output:'ignored.glb'}}),/参数/);
  await assert.rejects(run({command:'wt-assets.model'}),/参数/);
  assert.equal(reads,2);
});
const manifest={api:1,id:'demo',version:'1.0.0',permissions:['material.read'],name:'Demo',commands:[{id:'inspect',kind:'inspect',label:'Inspect'}]};

test('AEP rejects bad identities, reserved host methods, undeclared permissions and forged edits',async()=>{
  for(const patch of [{id:'../demo'},{api:2},{permissions:[]},{commands:[{id:'x',label:'host',kind:'host'}]},{executable:'a'}])
    await assert.rejects(nativePolicy({manifest:{...manifest,...patch}}));
  const edit={slot:'Base',id:'x',visible:false};
  await assert.rejects(nativePolicy({manifest,edits:[edit]}));
  const writable={...manifest,permissions:['material.read','material.write']};
  for(const extra of [{op:'remove'},{roughness:2},{color:'blue'}])
    await assert.rejects(nativePolicy({manifest:writable,edits:[{...edit,...extra}]}));
  await assert.rejects(nativePolicy({manifest,command:'inspect',args:{path:'/tmp'}}));
});
test('AEP limits signatures and paths before any code is loaded',async()=>{
  const {privateKey}=generateKeyPairSync('ed25519');
  const raw=await makePackage(manifest,root,[],privateKey);
  assert.equal(unpack(raw).signer.length,64);
  const pkg=JSON.parse(raw);
  assert.throws(()=>unpack(raw.replace('Demo','demo')),/摘要/);
  assert.throws(()=>unpack(JSON.stringify({...pkg,signature:'AA=='})),/签名/);
  await assert.rejects(makePackage(manifest,root,['../package.json']));
  assert.throws(()=>sourceUrl('file:///tmp/x'));
  assert.equal(sourceUrl('github:owner/repo/sample.arcplugin'),'https://github.com/owner/repo/releases/latest/download/sample.arcplugin');
});
test('AEP resumes an interrupted transfer only with the matching entity',async()=>{
  await using run=await createTestRun('extension-transfer-');
  const source='https://example.invalid/demo.arcplugin',signal=new AbortController().signal;
  const partial=async()=>({status:200,headers:new Headers({etag:'"a"'}),body:(async function*(){
    yield Buffer.from('first');throw Error('offline');
  })()});
  await assert.rejects(download(source,run.path,signal,partial),/offline/);
  const resumed=await download(source,run.path,signal,async(url,s,h)=>{
    assert.equal(h.Range,'bytes=5-');assert.equal(h['If-Range'],'"a"');
    return new Response('second',{status:206,headers:{etag:'"a"','content-range':'bytes 5-10/11'}});
  });
  assert.equal(resumed,'firstsecond');
  await assert.rejects(download(source,run.path,signal,partial),/offline/);
  const fresh=await download(source,run.path,signal,async(url,s,h)=>{
    if(h.Range)throw Object.assign(Error('invalid range'),{status:416});
    return new Response('new file');
  });
  assert.equal(fresh,'new file');
});
test('AEP staged grants survive restart, bad upgrades leave the active version untouched',async()=>{
  await using run=await createTestRun('extension-state-');
  const reopen=()=>openExtensions(root,run.path);
  let manager=await reopen();
  const raw=await makePackage(manifest,root,[]);
  await manager.manage({action:'install',package:raw});
  const pending=manager.list().plugins.find(p=>p.id==='demo').pending;
  const grant={action:'approve',id:'demo',token:pending.token};
  await assert.rejects(manager.manage(grant));
  await manager.manage(grant,true);
  manager=await reopen();assert.ok(manager.enabled('demo'));
  await assert.rejects(manager.manage({action:'install',package:raw.replace('Demo','Fail')}));
  await assert.rejects(manager.manage(grant,true));
  assert.equal(manager.get('demo').active.digest,pending.digest);
  await manager.manage({action:'remove',id:'demo'});
  assert.ok(manager.enabled('demo'));
  await manager.manage({action:'remove',id:'demo'},true);
  assert.ok(!(await reopen()).enabled('demo'));
});
test('AEP full and lean staging, independent signed component restore and legacy profiles',async()=>{
  await using run=await createTestRun('extension-stage-');
  const {privateKey}=generateKeyPairSync('ed25519');
  const full=path.join(run.path,'full'),lean=path.join(run.path,'lean');
  for(const dir of [full,lean]){
    await fs.mkdir(path.join(dir,'public'),{recursive:true});
    for(const asset of Object.values(components).flat())await fs.copyFile(path.join(root,'public',asset),path.join(dir,'public',asset));
    await stagePackages(root,dir,{lean:dir===lean,platform:'windows-x64'});
    assert.deepEqual(await fs.readdir(path.join(dir,'public')),[]);
    await fs.access(path.join(dir,'plugins/host.mjs'));
  }
  // Linux staging calls the shared function without platform options.
  const portable=path.join(run.path,'portable');
  await stagePackages(root,portable);
  for(const file of ['host.mjs','bundled.mjs','agent/jobs.mjs','blender/index.mjs'])
    await fs.access(path.join(portable,'plugins',file));
  await assert.rejects(fs.access(path.join(portable,'runtime/blender')),{code:'ENOENT'});
  const bytes=await fs.readFile(path.join(root,'public/composition-studio.mjs'));
  const manager=await openExtensions(full,run.path);
  assert.ok(manager.list().setup);
  for(const id of Object.keys(components).filter(id=>id!=='video')){
    assert.equal(manager.enabled(id),false);
    const file=components[id][0];
    await assert.rejects(manager.moduleFile(file));
    await manager.manage({action:'enable',id},true);
    assert.deepEqual(await manager.moduleFile(file),await fs.readFile(path.join(root,'public',file)));
    await manager.manage({action:'disable',id},true);
  }
  assert.equal(manager.list().plugins.some(p=>p.id==='camo'),false);
  assert.equal(manager.camoAdapter,undefined);
  assert.deepEqual((await fs.readdir(path.join(full,'extensions'))).sort(),['catalog.json',...Object.keys(components).map(id=>id+'.arcplugin')].sort());
  assert.deepEqual(await manager.moduleFile('composition-studio.mjs'),bytes);
  // A distributor may make all editors opt-in. Preserve explicit grants across
  // restarts and never silently turn the built-in agent on.
  const catalogFile=path.join(full,'extensions/catalog.json');
  const catalog=JSON.parse(await fs.readFile(catalogFile,'utf8'));
  const editors=path.join(run.path,'community');
  await fs.mkdir(editors);
  await fs.writeFile(catalogFile,JSON.stringify({...catalog,
    video:{...catalog.video,enabledByDefault:false},agent:{...catalog.agent,enabledByDefault:true}}));
  const community=await openExtensions(full,editors);
  assert.deepEqual(community.list().plugins.filter(p=>p.enabled),[]);
  await community.manage({action:'enable',id:'video'},true);
  assert.ok((await openExtensions(full,editors)).enabled('video'));
  await fs.writeFile(catalogFile,JSON.stringify(catalog));
  const legacy=path.join(run.path,'legacy');await fs.mkdir(legacy);
  await fs.writeFile(path.join(legacy,'workbench-settings.json'),JSON.stringify({settings:{preferences:{studio:{camo:false}}}}));
  const old=await openExtensions(full,legacy);
  assert.equal(old.list().setup,false);assert.ok(old.enabled('video'));
  assert.equal(old.enabled('camo'),false);
  await manager.manage({action:'setup',ids:[]},true);
  assert.ok(!manager.enabled('video')&&!manager.enabled('camo'));
  assert.equal(old.enabled('agent'),false);
  assert.equal(manager.enabled('agent'),false);
  assert.ok(manager.get('agent').active);
  await assert.rejects(manager.moduleFile('agent-panel.mjs'));
  await assert.rejects(manager.manage({action:'enable',id:'agent'},false));
  await manager.manage({action:'enable',id:'agent'},true);
  assert.ok((await openExtensions(full,run.path)).enabled('agent'));
  assert.deepEqual(await manager.moduleFile('agent-panel.mjs'),await fs.readFile(path.join(root,'public/agent-panel.mjs')));
  await manager.manage({action:'disable',id:'agent'},true);
  await assert.rejects(manager.moduleFile('agent.css'));
  const minimal=await openExtensions(lean,path.join(run.path,'new-store'));
  assert.ok(!minimal.enabled('video'));
  assert.match(minimal.list().plugins.find(p=>p.id==='video').download,/arachne-stable-windows-x64-video\.arcplugin$/);
  const switched=await openExtensions(lean,run.path);
  assert.equal(switched.list().plugins.find(p=>p.id==='video').installed,false);
  assert.deepEqual(await fs.readdir(path.join(lean,'extensions')),['catalog.json']);
  await releaseExtensions(path.join(full,'extensions'),run.path,privateKey,'test');
  const signed=await fs.readFile(path.join(run.path,'test-video.arcplugin'),'utf8');
  await minimal.manage({action:'install',package:signed});
  const p=minimal.list().plugins.find(p=>p.id==='video').pending;
  await minimal.manage({action:'approve',id:'video',token:p.token},true);
  assert.deepEqual(await minimal.moduleFile('composition-studio.mjs'),bytes);
  await minimal.manage({action:'remove',id:'video'},true);
  await assert.rejects(minimal.moduleFile('composition-studio.mjs'));
});
test('retiring a bundled AEP host preserves the remaining registry, approval state and old records',async()=>{
  await using run=await createTestRun('aep-retired-');
  const base=path.join(run.path,'.extensions');
  await fs.mkdir(base);
  const legacy=JSON.parse(await fs.readFile(new URL('../../../examples/camo-translator/plugin/aep.json',import.meta.url)));
  legacy.version='1.0.0';
  const current=await openExtensions(root,run.path);
  const video=current.get('video').active,agent=current.get('agent').active;
  const state={configured:true,sources:[],installed:{
    video:{active:video,enabled:false},agent:{active:agent,enabled:true},
    camo:{active:{manifest:legacy,source:'bundled'},enabled:true}
  },pending:{}};
  const filename=path.join(base,'registry.json');
  await fs.writeFile(filename,JSON.stringify(state));
  const upgraded=await openExtensions(root,run.path);
  assert.equal(upgraded.list().damaged,false);
  assert.equal(upgraded.enabled('agent'),true);
  assert.equal(upgraded.enabled('video'),false);
  assert.equal(upgraded.get('camo'),undefined);
  assert.equal(await fs.readFile(filename,'utf8'),JSON.stringify(state));
  await upgraded.manage({action:'disable',id:'agent'},true);
  const saved=JSON.parse(await fs.readFile(filename));
  assert.deepEqual(saved.retired.camo.installed,state.installed.camo);
  assert.equal((await openExtensions(root,run.path)).list().damaged,false);
});

test('AEP validates built-in arguments and rejects ambiguous batches before preview',async()=>{
  const tint=JSON.parse(await fs.readFile(path.resolve(root,'../../examples/plugins/tint/manifest.json')));
  const args={slot:'Base',layers:['one'],color:'#2277ee'};
  const check=patch=>nativePolicy({manifest:tint,command:'apply',args:{...args,...patch}});
  await check({});
  for(const layers of [[],[''],[1],['one','one'],Array.from({length:129},(_,i)=>String(i))])
    await assert.rejects(check({layers}),/不同图层/);
  const edit={slot:'Base',id:'one',visible:false};
  await assert.rejects(nativePolicy({manifest:tint,edits:[edit,edit]}),/不同的图层/);
  const result=await nativePolicy({manifest:tint,edits:[edit,{...edit,slot:'Other'}]});
  assert.equal(result.operations.length,2);
  delete tint.commands.find(c=>c.kind==='tint').parameters;
  await assert.rejects(nativePolicy({manifest:tint}),/调色命令/);
});

test('AEP preserves unreadable records and never activates grants during recovery',async()=>{
  await using run=await createTestRun('extension-recovery-');
  const base=path.join(run.path,'.extensions');
  const row={enabled:true,active:{manifest,digest:'f'.repeat(64),source:'local'}};
  for(const raw of ['{"installed":', 'null', '{"installed":[]}', JSON.stringify({
    installed:{wrong:row},pending:{},sources:[]
  })]){
    await fs.mkdir(base);
    await fs.writeFile(path.join(base,'registry.json'),raw);
    await fs.writeFile(path.join(base,'preserve'),'original');
    const manager=await openExtensions(root,run.path);
    assert.ok(manager.list().damaged);
    assert.ok(manager.list().plugins.every(p=>!p.enabled));
    await assert.rejects(manager.manage({action:'recover'}));
    await assert.rejects(manager.manage({action:'restore',id:'video'},true));
    assert.equal(await fs.readFile(path.join(base,'registry.json'),'utf8'),raw);
    const {backup}=await manager.manage({action:'recover'},true);
    assert.equal(await fs.readFile(path.join(run.path,backup,'registry.json'),'utf8'),raw);
    assert.equal(await fs.readFile(path.join(run.path,backup,'preserve'),'utf8'),'original');
    assert.equal(manager.list().damaged,false);
    assert.equal((await openExtensions(root,run.path)).get('demo'),undefined);
  }
});

test('AEP rejects stale review actions and repairs matching bytes without changing grants',async()=>{
  await using run=await createTestRun('extension-repair-');
  const manager=await openExtensions(root,run.path);
  const stage=async version=>{
    const raw=await makePackage({...manifest,version},root,[]);
    await manager.manage({action:'install',package:raw});
    const pending=manager.list().plugins.find(p=>p.id==='demo').pending;
    return {raw,...pending};
  };
  const first=await stage('1.0.0'),second=await stage('1.0.1');
  await assert.rejects(manager.manage({action:'reject',id:'demo',token:first.token},true),/已变化/);
  await assert.rejects(manager.manage({action:'approve',id:'demo',token:first.token},true));
  await manager.manage({action:'approve',id:'demo',token:second.token},true);
  await manager.manage({action:'disable',id:'demo'});
  await manager.manage({action:'lock',id:'demo'},true);
  const before=structuredClone(manager.get('demo'));
  const file=path.join(manager.base,'packages',second.digest+'.arcplugin');
  await fs.writeFile(file,second.raw.replace('Demo','Fail'));
  await assert.rejects(manager.manage({action:'enable',id:'demo'}),/摘要/);
  const repair=await manager.manage({action:'install',package:second.raw});
  assert.equal(repair.repaired,true);
  assert.deepEqual(manager.get('demo'),before);
  await manager.bytes(before.active);
  await assert.rejects(manager.manage({action:'install',package:second.raw}),/已安装/);
  await assert.rejects(manager.manage({action:'install',package:first.raw}),/锁定/);
});

test('AEP never treats a truncated range as complete and rejects unsolicited partial responses',async()=>{
  await using run=await createTestRun('extension-length-');
  const dl=fetcher=>download('https://example.invalid/plugin',run.path,new AbortController().signal,fetcher);
  const etag='"a"';
  const response=(text,range)=>new Response(text,{status:206,headers:{etag,'content-range':range}});
  await assert.rejects(dl(async()=>new Response('abc',{headers:{etag,'content-length':'10'}})),/不完整/);
  await assert.rejects(dl(async()=>response('d','bytes 3-9/10')),/不完整/);
  const complete=await dl(async(url,s,h)=>{
    assert.equal(h.Range,'bytes=4-');
    return response('efghij','bytes 4-9/10');
  });
  assert.equal(complete,'abcdefghij');
  await assert.rejects(dl(async()=>response('abc','bytes 0-2/10')),/完整响应/);
  await assert.rejects(dl(async()=>new Response('abc',{headers:{etag,'content-length':'10'}})),/不完整/);
  await assert.rejects(dl(async(url,s,h)=>response('z',h.Range?'bytes 2-2/3':'bytes 0-0/1')),/完整响应/);
  assert.equal(await dl(async()=>new Response('replacement')),'replacement');
});

const studio=JSON.parse(await fs.readFile(path.resolve(root,'../../examples/plugins/studio/manifest.json')));
const plan=(command,args)=>nativePolicy({manifest:studio,command,args});
const propose=(permissions,kind,args,extra={})=>nativePolicy({
  manifest:{...manifest,permissions:['process',...permissions],executable:'plugin',commands:[{id:'demo',kind:'rpc',label:'Demo'}]},
  command:'demo',args:{},action:{kind,args},...extra
});
test('AEP typed parameters and compatibility checks remain opt-in',async()=>{
  const {compatibility}=await import('../plugins/compatibility.mjs');
  assert.deepEqual(compatibility({minVersion:'0.1.0',platforms:[process.platform],capabilities:['animation.clips']}),[]);
  assert.equal(compatibility({minVersion:'99.0.0',capabilities:['unknown']} ).length,2);
  assert.throws(()=>compatibility({platforms:[]}));
  const response=await plan('array',{node:1,mm:2});
  assert.deepEqual(response.args,{node:1,mm:2,count:2,axis:'X'});
  const rpc=field=>nativePolicy({manifest:{...manifest,executable:'demo.py',permissions:['process'],
    commands:[{id:'run',label:'Run',kind:'rpc',parameters:{mode:field}}]}});
  for(const bad of [{type:'string',selector:'bone'},{type:'number',minimum:4,maximum:3},
    {type:'string',enum:['A','B'],default:'C'},{type:'number',default:'2'}])await assert.rejects(rpc(bad));
});
test('AEP mesh commands constrain both declarative and native proposals',async()=>{
  const args={node:0,axis:'X',count:3,mm:12};
  const grants=['model.read','model.write'];
  const expected=await plan('array',args);
  assert.deepEqual(expected.action.details.operation,{type:'array',...args});
  assert.deepEqual(await propose(grants,'model.array',args),expected);
  await assert.rejects(propose(['model.read'],'model.array',args));
  await assert.rejects(propose(grants,'model.deleteObjects',{}));
  await assert.rejects(propose(grants,'model.array',args,{edits:[]}));
  for(const patch of [{axis:'A'},{node:-1},{count:1.5},{count:129},{mm:0},{index:0}])
    await assert.rejects(propose(grants,'model.array',{...args,...patch}));
  const faces={node:0,primitive:0,triangles:[0,1],mm:1};
  await plan('inset',faces);await plan('extrude',{...faces,mm:-1});
  await assert.rejects(plan('inset',{...faces,triangles:[1,1]}));
  await plan('mirror',{node:0,axis:'Y',mm:0});
});

test('AEP brushes validate coordinates and do not grant general material edits',async()=>{
  const args={slot:'A',layer:'paint',points:[[.1,.2,1]],radius:.02,opacity:1,color:'#000000'};
  await assert.rejects(propose(['material.write'],'paint.stroke',args));
  for(const points of [[],[[2,0]],[[0,0,-1]],[[0]],Array(1025).fill([.3,.5])])
    await assert.rejects(plan('stroke',{...args,points}));
  const {slot,...rest}=args;
  assert.equal((await plan('image',{...rest,document:'canvas'})).action.details.operation.target,'pixels');
  await assert.rejects(propose(['paint.read','paint.write'],'paint.stroke',{...args,color:'invalid'}));
});

test('AEP inserts only well-formed keys on authorized tracks',async()=>{
  const first={frame:1,values:[1,0,0,0,0,0,0,1,0,40,1,0],interpolation:'smooth'};
  const args={track:'camera',target:'view',keys:[first]};
  await plan('keys',args);
  const clips=[{name:'Idle',start:1,end:10}];
  await assert.rejects(propose(['animation.read'],'animation.clips',{clips}));
  await assert.rejects(plan('clips',{clips:[...clips,...clips]}));
  assert.deepEqual((await plan('clips',{clips})).action.details.clips,clips);
  await plan('clips',{clips:[]});
  await plan('keys',{track:'bone',target:'root',keys:[{...first,values:[0,0,0,0,0,0]}]});
  await assert.rejects(plan('keys',{...args,track:'bone'}));
  await plan('keys',{track:'object',target:'*',keys:[{...first,values:[0,0,0,0,0,0,1,1,1]}]});
  await assert.rejects(propose(['animation.read'],'animation.insert',args));
  for(const keys of [[first,first],[{...first,values:[1]}],[{...first,curves:{}}],[{...first,frame:1.2}]])
    await assert.rejects(plan('keys',{...args,keys}));
});

test('AEP render permission is separate from reading and never accepts output paths',async()=>{
  const settings={width:320,height:240,samples:2,device:'auto'};
  await plan('render',settings);
  await assert.rejects(propose(['render.read'],'render.submit',settings));
  await assert.rejects(propose(['render.read','render.run'],'render.submit',{...settings,output:'output.png'}));
  await assert.rejects(plan('status',{job:'../job'}));
});

test('AEP raw mesh access is separate from high-level modeling grants',async()=>{
  const target={node:0,primitive:0},moves=[[0,[.2,0,0]]];
  await assert.rejects(propose(['model.read','model.write'],'mesh.get',target));
  await assert.rejects(propose(['mesh.read'],'mesh.move',{...target,moves}));
  await plan('move',{...target,moves});
  for(const invalid of [[...moves,...moves],[[0,[1,2]]],[[1,[1e10,0,0]]]])
    await assert.rejects(plan('move',{...target,moves:invalid}));
  const mesh={...target,positions:[[0,0,0],[1,0,0],[0,1,0]],uv:[[0,0],[1,0],[0,1]],triangles:[[0,1,2]]};
  await plan('replace',mesh);
  for(const patch of [{triangles:[[0,0,0]]},{uv:[]},{triangles:[[0,1,3]]},{triangles:[[0,1,2],[2,1,0]]}])
    await assert.rejects(plan('replace',{...mesh,...patch}));
});

test('AEP pages preserve global indices across the old mesh ceiling',async()=>{
  const {writer}=await import('../mesh-glb.mjs');
  const {meshWindow}=await import('../extension-mesh.mjs');
  const n=70005,xyz=new Float32Array(n*3),uv=new Float32Array(n*2),faces=new Uint32Array((n-2)*3);
  for(let i=0;i<n;i++){
    xyz[i*3]=i;xyz[i*3+1]=i%2;
    if(i<n-2)faces.set([i,i+1,i+2],3*i);
  }
  const target={node:0,primitive:0},signal=new AbortController().signal;
  const g={buffers:[{}],bufferViews:[],accessors:[],nodes:[{mesh:0}]};
  const w=writer(g,Buffer.alloc(0));
  const attributes={POSITION:w.attribute(xyz,'VEC3',5126),TEXCOORD_0:w.attribute(uv,'VEC2',5126)};
  g.meshes=[{primitives:[{attributes,indices:w.attribute(faces,'SCALAR',5125)}]}];
  await using run=await createTestRun('plugin-pages-');
  const file=path.join(run.path,'large.glb');
  await fs.writeFile(file,w.finish());
  let offset=0,vertices=0,triangles=0;
  do{
    const page=await meshWindow(file,{...target,offset,limit:8192},signal);
    assert.equal(page.positions[0][0],offset);
    assert.deepEqual(page.triangles[0],[offset,offset+1,offset+2]);
    vertices+=page.positions.length;triangles+=page.triangles.length;offset=page.next;
  }while(offset!==null);
  assert.deepEqual([vertices,triangles],[n,n-2]);
  await assert.rejects(meshWindow(file,{...target,offset:n,limit:1},signal));
  await assert.rejects(plan('page',{...target,offset:1,limit:0}));
  const patch={...target,offset:65536,positions:[[1,2,3],[2,3,4]]};
  assert.deepEqual((await plan('patch',patch)).action.details.operation.moves,[[65536,[1,2,3]],[65537,[2,3,4]]]);
  await assert.rejects(propose(['mesh.read'],'mesh.patch',patch));
  await assert.rejects(plan('patch',{...patch,offset:4294967295}));
});

test('AEP brush authors can create presets without receiving painting authority',async()=>{
  const key={id:'dotted',name:'Dotted',settings:[['roundness',20],['pressure',true]]};
  await propose(['brush.read','brush.write'],'brush.create',key);
  for(const settings of [[['roundness',1]],[['grain',5],['grain',10]],[['fake',1]],[['tipAsset','file']]])
    await assert.rejects(plan('preset',{...key,settings}));
  const args={brush:key.id,document:'test',layer:'a',color:'#123456',seed:1,points:[[0,0]]};
  for(const grants of [['brush.read','brush.write'],['paint.read','paint.write']])
    await assert.rejects(propose(grants,'brush.stroke',args));
  await assert.rejects(plan('draw',{...args,seed:-1}));
});

test('AEP external scene delivery needs explicit grants and cannot be chained from RPC',async()=>{
  const renderer=JSON.parse(await fs.readFile(path.resolve(root,'../../examples/plugins/clay/manifest.json')));
  const args={width:320,height:240};
  const validate=manifest=>nativePolicy({manifest,command:'render',args});
  assert.equal((await validate(renderer)).action.write,true);
  for(const omit of renderer.permissions)
    await assert.rejects(validate({...renderer,permissions:renderer.permissions.filter(p=>p!==omit)}));
  await assert.rejects(propose(renderer.permissions.slice(1),'render.external',args));
});

test('AEP only publishes a fully decoded frame of the requested size',async()=>{
  await using run=await createTestRun('extension-frame-');
  const sharp=(await import('sharp')).default;
  const src=path.join(run.path,'frame.png'),out=path.join(run.path,'render.png');
  const png=await sharp({create:{width:160,height:128,channels:4,background:'#123456'}}).png().toBuffer();
  const accept=width=>promisify(execFile)(paintToolsExecutable(),['aep-frame',src,out,String(width),'128']);
  await fs.writeFile(src,png.subarray(0,-16));
  await assert.rejects(accept(160));
  await fs.writeFile(src,png);
  await assert.rejects(accept(161));
  await accept(160);
  assert.deepEqual(await sharp(out).raw().toBuffer(),await sharp(png).raw().toBuffer());
  await assert.rejects(accept(160));
});

test('AEP batch validates the entire take and rejects repeated targets or ungranted files',async()=>{
  const perms=['animation.read','animation.write'];
  const key=values=>({frame:1,values,interpolation:'linear'});
  const face={track:'shape',target:'smile',keys:[key([.2])]};
  const tracks=[face,{track:'bone',target:'head',keys:[key([0,0,0,0,30,0])]}];
  const result=await propose(perms,'animation.batch',{tracks});
  assert.equal(result.action.details.tracks.length,2);
  await assert.rejects(propose(['animation.read'],'animation.batch',{tracks}));
  await assert.rejects(propose(perms,'animation.batch',{tracks:[...tracks,face]}));
  await assert.rejects(propose(perms,'animation.insert',{...face,keys:[key([1.1])]}));
  const run=(name,data,grant=true)=>nativePolicy({manifest:{...manifest,executable:'demo.py',
    permissions:grant?['process','file.input']:['process'],commands:[{id:'read',label:'Read',kind:'rpc',parameters:{clip:'file'}}]},
    command:'read',args:{clip:{name,data}}});
  await run('demo.vpd','YWJj');
  await assert.rejects(run('demo.vpd','YWJj',false));
  await assert.rejects(run('../demo.vpd','YWJj'));
  await assert.rejects(run('demo.vpd','bad!'));
});
