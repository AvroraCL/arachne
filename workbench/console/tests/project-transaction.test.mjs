import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {crc32,deflateSync} from 'node:zlib';
import {paintToolsPath} from '../paint-tools.mjs';
import {callProjectStorage,checkProjectPngSnapshot,listProjectRecords,publishProjectPreparedAssets,
  publishProjectFont,validProjectFont,publishNewProject,recoverProjectTransaction,
  readProjectRecord,readProjectRecordBytes,readProjectSnapshotRecord,readProjectHead,readProjectRevision,replaceJsonFile,saveProjectTransaction} from '../project-transaction.mjs';

const before={id:'p',revision:3,paint:{layers:[]}};
const after={id:'p',revision:4,paint:{layers:[{id:'stroke'}]}};
const history={undo:[{id:'p',paint:{layers:[]}}],redo:[]};

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'阿拉克涅 保存-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'project.json'),JSON.stringify(before));
  fs.writeFileSync(path.join(dir,'history.json'),JSON.stringify({undo:[],redo:[]}));
  return {dir,read:name=>JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'))};
}

// Lay out exactly the files a terminated save would leave. Native operations
// cannot be interrupted by monkey-patching Node's filesystem methods.
function interruptedSave(dir,next=after,{published=true,historyMoved=false,draft=false}={}){
  const stage='.save-Ab1xyz',staging=path.join(dir,stage);
  fs.mkdirSync(staging);
  const documents={'history.json':JSON.stringify(history)+'\n','project.json':JSON.stringify(next,null,2)+'\n'};
  const files={};
  for(const [name,bytes] of Object.entries(documents)){
    fs.writeFileSync(path.join(staging,name),bytes);
    files[name]=createHash('sha256').update(bytes).digest('hex');
  }
  fs.writeFileSync(path.join(published?dir:staging,'.save-pending.json'),JSON.stringify({version:1,stage,files,...(draft?{draft:true}:{})}));
  if(historyMoved)fs.renameSync(path.join(staging,'history.json'),path.join(dir,'history.json'));
}

test('project and undo history are recovered together after the process exits between replacements',t=>{
  const {dir,read}=fixture(t);
  interruptedSave(dir,after,{historyMoved:true});
  assert.deepEqual(read('project.json'),before);
  assert.deepEqual(read('history.json'),history);
  assert.equal(recoverProjectTransaction(dir),true);
  assert.deepEqual(read('project.json'),after);
  assert.deepEqual(read('history.json'),history);
  assert.equal(recoverProjectTransaction(dir),false);
  assert.deepEqual(fs.readdirSync(dir).sort(),['history.json','project.json']);
});

test('interrupted draft recovery never replaces the formal project',t=>{
  const {dir,read}=fixture(t);
  interruptedSave(dir,after,{historyMoved:true,draft:true});
  assert.equal(recoverProjectTransaction(dir),true);
  assert.deepEqual(read('project.json'),before);
  assert.deepEqual(read('project-draft.json'),after);
  assert.deepEqual(read('history.json'),history);
  assert.equal(recoverProjectTransaction(dir),false);
});

test('a process exit before publishing keeps both previously saved files',t=>{
  const {dir,read}=fixture(t);
  interruptedSave(dir,after,{published:false});
  assert.equal(recoverProjectTransaction(dir),false);
  assert.deepEqual(read('project.json'),before);
  assert.deepEqual(read('history.json'),{undo:[],redo:[]});
  saveProjectTransaction(dir,after,history);
  assert.deepEqual(read('project.json'),after);
  assert.deepEqual(read('history.json'),history);
});

test('recovery refuses a corrupted replacement before changing either destination',t=>{
  const {dir,read}=fixture(t);
  interruptedSave(dir);
  const record=read('.save-pending.json');
  fs.writeFileSync(path.join(dir,record.stage,'project.json'),'{bad}');
  assert.throws(()=>recoverProjectTransaction(dir),{code:'EINVALIDPROJECT',status:422});
  assert.deepEqual(read('project.json'),before);
  assert.deepEqual(read('history.json'),{undo:[],redo:[]});
});

test('a failed project replacement leaves a journal that can finish the save',t=>{
  const {dir,read}=fixture(t);
  fs.renameSync(path.join(dir,'project.json'),path.join(dir,'old.json'));
  fs.mkdirSync(path.join(dir,'project.json'));
  assert.throws(()=>saveProjectTransaction(dir,after,history));
  assert.equal(fs.existsSync(path.join(dir,'.save-pending.json')),true);
  assert.deepEqual(read('old.json'),before);
  assert.deepEqual(read('history.json'),history);
  fs.rmdirSync(path.join(dir,'project.json'));
  assert.equal(recoverProjectTransaction(dir),true);
  assert.deepEqual(read('project.json'),after);
  assert.deepEqual(read('history.json'),history);
  assert.deepEqual(fs.readdirSync(dir).sort(),['history.json','old.json','project.json']);
});

