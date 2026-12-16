import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {gzipSync} from 'node:zlib';
import {randomUUID,createHash} from 'node:crypto';
import {createTestRun} from './test-run-directory.mjs';
import {inventory} from '../storage-inventory.mjs';
import {startMaintenance} from '../storage-maintenance.mjs';
import {scratchRoot,openScratch} from '../workbench-scratch.mjs';
import {textureDisk} from '../texture-disk-cache.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function put(file,bytes){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,typeof bytes==='string'||Buffer.isBuffer(bytes)?bytes:JSON.stringify(bytes));
  return file;
}
function fixture(root){
  const folder=path.join(root,'projects','test');
  const doc={id:'test',source:{format:'glb'},assets:{},layers:[]};
  const write=(name,data)=>put(path.join(folder,name),data);
  write('project.json',doc);
  const asset=text=>write('assets/paint-'+hash(text)+'.png',text);
  const model=()=>{
    const id=randomUUID(),dir=path.join(root,'model-sources',id);
    put(path.join(dir,'model.glb'),id);
    put(path.join(dir,'base.png'),'base');
    put(path.join(dir,'metadata.json'),{source_sha256:hash(id),material:'main',uv_before:'hash'});
    put(path.join(dir,'registration.json'),{});
    return dir;
  };
  return {write,asset,model,doc,folder};
}
test('startup rechecks all projects, drafts, jobs, backups and both history stacks',async()=>{
  await using run=await createTestRun('storage-live-');
  const {write,asset,model,doc}=fixture(run.path);
  const dead=asset('gone'),old=model(),shared=model();
  const held=['formal','draft','undo','redo','job','copy','other'].map(asset);
  const service=await startMaintenance(run.path);
  assert.equal((await service.schedule()).count,10);
  await service.stop();
  const bind=(name)=>({...doc,asset:hash(name)});
  write('project.json',bind('formal'));
  write('project-draft.json',bind('draft'));
  write('jobs/123/snapshot.json',bind('job'));
  write('.formal-copies/old.json',bind('copy'));
  put(path.join(run.path,'projects','second','project.json'),{...bind('other'),id:'second',source:{reviewSource:shared+'/model.glb'}});
  const snapshots={};
  for(const side of ['undo','redo']){
    const bytes=Buffer.from(JSON.stringify(bind(side))),key=hash(bytes);
    write('history-snapshots/'+key+'.json.gz',gzipSync(bytes));
    snapshots[side]=[{hash:key}];
  }
  write('history.json',{version:2,undo:[],redo:[],snapshots});
  const next=await startMaintenance(run.path);
  assert.equal((await next.report()).count,0);
  await next.stop();
  for(const file of held.concat(shared))assert.equal(fs.existsSync(file),true);
  for(const file of [dead,old])assert.equal(fs.existsSync(file),false);
});
test('automatic cleanup waits a day and excludes unrecognized, replaced and linked files',async()=>{
  await using run=await createTestRun('storage-age-');
  const {asset,write,model}=fixture(run.path);
  const dead=asset('orphan'),changed=asset('changed'),keep=write('assets/notes.png','original');
  const custom=model();put(path.join(custom,'user.txt'),'mine');
  const linked=asset('linked');fs.linkSync(linked,path.join(run.path,'other'));
  const scan=(mode,ms)=>inventory(run.path,mode,ms);
  assert.equal(scan('review',1).count,2);
  assert.equal(scan('startup',86400000).freed,0);
  fs.writeFileSync(changed,'user replaced this file');
  const check=scan('startup',86400002);
  assert.equal(check.freed,6);
  assert.equal(fs.existsSync(dead),false);
  for(const file of [changed,keep,custom,linked])assert.ok(fs.existsSync(file));
  scan('startup',172800010);
  assert.equal(fs.readFileSync(changed,'utf8'),'user replaced this file');
});
test('incomplete or corrupt recovery state vetoes the entire cleanup plan',async()=>{
  await using run=await createTestRun('storage-hold-');
  const {asset,write}=fixture(run.path);
  const file=asset('keep');
  inventory(run.path,'schedule');
  for(const [name,body] of [['project-draft.json','{'],['.save-pending.json',{}],
    ['history.json',{undo:[],redo:[],snapshots:{undo:[{hash:'a'.repeat(64)}],redo:[]}}],
    ['history-snapshots/'+hash('data')+'.json.gz',gzipSync('{}')]]){
    const broken=write(name,body);
    assert.equal(inventory(run.path,'startup').blocked,true);
    assert.ok(fs.existsSync(file));fs.unlinkSync(broken);
  }
});
test('only stale owned sessions are removed, active and unrelated folders survive',async()=>{
  await using run=await createTestRun('storage-session-');
  const root=run.path,foreign=path.join(root,'.arachne-session-'+randomUUID());
  put(path.join(foreign,'personal.txt'),'keep');
  function stale(pid){
    const id='.arachne-session-'+randomUUID(),folder=path.join(root,id);
    fs.mkdirSync(folder);const st=fs.lstatSync(folder,{bigint:true});
    put(path.join(folder,'.owner-v1'),{pid,id,stamp:st.dev+':'+st.ino+':'+st.birthtimeNs});
    put(path.join(folder,'arachne-extension-abc123','model.glb'),'temp');
    return folder;
  }
  const dead=stale(2147483646),alive=stale(process.pid);
  const close=await openScratch(root);
  const live=scratchRoot();
  put(path.join(live,'arachne-tex-aZ1234','test.png'),'cache');
  await close();
  for(const p of [alive,foreign])assert.ok(fs.existsSync(p));
  for(const p of [dead,live])assert.equal(fs.existsSync(p),false);
});
test('cache budget is shared across past subfolders and can shrink immediately',async()=>{
  await using run=await createTestRun('storage-budget-');
  const root=run.path,sub=path.join(root,'.preview-test');
  fs.mkdirSync(sub);const a='a'.repeat(64),b='b'.repeat(64);
  await textureDisk(root).save(a,Buffer.from('abc'));
  fs.utimesSync(path.join(root,'.texture-cache-v1',a+'.gz'),1,1);
  const cache=textureDisk(sub,100,root);
  await cache.save(b,Buffer.from('def'));
  assert.equal(cache.bytes,70);
  await cache.setLimit(35);
  assert.equal(cache.bytes,35);
  assert.equal((await cache.read(b)).toString(),'def');
  await cache.setLimit(0);assert.equal(cache.bytes,0);
});
