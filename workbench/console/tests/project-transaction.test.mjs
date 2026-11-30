import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {callProjectFileKernel,listProjectRecords,publishNewProject,recoverProjectTransaction,replaceJsonFile,saveProjectTransaction} from '../project-transaction.mjs';

const entry=new URL('../project-transaction.mjs',import.meta.url).href;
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

function crashSave(dir,name){
  const result=spawnSync(process.execPath,['--input-type=module','-e',`
    import fs from 'node:fs';
    import path from 'node:path';
    import {saveProjectTransaction} from ${JSON.stringify(entry)};
    const rename=fs.renameSync;
    fs.renameSync=(from,to)=>{
      if(path.basename(to)===${JSON.stringify(name)})process.exit(41);
      return rename(from,to);
    };
    saveProjectTransaction(${JSON.stringify(dir)},${JSON.stringify(after)},${JSON.stringify(history)});
  `],{encoding:'utf8'});
  assert.equal(result.status,41,result.stderr);
}

test('project and undo history are recovered together after the process exits between replacements',t=>{
  const {dir,read}=fixture(t);
  crashSave(dir,'project.json');
  assert.deepEqual(read('project.json'),before);
  assert.deepEqual(read('history.json'),history);
  assert.equal(recoverProjectTransaction(dir),true);
  assert.deepEqual(read('project.json'),after);
  assert.deepEqual(read('history.json'),history);
  assert.equal(recoverProjectTransaction(dir),false);
  assert.deepEqual(fs.readdirSync(dir).sort(),['history.json','project.json']);
});

test('a process exit before publishing keeps both previously saved files',t=>{
  const {dir,read}=fixture(t);
  crashSave(dir,'.save-pending.json');
  assert.equal(recoverProjectTransaction(dir),false);
  assert.deepEqual(read('project.json'),before);
  assert.deepEqual(read('history.json'),{undo:[],redo:[]});
  saveProjectTransaction(dir,after,history);
  assert.deepEqual(read('project.json'),after);
  assert.deepEqual(read('history.json'),history);
});

test('recovery refuses a corrupted replacement before changing either destination',t=>{
  const {dir,read}=fixture(t);
  crashSave(dir,'history.json');
  const record=read('.save-pending.json');
  fs.writeFileSync(path.join(dir,record.stage,'project.json'),'{bad}');
  assert.throws(()=>recoverProjectTransaction(dir),{code:'EINVALIDPROJECT',status:422});
  assert.deepEqual(read('project.json'),before);
  assert.deepEqual(read('history.json'),{undo:[],redo:[]});
});

test('a failed staged write discards the unpublished transaction and allows a retry',t=>{
  const {dir,read}=fixture(t);
  const write=fs.writeFileSync;
  const fail=t.mock.method(fs,'writeFileSync',(file,...args)=>{
    if(path.basename(file)==='project.json')throw Object.assign(Error('simulated full disk'),{code:'ENOSPC'});
    return write(file,...args);
  });
  assert.throws(()=>saveProjectTransaction(dir,after,history),{code:'ENOSPC'});
  assert.deepEqual(read('project.json'),before);
  assert.deepEqual(read('history.json'),{undo:[],redo:[]});
  assert.deepEqual(fs.readdirSync(dir).sort(),['history.json','project.json']);
  fail.mock.restore();
  saveProjectTransaction(dir,after,history);
  assert.deepEqual(read('project.json'),after);
  assert.deepEqual(read('history.json'),history);
});

test('a new project publishes its assets and initial history in one rename',t=>{
  const projects=fs.mkdtempSync(path.join(os.tmpdir(),'阿拉克涅 副本-'));
  t.after(()=>fs.rmSync(projects,{recursive:true,force:true}));
  const stage=fs.mkdtempSync(path.join(projects,'.new-project-'));
  fs.mkdirSync(path.join(stage,'assets'));
  fs.writeFileSync(path.join(stage,'assets','mark.png'),'registered bytes');
  const document={...before,id:'new-project',revision:0};
  const destination=path.join(projects,document.id);
  const write=fs.writeFileSync;
  const fail=t.mock.method(fs,'writeFileSync',(file,...args)=>{
    if(path.basename(file)==='project.json')throw Object.assign(Error('simulated full disk'),{code:'ENOSPC'});
    return write(file,...args);
  });
  assert.throws(()=>publishNewProject(projects,path.basename(stage),document),{code:'ENOSPC'});
  assert.equal(fs.existsSync(destination),false);
  fail.mock.restore();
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
  };
  for(const [id,bytes] of Object.entries(files)){
    const folder=path.join(projects,id);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder,'project.json'),bytes);
  }
  const entries=[['newer',20],['torn',15],['older',10],['absent',10],['mismatch',5],['badSource',4]];
  const summary=listProjectRecords(projects,entries,false);
  assert.deepEqual(summary,[{id:'older',name:'较早',revision:null,created:10},{id:'newer',name:'较新',revision:2,created:20}]);
  assert.deepEqual(listProjectRecords(projects,entries,true).at(-1).source,{material:'机翼'});
});

test('a failed JSON replacement preserves the previous document and discards temporary data',t=>{
  const {dir}=fixture(t);
  const folder=path.join(dir,'工作区 设置');
  const file=path.join(folder,'布局.json');
  const first={name:'建模',opacity:.75},second={name:'绘制',opacity:.25};
  replaceJsonFile(file,first);
  const rename=fs.renameSync;
  const fail=t.mock.method(fs,'renameSync',(source,target)=>{
    if(target===file)throw Object.assign(Error('simulated rename failure'),{code:'EACCES'});
    return rename(source,target);
  });
  assert.throws(()=>replaceJsonFile(file,second),{code:'EACCES'});
  assert.equal(fs.readFileSync(file,'utf8'),JSON.stringify(first,null,2)+'\n');
  assert.deepEqual(fs.readdirSync(folder),['布局.json']);
  fail.mock.restore();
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
    const input=Buffer.from(JSON.stringify([revision,time,operation]));
    assert.equal(callProjectFileKernel(dir,'project_operation_call',0,input,bytes=>JSON.parse(bytes)),true);
  }
  const appended=fs.readFileSync(file,'utf8');
  assert.ok(appended.startsWith(initial));
  assert.deepEqual(appended.slice(initial.length).trimEnd().split('\n').map(line=>JSON.parse(line)),
    [{revision:3,time,...edit},{revision:4,time,...undo}]);
});