test('a new project publishes its assets and initial history in one rename',t=>{
  const projects=fs.mkdtempSync(path.join(os.tmpdir(),'阿拉克涅 副本-'));
  t.after(()=>fs.rmSync(projects,{recursive:true,force:true}));
  const stage=fs.mkdtempSync(path.join(projects,'.new-project-'));
  fs.mkdirSync(path.join(stage,'assets'));
  fs.writeFileSync(path.join(stage,'assets','mark.png'),'registered bytes');
  const document={...before,id:'new-project',revision:0};
  const destination=path.join(projects,document.id);
  fs.writeFileSync(path.join(stage,'project.json'),'occupied');
  assert.throws(()=>publishNewProject(projects,path.basename(stage),document),{code:'EEXIST'});
  assert.equal(fs.existsSync(destination),false);
  assert.equal(fs.readFileSync(path.join(stage,'project.json'),'utf8'),'occupied');
  fs.unlinkSync(path.join(stage,'project.json'));
  fs.unlinkSync(path.join(stage,'history.json'));
  publishNewProject(projects,path.basename(stage),document);
  assert.deepEqual(fs.readdirSync(projects),[document.id]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destination,'project.json'))),document);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destination,'history.json'))),{undo:[],redo:[]});
  assert.equal(fs.readFileSync(path.join(destination,'assets','mark.png'),'utf8'),'registered bytes');
});

test('project catalog preserves ordering and isolates missing or corrupt project files',t=>{
  const projects=fs.mkdtempSync(path.join(os.tmpdir(),'阿拉克涅 列表-'));
  t.after(()=>fs.rmSync(projects,{recursive:true,force:true}));
  const files={
    newer:JSON.stringify({id:'newer',name:'较新',source:{material:'机翼'},revision:2}),
    older:JSON.stringify({id:'older',name:'较早',source:{},revision:null}),
    torn:'{"name":',
    mismatch:JSON.stringify({id:'other',name:'不匹配',source:{}}),
    badSource:JSON.stringify({id:'badSource',name:'无模型',source:[]}),
    badPending:JSON.stringify({id:'badPending',name:'损坏的恢复记录',source:{}}),
  };
  for(const [id,bytes] of Object.entries(files)){
    const folder=path.join(projects,id);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder,'project.json'),bytes);
  }
  const pending=path.join(projects,'badPending','.save-pending.json');
  fs.writeFileSync(pending,'{"files":');
  const newer=path.join(projects,'newer');
  interruptedSave(newer,{...JSON.parse(files.newer),revision:3},{historyMoved:true});
  const summary=listProjectRecords(projects,false);
  assert.deepEqual(summary.map(({id})=>id).sort(),['newer','older']);
  assert.ok(summary[0].created<=summary[1].created);
  const {created,...newerRecord}=summary.find(({id})=>id==='newer');
  assert.deepEqual(newerRecord,{id:'newer',name:'较新',revision:3});
  assert.ok(Math.abs(created-fs.statSync(newer).birthtimeMs)<1);
  assert.equal(summary.find(({id})=>id==='older').revision,null);
  assert.deepEqual(listProjectRecords(projects,true).find(({id})=>id==='newer').source,{material:'机翼'});
  assert.equal(fs.existsSync(path.join(newer,'.save-pending.json')),false);
  assert.equal(fs.readFileSync(pending,'utf8'),'{"files":');
});

test('opening a project recovers its revision and resolves the original asset paths',t=>{
  const {dir}=fixture(t),projects=path.join(dir,'projects');
  const project=path.join(projects,'p');
  fs.mkdirSync(project,{recursive:true});
  const relative='models/原模型.glb',layout={windows:process.platform==='win32',workspace:dir,cwd:dir,roots:[],files:{}};
  const bytes={id:'p',name:'试验工程',workflowType:'pbr_paint',revision:3,source:{legacy:true,reviewSource:'arachne-package:/'+relative}};
  fs.writeFileSync(path.join(project,'project.json'),JSON.stringify(bytes));
  interruptedSave(project,{...bytes,revision:4},{historyMoved:true});
  assert.equal(readProjectRevision(projects,'p',layout),4);
  assert.deepEqual(readProjectHead(projects,'p',layout),{value:4,paint:true});
  const expected={
    ...bytes,revision:4,source:{...bytes.source,reviewSource:path.join(dir,'models','原模型.glb')},
  };
  assert.deepEqual(readProjectRecord(projects,'p',layout),expected);
  assert.deepEqual(JSON.parse(readProjectRecordBytes(projects,'p',layout)),expected);
  const file=path.join(project,'project.json');
  const pending=path.join(project,'.save-pending.json');
  const decimal=JSON.stringify({...bytes,revision:4}).replace('"revision":4','"revision":4.0');
  fs.writeFileSync(file,decimal);
  const snapshot=readProjectSnapshotRecord(projects,'p',layout);
  assert.deepEqual(snapshot.head,{revision:'4',paint:true});
  assert.deepEqual(snapshot.bytes,readProjectRecordBytes(projects,'p',layout));
  assert.match(snapshot.bytes.toString(),/"revision":4\.0/);
  for(const read of [readProjectRecord,readProjectRecordBytes,readProjectSnapshotRecord,readProjectRevision]){
    assert.throws(()=>read(projects,'missing',layout),{status:404,code:'ENOENT'});
    assert.throws(()=>read(projects,'../p',layout),/工程 ID 无效/);
    fs.writeFileSync(pending,'{"files":');
    assert.throws(()=>read(projects,'p',layout),{status:422,code:'EINVALIDPROJECT'});
    assert.equal(fs.readFileSync(pending,'utf8'),'{"files":');
    fs.unlinkSync(pending);
    fs.writeFileSync(file,'{"id":');
    assert.throws(()=>read(projects,'p',layout),{status:422,code:'EINVALIDPROJECT'});
    fs.writeFileSync(file,JSON.stringify({...bytes,source:{reviewSource:'arachne-package:/../escape.glb'}}));
    assert.throws(()=>read(projects,'p',layout),/登记路径无效/);
  }
  fs.writeFileSync(file,JSON.stringify({...bytes,revision:null}));
  assert.equal(readProjectRevision(projects,'p',layout),null);
  fs.writeFileSync(file,JSON.stringify({...bytes,revision:undefined}));
  assert.equal(readProjectRevision(projects,'p',layout),undefined);
});

test('a failed JSON replacement preserves the previous document and discards temporary data',t=>{
  const {dir}=fixture(t);
  const folder=path.join(dir,'工作区 设置');
  const file=path.join(folder,'布局.json');
  const first={name:'建模',opacity:.75},second={name:'绘制',opacity:.25};
  replaceJsonFile(file,first);
  const blocked=path.join(folder,'其他布局.json');
  fs.mkdirSync(blocked);
  fs.writeFileSync(path.join(blocked,'previous.json'),JSON.stringify(first));
  assert.throws(()=>replaceJsonFile(blocked,second));
  assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(first,null,2)+'\n');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(blocked,'previous.json'),'utf8')),first);
  assert.deepEqual(fs.readdirSync(folder).sort(),['其他布局.json','布局.json']);
  replaceJsonFile(file,second);
  assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(second,null,2)+'\n');
});

test('the operation log appends compatible JSON lines for edits and undo',t=>{
  const {dir}=fixture(t);
  const file=path.join(dir,'operations.jsonl');
  const initial='{"revision":2,"time":"2026-11-28T00:00:00Z","summary":"导入"}\n';
  fs.writeFileSync(file,initial);
  const time='2026-12-01T00:00:00Z';
  const edit={summary:[{op:'image',target:'蒙版',x:.25}]};
  const undo={summary:'undo',steps:2};
  for(const [revision,operation] of [[3,edit],[4,undo]]){
    assert.equal(callProjectStorage(dir,'operation',[revision,time,operation]),true);
  }
  const appended=fs.readFileSync(file,'utf8');
  assert.ok(appended.startsWith(initial));
  assert.deepEqual(appended.slice(initial.length).trimEnd().split('\n').map(line=>JSON.parse(line)),
    [{revision:3,time,...edit},{revision:4,time,...undo}]);
});

function pngFixtures(pixels=deflateSync(Buffer.from([0,128])),width=1,height=1){
  const signature=Buffer.from('89504e470d0a1a0a','hex');
  const chunk=(kind,bytes)=>{
    const start=Buffer.alloc(8),sum=Buffer.alloc(4);
    start.writeUInt32BE(bytes.length);start.write(kind,4);
    sum.writeUInt32BE(crc32(bytes,crc32(start.subarray(4))));
    return Buffer.concat([start,bytes,sum]);
  };
  const header=Buffer.from('00000001000000010800000000','hex');
  header.writeUInt32BE(width,0);
  header.writeUInt32BE(height,4);
  const image=Buffer.concat([signature,chunk('IHDR',header),chunk('IDAT',pixels.subarray(0,2)),
    chunk('IDAT',pixels.subarray(2)),chunk('IEND',Buffer.alloc(0))]);
  return image;
}

function prepareUpload(dir,command,input,...args){
  const folder=fs.mkdtempSync(path.join(dir,'.file-import-'));
  const staging=path.basename(folder);
  // Rust can reject a malformed PNG header before a large pipe write finishes.
  // Feed large fixtures from a file so spawnSync captures the child's actual
  // exit code and diagnostic instead of EPIPE (Unix) or EOF (Windows).
  const options={encoding:'utf8',windowsHide:true};
  const source=folder+'.stdin';
  let fd,result;
  try{
    if(Buffer.byteLength(input)>64*1024){
      fs.writeFileSync(source,input,{flag:'wx'});
      fd=fs.openSync(source,'r');
      options.stdio=[fd,'pipe','pipe'];
    }else options.input=input;
    result=spawnSync(paintToolsPath(),[command,folder,...args],options);
  }finally{
    if(fd!==undefined){
      fs.closeSync(fd);
      fs.unlinkSync(source);
    }
  }
  if(result.error)throw result.error;
  assert.ok(result.status===0||result.status===1,
    `${command} exited abnormally: ${result.signal??result.status} ${result.stderr}`);
  return {folder,staging,asset:result.status===0?JSON.parse(result.stdout):undefined,error:result.stderr};
}

test('embedded SVG images retain exact bytes and reject malformed pixels even with valid CRCs',t=>{
  const {dir}=fixture(t),image=pngFixtures();
  const saved=prepareUpload(dir,'prepare-svg-png',image.toString('base64'));
  const id=createHash('sha256').update(image).digest('hex');
  assert.deepEqual(saved.asset,{id,width:1,height:1});
  assert.deepEqual(fs.readFileSync(path.join(saved.folder,'prepared','paint-'+id+'.png')),image);
  for(const stream of [Buffer.of(1,2,3,4),deflateSync(Buffer.of(0)),deflateSync(Buffer.of(9,255))]){
    const invalid=prepareUpload(dir,'prepare-svg-png',pngFixtures(stream).toString('base64'));
    assert.equal(invalid.asset,undefined);
    assert.match(invalid.error,/内嵌 PNG/);
  }
});

test('PNG intake preserves the asset digest, validates CRC and refuses partial or oversized uploads',t=>{
  const {dir}=fixture(t),image=pngFixtures(),sha256=createHash('sha256').update(image).digest('hex');
  const input=image.toString('base64url').replace(/.{20}/g,'$&\n');
  const upload=prepareUpload(dir,'prepare-png-upload',input);
  assert.deepEqual(upload.asset,{id:sha256,width:1,height:1});
  assert.deepEqual(fs.readFileSync(path.join(upload.folder,'prepared','paint-'+sha256+'.png')),image);
  const binary=prepareUpload(dir,'prepare-binary-png',image);
  assert.deepEqual(binary.asset,upload.asset);
  assert.deepEqual(fs.readFileSync(path.join(binary.folder,'prepared','paint-'+sha256+'.png')),image);
  const corrupt=Buffer.from(image);
  corrupt[41]^=1;
  for(const bytes of [corrupt,image.subarray(0,-1),Buffer.concat([image,Buffer.of(0)]),Buffer.alloc(128*1024)]){
    const failure=prepareUpload(dir,'prepare-png-upload',bytes.toString('base64'));
    assert.equal(failure.asset,undefined);
    assert.match(failure.error,/完整的 PNG/);
    const raw=prepareUpload(dir,'prepare-binary-png',bytes);
    assert.equal(raw.asset,undefined);
    assert.match(raw.error,/完整的 PNG/);
  }
  // A zero-filled input fails at the signature, before the size guard runs.
  const oversized=Buffer.alloc(24*1024*1024+1);
  image.copy(oversized);
  assert.match(prepareUpload(dir,'prepare-png-upload',oversized.toString('base64')).error,/24 MiB/);
  assert.match(prepareUpload(dir,'prepare-binary-png',oversized).error,/文件容量/);
});

test('file-backed PNG stdin preserves large valid binary and base64 payloads on Windows',t=>{
  const {dir}=fixture(t);
  const image=pngFixtures(deflateSync(Buffer.alloc(257*256),{level:0}),256,256);
  assert.ok(image.length>64*1024);
  const id=createHash('sha256').update(image).digest('hex');
  for(const [command,input] of [['prepare-binary-png',image],['prepare-png-upload',image.toString('base64')]]){
    const result=prepareUpload(dir,command,input);
    assert.deepEqual(result.asset,{id,width:256,height:256});
    assert.deepEqual(fs.readFileSync(path.join(result.folder,'prepared','paint-'+id+'.png')),image);
    assert.equal(fs.existsSync(result.folder+'.stdin'),false);
  }
});

test('PNG assets are installed atomically, can repair existing files, and verify snapshot headers',t=>{
  const {dir}=fixture(t),image=pngFixtures();
  const prepare=()=>prepareUpload(dir,'prepare-png-upload',image.toString('base64'));
  const first=prepare(),entry=first.asset;
  entry.file='paint-'+entry.id+'.png';
  const install=(upload,existing,file=entry.file)=>publishProjectPreparedAssets(dir,upload.staging,[[entry.id,file,existing]]);
  const destination=path.join(dir,'assets',entry.file);
  assert.equal(install(first,false),true);
  assert.deepEqual(fs.readFileSync(destination),image);
  const second=prepare();
  assert.equal(install(second,false,'../other.png'),undefined);
  assert.equal(checkProjectPngSnapshot(dir,'../bad',true),'invalidId');
  assert.equal(checkProjectPngSnapshot(dir,entry.id,true),'invalidPng');
  assert.equal(install(second,true),true);
  fs.unlinkSync(destination);
  fs.mkdirSync(destination);
  const blocked=path.join(destination,'keep');
  fs.writeFileSync(blocked,'previous content');
  assert.throws(()=>install(second,false));
  assert.equal(fs.readFileSync(blocked,'utf8'),'previous content');
  assert.ok(!fs.readdirSync(dir).some(name=>name.startsWith('.save-')));
  fs.rmSync(destination,{recursive:true});
  fs.writeFileSync(destination,'damaged');
  assert.equal(install(second,true),true);
  assert.deepEqual(fs.readFileSync(destination),image);
  fs.unlinkSync(destination);
  assert.equal(checkProjectPngSnapshot(dir,entry.id,true),'missing');
  const matching=Buffer.from(image.subarray(0,26));
  matching.writeUInt32BE(4096,16);matching.writeUInt32BE(4096,20);
  fs.writeFileSync(destination,matching);
  assert.equal(checkProjectPngSnapshot(dir,entry.id,true),'ready');
  matching[25]=6;
  fs.writeFileSync(destination,matching);
  assert.equal(checkProjectPngSnapshot(dir,entry.id,true),'invalidPng');
  assert.equal(checkProjectPngSnapshot(dir,entry.id,false),'ready');
});

test('project font intake preserves metadata and restores the registered filename',t=>{
  const {dir}=fixture(t);
  const bytes=fs.readFileSync(new URL('../public/fonts/ibm-plex-mono/IBMPlexMono-Bold.ttf',import.meta.url));
  const prepare=(name,input=bytes)=>prepareUpload(dir,'prepare-font-upload',input.toString('base64'),name);
  const source=prepare('Plex “粗体” "等宽".TTF');
  const {id,...entry}=source.asset;
  assert.equal(id,createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(entry,{file:'font-'+id+'.ttf',family:'IBM Plex Mono',style:'Bold',weight:700,italic:false,weights:[[700,'Bold']]});
  assert.equal(validProjectFont(id,entry),true);
  assert.equal(validProjectFont(id,{...entry,weights:[[400,'Regular']]}),undefined);
  assert.equal(validProjectFont(id,{...entry,extra:true}),undefined);
  assert.match(prepare('损坏.ttf',bytes.subarray(0,12)).error,/无法读取该字体的家族/);
  assert.match(prepare('错误.png').error,/请选择有效的 TTF 或 OTF/);
  const legacyFile='font-'+id+'.otf';
  assert.equal(validProjectFont(id,{...entry,file:legacyFile}),true);
  const publish=(destination,existing)=>publishProjectFont(dir,{
    staging:source.staging,id,source:entry.file,destination,existing
  });
  assert.equal(publish('../font.ttf',false),undefined);
  assert.equal(publish(legacyFile,true),true);
  assert.ok(fs.readFileSync(path.join(dir,'assets',legacyFile)).equals(bytes));
  assert.ok(!fs.existsSync(path.join(dir,'assets',entry.file)));
});
