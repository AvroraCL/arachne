import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {gzipSync,gunzipSync} from 'node:zlib';
import {appendProjectHistory,commitDraftBatch,commitProjectRevision,draftDelta,listProjectHistory,moveProjectHistory,restoreProjectHistory,storedProjectHistory,pruneHistorySnapshots} from '../project-history-store.mjs';
import {saveProjectTransaction} from '../project-transaction.mjs';
import {workspaceRoot} from '../workspace-paths.mjs';

function project(revision,opacity=1){
  return {id:'work',name:'历史工程',revision,source:{format:'glb'},paint:{layers:[{id:'fill',kind:'fill',opacity}]}};
}
function testFolder(t){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'阿拉克涅 历史-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  return folder;
}

test('the store persists edit, undo and redo revisions and preserves brush receipts',t=>{
  const data=testFolder(t),entry=new URL('../store.mjs',import.meta.url).href;
  const run=spawnSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import {atomic,commit,commitCurrent,projectDir,read,travel} from ${JSON.stringify(entry)};
    const id='work',folder=projectDir(id),file=path.join(folder,'project.json');
    const source=path.join(${JSON.stringify(workspaceRoot)},'examples','原稿.glb');
    atomic(file,{id,name:'原稿\\ud83d',revision:0,schemaVersion:1,canvas:{width:256,height:256},
      layers:[],assets:{},fonts:{},source:{format:'glb',reviewSource:source}});
    const receipt=[{id:'stroke-1'}];
    const before=read(id);
    const clear=commit(id,0,doc=>({...doc,name:'第一笔',strokeSaveReceipts:receipt}),'绘制');
    assert.equal(clear.revision,1);
    assert.throws(()=>commitCurrent(before,0,doc=>({...doc,name:'过期写入'}),'绘制'),
      {status:409,currentRevision:1});
    assert.deepEqual(read(id),clear);
    const undo=travel(id,1,'undo');
    assert.equal(undo.revision,2);
    assert.equal(undo.name,'原稿\\ud83d');
    assert.deepEqual(undo.strokeSaveReceipts,receipt);
    const redo=travel(id,2,'redo');
    assert.equal(redo.revision,3);
    assert.equal(redo.name,'第一笔');
    assert.deepEqual(read(id),redo);
    const disk=JSON.parse(fs.readFileSync(file,'utf8'));
    assert.equal(disk.source.reviewSource,'arachne-package:/examples/原稿.glb');
    const log=path.join(folder,'operations.jsonl');
    const entries=fs.readFileSync(log,'utf8').trim().split('\\n').map(JSON.parse);
    assert.deepEqual(entries.map(({revision,summary})=>[revision,summary]),[[1,'绘制'],[2,'undo'],[3,'redo']]);
    const snapshots=path.join(folder,'history-snapshots');
    const orphan=path.join(snapshots,'a'.repeat(64)+'.json.gz');
    fs.writeFileSync(orphan,'abandoned snapshot');
    fs.unlinkSync(log);fs.mkdirSync(log);
    assert.equal(commit(id,3,doc=>({...doc,name:'改稿'}),'重命名').revision,4);
    assert.equal(read(id).name,'改稿');
    assert.equal(fs.existsSync(orphan),false);
    const undoEdit=travel(id,4,'undo');
    const redoIndex=JSON.parse(fs.readFileSync(path.join(folder,'history.json'),'utf8')).snapshots.redo;
    assert.equal(redoIndex.length,1);
    const abandoned=path.join(snapshots,redoIndex[0].hash+'.json.gz');
    assert.ok(fs.existsSync(abandoned));
    const blocked=path.join(snapshots,'f'.repeat(64)+'.json.gz');
    fs.mkdirSync(blocked);
    const branch=commit(id,undoEdit.revision,doc=>({...doc,name:'另一个改稿'}),'重命名');
    assert.equal(branch.revision,6);
    assert.equal(read(id).name,'另一个改稿');
    assert.equal(fs.existsSync(abandoned),false);
  `],{encoding:'utf8',env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
  assert.equal(run.status,0,run.stderr);
  assert.match(run.stderr,/工程已保存，无法写入操作日志/);
  assert.match(run.stderr,/无法清理已移出撤销历史的快照/);
});
test('a paint draft survives reopening and undo without publishing the formal project',t=>{
  const data=testFolder(t),entry=new URL('../store.mjs',import.meta.url).href;
  const run=spawnSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import {atomic,commit,projectDir,read,readPreviewProject,readProjectCheckpoint,saveProjectCheckpoint,travel,currentProjectHead,projectHistory} from ${JSON.stringify(entry)};
    import {copies,recoverySnapshot} from ${JSON.stringify(new URL('../studio-storage.mjs',import.meta.url).href)};
    fs.writeFileSync(path.join(process.env.ARACHNE_DATA_DIR,'workbench-settings.json'),
      JSON.stringify({revision:1,settings:{version:2,preferences:{studio:{copies:2}}}}));
    const id='paint',folder=projectDir(id),file=path.join(folder,'project.json'),draft=path.join(folder,'project-draft.json');
    const reviewSource=path.join(${JSON.stringify(workspaceRoot)},'examples','原稿.glb');
    atomic(file,{id,name:'正式工程',revision:0,schemaVersion:1,workflowType:'pbr_paint',canvas:{width:256,height:256},
      layers:[],assets:{},fonts:{},source:{format:'glb',reviewSource},paint:{layers:[]}});
    fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace('"revision": 0','"revision": 0.0'));
    const formal=fs.readFileSync(file),baseline=readProjectCheckpoint(id);
    assert.deepEqual(baseline,{revision:0,savedAt:fs.statSync(file).mtime.toISOString()});
    const edited=commit(id,0,doc=>({...doc,name:'待保存修改'}),'编辑');
    assert.equal(edited.revision,1);
    assert.equal(read(id).name,'待保存修改');
    assert.deepEqual(readProjectCheckpoint(id),baseline);
    const undone=travel(id,1,'undo');
    assert.equal(undone.name,'正式工程');
    const redone=travel(id,2,'redo');
    assert.equal(redone.name,'待保存修改');
    assert.deepEqual(fs.readFileSync(file),formal);
    const originalDraft=fs.readFileSync(draft);
    assert.throws(()=>saveProjectCheckpoint(id,2),{status:409,currentRevision:3});
    assert.deepEqual(fs.readFileSync(draft),originalDraft);
    assert.deepEqual(fs.readFileSync(file),formal);
    fs.writeFileSync(draft,'{"id":');
    assert.throws(()=>saveProjectCheckpoint(id,3),{status:422});
    assert.equal(fs.readFileSync(draft,'utf8'),'{"id":');
    assert.deepEqual(fs.readFileSync(file),formal);
    fs.writeFileSync(draft,originalDraft);
    const beforeSave=readPreviewProject(id);
    const previousTime=beforeSave.document.updated;
    const published=saveProjectCheckpoint(id,redone.revision);
    assert.equal(published.revision,3);
    assert.deepEqual(readProjectCheckpoint(id),published);
    assert.equal(read(id).updated,published.savedAt);
    assert.equal(readPreviewProject(id).document.updated,published.savedAt);
    assert.equal(beforeSave.document.updated,previousTime);
    assert.equal(read(id).name,'待保存修改');
    assert.equal(fs.existsSync(draft),false);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)),{
      ...JSON.parse(originalDraft),updated:published.savedAt,
      source:{format:'glb',reviewSource:'arachne-package:/examples/原稿.glb'}
    });
    const backups=copies(folder);
    assert.equal(backups.length,1);
    assert.equal(recoverySnapshot(folder,id,backups[0]).revision,0);
    for(let i=0;i<3;i++){
      const repeated=saveProjectCheckpoint(id,3);
      assert.equal(repeated.revision,3);
      assert.equal(read(id).updated,repeated.savedAt);
    }
    assert.deepEqual(copies(folder),backups,'repeat save must not evict the only earlier revision');
    assert.deepEqual(currentProjectHead(id),{value:3,paint:true});
    assert.equal(projectHistory(id).undoCount,1);
    assert.throws(()=>travel(id,null,'undo',1,true),{status:409,currentRevision:3});
    assert.throws(()=>travel(id,2,'undo',1,true),{status:409,currentRevision:3});
    assert.deepEqual(travel(id,3,'undo',1,true),{previousRevision:3,revision:4});
    assert.deepEqual(currentProjectHead(id),{value:4,paint:true});
    assert.equal(projectHistory(id).redoCount,1);
    assert.equal(read(id).name,'正式工程');
    assert.deepEqual(travel(id,4,'redo',1,true),{previousRevision:4,revision:5});
    assert.equal(read(id).name,'待保存修改');
    assert.deepEqual(travel(id,5,'redo',1,true),{previousRevision:5,revision:5});
  `],{encoding:'utf8',env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
  assert.equal(run.status,0,run.stderr);
});
test('preview shares one unchanged project and reloads same-revision replacements and drafts',t=>{
  const data=testFolder(t),entry=new URL('../store.mjs',import.meta.url).href;
  const run=spawnSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import {atomic,commit,projectDir,read,readPreviewProject,saveProjectCheckpoint,travel} from ${JSON.stringify(entry)};
    const id='ink',folder=projectDir(id),file=path.join(folder,'project.json'),draft=path.join(folder,'project-draft.json');
    const base={id,name:'初稿',revision:0,schemaVersion:1,workflowType:'pbr_paint',
      canvas:{width:256,height:256},layers:[],assets:{},fonts:{},source:{},paint:{layers:[]}};
    atomic(file,base);
    const first=readPreviewProject(id);
    assert.equal(readPreviewProject(id),first);
    assert.notEqual(read(id),first.document);
    atomic(file,{...base,name:'改稿'});
    const replaced=readPreviewProject(id);
    assert.equal(replaced.document.revision,first.document.revision);
    assert.notEqual(replaced.version,first.version);
    assert.equal(replaced.document.name,'改稿');
    const edit=commit(id,0,doc=>({...doc,name:'继续绘制'}),'绘制');
    const pending=readPreviewProject(id);
    assert.deepEqual(pending.document,edit);
    assert.notEqual(pending.version,replaced.version);
    assert.equal(readPreviewProject(id),pending);
    const undone=travel(id,edit.revision,'undo');
    const undoDraft=readPreviewProject(id);
    assert.deepEqual(undoDraft.document,undone);
    saveProjectCheckpoint(id,undone.revision);
    const formal=readPreviewProject(id);
    assert.equal(fs.existsSync(draft),false);
    assert.equal(formal.document.revision,undone.revision);
    assert.notEqual(formal.version,undoDraft.version);
    fs.writeFileSync(draft,'{"id":');
    assert.throws(()=>readPreviewProject(id),{code:'EINVALIDPROJECT'});
    fs.unlinkSync(draft);
    assert.notEqual(readPreviewProject(id),formal);
    fs.unlinkSync(file);
    assert.throws(()=>readPreviewProject(id),{code:'ENOENT'});
  `],{encoding:'utf8',env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
  assert.equal(run.status,0,run.stderr);
});
test('read-only scene commits preserve old views, pending history and writable caller isolation',t=>{
  const data=testFolder(t),entry=new URL('../store.mjs',import.meta.url).href;
  const run=spawnSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import path from 'node:path';
    import {atomic,commitCurrent,flushProject,projectDir,read,readPreviewProject,travel} from ${JSON.stringify(entry)};
    const id='scene',file=path.join(projectDir(id),'project.json');
    const base={id,name:'水线测试',revision:0,schemaVersion:1,workflowType:'pbr_paint',
      canvas:{width:256,height:256},layers:[],assets:{},fonts:{},source:{},
      paint:{layers:[{id:'ink'}],animation:{tracks:[]},renderLighting:{world:{fog:0}}}};
    atomic(file,base);
    const preview=()=>readPreviewProject(id).document;
    const write=(doc,fog,proof,readOnlyScene=true)=>commitCurrent(doc,doc.revision,(copy,checked)=>{
      assert.equal(!!checked,proof);
      copy.paint.renderLighting={world:{fog}};
      return copy;
    },[{op:'environmentPatch'}],undefined,{deferred:true,scenePatch:true,readOnlyScene});
    const start=preview(),one=write(start,.1,false),two=write(preview(),.2,true);
    assert.notEqual(one.paint,two.paint);
    assert.equal(one.paint.animation,two.paint.animation);
    assert.equal(preview(),two);
    assert.equal(start.paint.renderLighting.world.fog,0);
    assert.equal(one.paint.renderLighting.world.fog,.1);
    const mutable=write(two,.3,true,false);
    mutable.paint.animation.tracks.push({keys:[]});
    mutable.paint.layers[0].id='leak';
    assert.deepEqual(preview().paint.animation.tracks,[]);
    assert.equal(read(id).paint.layers[0].id,'ink');
    const external=read(id);
    write(external,.4,false);
    external.paint.layers[0].id='external';
    flushProject(id);
    assert.equal(read(id).paint.layers[0].id,'ink');
    for(const [i,fog] of [.3,.2,.1,0].entries()){
      const doc=travel(id,4+i,'undo');
      assert.equal(doc.paint.renderLighting.world.fog,fog);
      assert.equal(doc.paint.layers[0].id,'ink');
      assert.deepEqual(doc.paint.animation.tracks,[]);
    }
    write(preview(),.5,false);
    flushProject(id);
  `],{encoding:'utf8',env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
  assert.equal(run.status,0,run.stderr);
});

test('failed deferred drafts survive a blocked snapshot directory and retry once per revision',t=>{
  const data=testFolder(t),entry=new URL('../store.mjs',import.meta.url).href;
  const run=spawnSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    const {atomic,commitCurrent,projectDir,flushProject,flushAllProjects,draftStatus,read,readProjectSnapshot,travel,saveProjectCheckpoint,list,prepareMaterialProject}=
      await import(${JSON.stringify(entry)});
    const setup=id=>atomic(path.join(projectDir(id),'project.json'),{
      id,name:id,revision:0,schemaVersion:1,workflowType:'pbr_paint',
      canvas:{width:256,height:256},layers:[],assets:{},fonts:{},source:{},paint:{layers:[]}
    });
    const write=(id,n)=>commitCurrent(read(id),n-1,d=>({...d,name:id+n}),'edit',undefined,{deferred:true});
    setup('blocked');setup('other');
    const folder=projectDir('blocked'),jam=path.join(folder,'history-snapshots');
    fs.writeFileSync(jam,'occupied');
    write('blocked',1);write('blocked',2);write('other',1);
    assert.deepEqual(readProjectSnapshot('blocked','2'),{head:{revision:'2',paint:true}});
    assert.equal(draftStatus('blocked'),'pending');
    const rows=list();
    assert.equal(rows.find(p=>p.id==='blocked').draftStatus,'failed');
    assert.equal(rows.find(p=>p.id==='other').revision,1);
    assert.ok(list({withSizes:true}).some(p=>p.id==='other'));
    assert.doesNotThrow(()=>prepareMaterialProject('other',{action:'inspect'}));
    assert.doesNotThrow(()=>prepareMaterialProject('',{action:'set',name:'other1'}));
    assert.throws(()=>prepareMaterialProject('',{action:'set',name:'blocked'}));
    assert.throws(()=>prepareMaterialProject('blocked',{action:'inspect'}));
    assert.throws(()=>flushAllProjects());
    assert.equal(draftStatus('other'),'ready');
    assert.equal(read('other').revision,1);
    assert.equal(draftStatus('blocked'),'failed');
    assert.equal(readProjectSnapshot('blocked','2').head.revision,'2');
    assert.throws(()=>readProjectSnapshot('blocked','1'));
    assert.throws(()=>write('blocked',3));
    assert.equal(read('blocked').name,'blocked2');
    fs.unlinkSync(jam);
    assert.equal(saveProjectCheckpoint('blocked',2).revision,2);
    assert.equal(draftStatus('blocked'),'ready');
    assert.equal(flushProject('blocked'),false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(folder,'project.json'))).name,'blocked2');
    assert.equal(travel('blocked',2,'undo').name,'blocked1');
    assert.equal(travel('blocked',3,'undo').name,'blocked');
    setup('race');write('race',1);
    const external=path.join(projectDir('race'),'project.json');
    atomic(external,{...read('race'),name:'external'});
    for(let i=0;i<2;i++)assert.throws(()=>flushProject('race'),{status:409});
    assert.equal(read('race').name,'race1');
    assert.equal(JSON.parse(fs.readFileSync(external)).name,'external');
    setup('same');write('same',1);
    const same=path.join(projectDir('same'),'project.json');
    atomic(same,{...JSON.parse(fs.readFileSync(same)),name:'other'});
    assert.throws(()=>flushProject('same'),{status:409,code:'EBASECHANGED'});
    assert.equal(draftStatus('same'),'conflict');
    assert.throws(()=>saveProjectCheckpoint('same',1),{status:409});
    assert.equal(read('same').name,'same1');
    assert.equal(JSON.parse(fs.readFileSync(same)).name,'other');
    assert.equal(fs.existsSync(path.join(projectDir('same'),'project-draft.json')),false);
  `],{encoding:'utf8',env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
  assert.equal(run.status,0,run.stderr);
});

test('background drafts drain once on immediate save or undo and preserve newer edits',t=>{
  const data=testFolder(t),entry=new URL('../store.mjs',import.meta.url).href;
  const run=spawnSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import {setTimeout as delay} from 'node:timers/promises';
    const {atomic,projectDir,readPreviewProject,commitCurrent,draftStatus,saveProjectCheckpoint,travel,read,flushAllProjects}=
      await import(${JSON.stringify(entry)});
    const init=id=>{
      atomic(path.join(projectDir(id),'project.json'),{id,name:id,revision:0,schemaVersion:1,workflowType:'pbr_paint',
        canvas:{width:256,height:256},layers:[],assets:{},fonts:{},source:{},paint:{layers:[]}});
    };
    function edit(id){
      const doc=readPreviewProject(id).document;
      commitCurrent(doc,doc.revision,d=>({...d,name:id+(doc.revision+1)}),'edit',undefined,
        {deferred:true,scenePatch:true,readOnlyScene:true});
    }
    const burst=id=>{init(id);for(let n=0;n<16;n++)edit(id);};
    const log=id=>fs.readFileSync(path.join(projectDir(id),'operations.jsonl'),'utf8').trim().split('\\n').map(line=>JSON.parse(line).revision);
    burst('manual');
    assert.equal(draftStatus('manual'),'pending');
    edit('manual');
    assert.equal(saveProjectCheckpoint('manual',17).revision,17);
    assert.equal(read('manual').name,'manual17');
    assert.deepEqual(log('manual'),Array.from({length:17},(_,i)=>i+1));
    burst('undo');
    assert.equal(travel('undo',16,'undo').name,'undo15');
    burst('first');edit('first');burst('second');
    const end=Date.now()+12000;
    while(['first','second'].some(id=>draftStatus(id)==='pending')&&Date.now()<end)await delay(10);
    for(const [id,n] of [['first',17],['second',16]]){
      assert.equal(draftStatus(id),'ready');
      assert.deepEqual(log(id),Array.from({length:n},(_,i)=>i+1));
      assert.equal(JSON.parse(fs.readFileSync(path.join(projectDir(id),'project-draft.json'))).name,id+n);
    }
    assert.equal(flushAllProjects(),false);
  `],{encoding:'utf8',timeout:30000,env:{...process.env,ARACHNE_DISABLE_STORAGE_WORKER:'0',ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
  assert.equal(run.status,0,run.stderr);
});

test('interrupted edits survive restart independently of drafts, validate both files and rotate only completed backups',t=>{
  const data=testFolder(t),entry=new URL('../store.mjs',import.meta.url).href;
  const run=(body,expected=0)=>{
    const result=spawnSync(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import path from 'node:path';
      import {atomic,projectDir,readPreviewProject,commitCurrent,flushProject,read,editVersions,recoverEditVersion}
        from ${JSON.stringify(entry)};
      const id='work',dir=projectDir(id),file=path.join(dir,'project.json'),journal=path.join(dir,'.edit-recovery');
      const hdr='H'.repeat(300000);
      function edit(n){
        const doc=readPreviewProject(id).document;
        commitCurrent(doc,doc.revision,d=>{
          if(n===1)d.name='first';
          else d.paint.renderLighting={world:{hdr,fog:n}};
          return d;
        },'edit',undefined,{deferred:true,scenePatch:true,readOnlyScene:true});
      }
      ${body}
    `],{encoding:'utf8',timeout:30000,env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
    assert.equal(result.status,expected,result.stderr);
  };
  run(`
    atomic(file,{id,name:id,revision:0,schemaVersion:1,workflowType:'pbr_paint',source:{},assets:{},fonts:{},
      layers:[],canvas:{width:256,height:256},paint:{layers:[],renderLighting:{world:{hdr}}}});
    edit(1);edit(2);
    assert.deepEqual(editVersions(id),[]);
    process.exit(73);
  `,73);
  run(`
    assert.equal(read(id).revision,0);
    assert.equal(fs.existsSync(path.join(dir,'project-draft.json')),false);
    const [key]=editVersions(id);
    assert.ok(key.endsWith('.pending'));
    const log=path.join(journal,key+'.json'),base=path.join(journal,key.split('.')[0]+'.base.json');
    assert.ok(fs.statSync(log).size<4096);
    assert.throws(()=>recoverEditVersion(id,'../'+key));
    const snapshot=recoverEditVersion(id,key);
    assert.equal(snapshot.name,'first');
    assert.equal(snapshot.revision,2);
    assert.deepEqual(snapshot.paint.renderLighting.world,{hdr,fog:2});
    for(const f of [base,log]){
      const original=fs.readFileSync(f);
      fs.writeFileSync(f,original.toString().replace(/first|HHHH/,'oops'));
      assert.throws(()=>recoverEditVersion(id,key),/恢复日志/);
      fs.writeFileSync(f,original);
    }
    for(let n=3;n<=5;n++){edit(n);flushProject(id);}
    const saved=editVersions(id).filter(k=>k.endsWith('.saved'));
    assert.equal(saved.length,2);
    assert.equal(recoverEditVersion(id,key).paint.renderLighting.world.fog,2);
    assert.equal(recoverEditVersion(id,saved[0]).paint.renderLighting.world.fog,5);
    assert.equal(JSON.parse(fs.readFileSync(file)).revision,0);
    assert.equal(fs.readdirSync(journal).length,6);
  `);
  run(`
    // A clock correction between sessions must not immediately prune the new save.
    const now=Date.now()-3600000;
    Date.now=()=>now;
    edit(6);flushProject(id);
    const saved=editVersions(id).filter(k=>k.endsWith('.saved'));
    assert.deepEqual(saved.map(key=>recoverEditVersion(id,key).paint.renderLighting.world.fog),[6,5]);
    assert.equal(editVersions(id).filter(k=>k.endsWith('.pending')).length,1);
    fs.renameSync(journal,journal+'.old');
    fs.writeFileSync(journal,'unavailable');
    edit(7);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'project-draft.json'))).paint.renderLighting.world.fog,7);
  `);
});

test('incremental scene drafts publish together and retain every operation, sky and undo state',t=>{
  const folder=testFolder(t),file=path.join(folder,'project.json'),draft=path.join(folder,'project-draft.json');
  const hdr='x'.repeat(128*1024);
  const base={...project(0),workflowType:'pbr_paint',schemaVersion:1,canvas:{width:256,height:256},layers:[],assets:{},fonts:{}};
  base.paint.renderLighting={world:{fog:0,hdr}};
  fs.writeFileSync(file,JSON.stringify(base));
  const scene=n=>({...base,revision:n,updated:new Date(n).toISOString(),
    paint:{...base.paint,renderLighting:{world:{hdr,fog:n/10}}}});
  const first=scene(1),second=scene(2);
  const batch=[base,first].map((doc,i)=>({expected:i,limit:50,summary:'edit'+i,delta:draftDelta(doc,scene(i+1))}));
  assert.ok(JSON.stringify(batch).length<2048);
  const stat=fs.statSync(file,{bigint:true});
  const stamp=[stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':')+'|-';
  fs.renameSync(file,file+'.original');
  fs.writeFileSync(file,JSON.stringify({...base,name:'external'}));
  assert.throws(()=>commitDraftBatch(folder,batch,stamp),{status:409,code:'EBASECHANGED'});
  assert.equal(fs.existsSync(draft),false);
  fs.writeFileSync(file,JSON.stringify(base));
  assert.throws(()=>commitDraftBatch(folder,[batch[0],{...batch[1],expected:9}]),{status:409});
  assert.equal(fs.existsSync(draft),false);
  assert.equal(fs.existsSync(path.join(folder,'history.json')),false);
  assert.equal(commitDraftBatch(folder,batch).revision,2);
  assert.deepEqual(JSON.parse(fs.readFileSync(draft)),second);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),base);
  const log=fs.readFileSync(path.join(folder,'operations.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(log.map(op=>[op.revision,op.summary]),[[1,'edit0'],[2,'edit1']]);
  assert.deepEqual(moveProjectHistory(folder,'work',2,'undo',1,new Date().toISOString()).restored.paint,first.paint);
  assert.deepEqual(moveProjectHistory(folder,'work',3,'redo',1,new Date().toISOString()).restored.paint,second.paint);
  for(const value of [null,undefined,'replaced']){
    const changed=scene(3);changed.paint.renderLighting.world.hdr=value;
    assert.equal(draftDelta(second,changed).hdr,false);
  }
});

function publish(folder,doc,index){
  saveProjectTransaction(folder,doc,storedProjectHistory(index));
  pruneHistorySnapshots(folder,index);
}

test('native revision save reads the persisted predecessor and rejects an outdated revision before changing history',t=>{
  const folder=testFolder(t),file=path.join(folder,'project.json');
  const before={...project(3),schemaVersion:1,canvas:{width:4096,height:4096},layers:[],assets:{},fonts:{}};
  before.paint.base={roughness:.25};
  before.paint.imageDocuments={sign:{name:'招牌',width:4096,height:4096,layers:[
    {id:'pixel',kind:'pixel',name:'草图\ud83d',opacity:1}
  ]}};
  const legacy=JSON.stringify(before,null,2)
    .replace('"revision": 3','"revision": 3.0')
    .replace('"opacity": 1','"opacity": 1.0')
    .replace('"id": "pixel"',String.raw`"id": "pix\u0065l"`)
    .replace('草图',String.raw`\u8349\u56fe`);
  fs.writeFileSync(file,legacy);
  const after=structuredClone(before);
  after.paint.base.roughness=.5;
  const time='2026-11-30T00:00:00.000Z';
  assert.equal(commitProjectRevision(folder,3,after,time,{summary:'修改粗糙度'}).revision,4);
  assert.equal(listProjectHistory(folder,{...after,revision:4}).undo[0].label,'底层材质');
  const snapshot=restoreProjectHistory(folder,{...after,revision:4},'undo').restored;
  assert.deepEqual(snapshot.paint,before.paint);
  const committed=fs.readFileSync(file),index=fs.readFileSync(path.join(folder,'history.json'));
  assert.throws(()=>commitProjectRevision(folder,3,before,time,{summary:'过期命令'}),{status:409,currentRevision:4});
  assert.deepEqual(fs.readFileSync(file),committed);
  assert.deepEqual(fs.readFileSync(path.join(folder,'history.json')),index);
});

test('native travel retains project color space, legacy editability and linear data across a persisted undo',t=>{
  const folder=testFolder(t),file=path.join(folder,'project.json');
  const now='2026-11-30T00:00:00.000Z';
  const version={...project(0),schemaVersion:1,canvas:{width:4096,height:4096},layers:[],assets:{},fonts:{}};
  const sourcePath=path.join(workspaceRoot,'examples','模型.glb');
  version.source={format:'glb',reviewSource:sourcePath};
  version.paint={...version.paint,workingColorSpace:'srgb',imageDocuments:{
    art:{name:'标记\ud83d',colorSpace:'srgb',layers:[]},
    retouched:{name:'保留原合成',colorSpace:'display-p3',compositionColorSpace:'adobe-rgb',layers:[]},
    mask:{name:'遮罩',colorSpace:'linear',layers:[]}
  }};
  const edited=structuredClone(version);
  edited.revision=1;
  edited.paint.workingColorSpace='display-p3';
  publish(folder,edited,appendProjectHistory(folder,version,edited));
  assert.throws(()=>moveProjectHistory(folder,'work',0,'undo',1,now),{status:409,currentRevision:1});
  const {restored}=moveProjectHistory(folder,'work',1,'undo',1,now);
  assert.equal(restored.revision,2);
  assert.equal(restored.source.reviewSource,sourcePath);
  assert.equal(restored.paint.workingColorSpace,'display-p3');
  assert.deepEqual(restored.paint.imageDocuments.art,{...version.paint.imageDocuments.art,
    colorSpace:'display-p3',compositionColorSpace:'srgb'});
  assert.deepEqual(restored.paint.imageDocuments.retouched,version.paint.imageDocuments.retouched);
  assert.deepEqual(restored.paint.imageDocuments.mask,version.paint.imageDocuments.mask);
  const stored=JSON.parse(fs.readFileSync(file));
  assert.equal(stored.source.reviewSource,'arachne-package:/examples/模型.glb');
  assert.deepEqual(stored.paint,restored.paint);
  const noUndo=moveProjectHistory(folder,'work',2,'undo',1,'2026-12-01T00:00:00.000Z');
  assert.deepEqual(noUndo.restored,restored);
  assert.equal(JSON.parse(fs.readFileSync(file)).updated,now);
  assert.equal(moveProjectHistory(folder,'work',2,'redo',1,now).restored.revision,3);
});

function opacityHistory(revision,undoCount,redoCount){
  const entries=count=>Array.from({length:count},(_,i)=>({steps:i+1,label:'图层属性或顺序',detail:''}));
  return {revision,undoCount,redoCount,undo:entries(undoCount),redo:entries(redoCount)};
}

test('custom retention supports more than fifty steps and permanently trims undo, redo and snapshots',t=>{
  const folder=testFolder(t),time='2026-12-05T00:00:00.000Z';
  const base={...project(0),schemaVersion:1,canvas:{width:256,height:256},layers:[],assets:{},fonts:{}};
  fs.writeFileSync(path.join(folder,'project.json'),JSON.stringify(base));
  let current=base;
  for(let revision=0;revision<53;revision++){
    const next={...current,name:String(revision+1)};
    const saved=commitProjectRevision(folder,revision,next,time,{summary:'改名'},false,52);
    current={...next,revision:saved.revision};
  }
  assert.equal(listProjectHistory(folder,current,52).undoCount,52);
  current=moveProjectHistory(folder,'work',53,'undo',51,time,52).restored;
  assert.equal(current.name,'2');
  const shrunk=listProjectHistory(folder,current,5);
  assert.deepEqual([shrunk.undoCount,shrunk.redoCount],[1,4]);
  assert.equal(fs.readdirSync(path.join(folder,'history-snapshots')).length,5);
  assert.deepEqual(listProjectHistory(folder,current,1000),shrunk);
  current=moveProjectHistory(folder,'work',current.revision,'redo',4,time,5).restored;
  assert.equal(current.name,'6');
  current=moveProjectHistory(folder,'work',current.revision,'undo',5,time,5).restored;
  assert.equal(current.name,'1');
});

test('a full thousand-step index supports undo and redo across the entire range',t=>{
  const folder=testFolder(t),time='2026-12-06T00:00:00.000Z';
  const before={...project(0),schemaVersion:1,canvas:{width:256,height:256},layers:[],assets:{},fonts:{}};
  const after={...before,...project(1,.5)};
  const index=appendProjectHistory(folder,before,after);
  // Repeated states share snapshots on disk but each operation occupies one step.
  index.undo=Array(1000).fill(index.undo[0]);
  publish(folder,after,index);
  assert.equal(listProjectHistory(folder,after,1000).undo.length,1000);
  const undone=moveProjectHistory(folder,'work',1,'undo',1000,time,1000).restored;
  assert.deepEqual(undone.paint,before.paint);
  assert.equal(listProjectHistory(folder,undone,1000).redoCount,1000);
  const redone=moveProjectHistory(folder,'work',undone.revision,'redo',1000,time,1000).restored;
  assert.deepEqual(redone.paint,after.paint);
});

test('legacy undo/redo history migrates and multi-step travel retains labels and current source',t=>{
  const folder=testFolder(t),current=project(4,.4);
  const legacy={undo:[project(0),project(1,.9),project(2,.75)],redo:[project(5,.5)]};
  fs.writeFileSync(path.join(folder,'history.json'),JSON.stringify(legacy,null,2));
  assert.deepEqual(listProjectHistory(folder,current),opacityHistory(4,3,1));
  assert.deepEqual(listProjectHistory(folder,{revision:4},50,()=>current),opacityHistory(4,3,1));
  const expected=project(1,.9);
  delete expected.revision;
  const undo=restoreProjectHistory(folder,current,'undo',2);
  assert.deepEqual(undo.restored,expected);
  publish(folder,undo.restored,undo.index);
  assert.deepEqual(listProjectHistory(folder,undo.restored),opacityHistory(undefined,1,3));
  const reopened={...undo.restored,source:{format:'glb',cacheRun:'moved source'}};
  const redo=restoreProjectHistory(folder,reopened,'redo',2);
  assert.equal(redo.restored.paint.layers[0].opacity,.4);
  assert.deepEqual(redo.restored.source,reopened.source);
  publish(folder,redo.restored,redo.index);
  const originalChange={...project(6,.66),source:reopened.source};
  const newBranch=appendProjectHistory(folder,redo.restored,originalChange);
  publish(folder,originalChange,newBranch);
  assert.equal(listProjectHistory(folder,originalChange).redoCount,0);
  assert.equal(restoreProjectHistory(folder,originalChange,'redo'),null);
  assert.equal(restoreProjectHistory(folder,originalChange,'undo').restored.paint.layers[0].opacity,.4);
});

test('only the new snapshot and compact history index are written; expired snapshots are pruned',t=>{
  const folder=testFolder(t),snapshotFolder=path.join(folder,'history-snapshots');
  const payload='geometry test value\n'.repeat(5000);
  let current={...project(0),payload};
  for(let revision=1;revision<=52;revision++){
    const next={...project(revision,1-revision/100),payload};
    const index=appendProjectHistory(folder,current,next);
    publish(folder,next,index);
    current=next;
  }
  assert.equal(listProjectHistory(folder,current).undoCount,50);
  assert.equal(fs.readdirSync(snapshotFolder).length,50);
  assert.ok(fs.statSync(path.join(folder,'history.json')).size<10_000);
  assert.equal(restoreProjectHistory(folder,current,'undo',50).restored.paint.layers[0].opacity,.98);
  assert.equal(restoreProjectHistory(folder,current,'undo',50).restored.payload,payload);
});

test('an unreadable snapshot does not modify the saved project or other undo entries',t=>{
  const folder=testFolder(t),before=project(0),after=project(1,.8);
  const index=appendProjectHistory(folder,before,after);
  publish(folder,after,index);
  const stored=JSON.parse(fs.readFileSync(path.join(folder,'history.json'),'utf8'));
  assert.deepEqual(stored.undo,[]);
  assert.deepEqual(stored.redo,[]);
  fs.writeFileSync(path.join(folder,'history-snapshots',index.undo[0].hash+'.json.gz'),'corrupted');
  assert.throws(()=>restoreProjectHistory(folder,after,'undo'),{code:'EINVALIDHISTORY',status:422});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder,'project.json'),'utf8')),after);
  const later=project(2,.5),updated=appendProjectHistory(folder,after,later);
  publish(folder,later,updated);
  assert.equal(restoreProjectHistory(folder,later,'undo').restored.paint.layers[0].opacity,.8);
});

test('revisiting an earlier state repairs its damaged snapshot before a new undo depends on it',t=>{
  const folder=testFolder(t),first=project(0),changed=project(1,.8);
  const initial=appendProjectHistory(folder,first,changed);
  publish(folder,changed,initial);
  const hash=initial.undo[0].hash;
  const file=path.join(folder,'history-snapshots',hash+'.json.gz');
  // A valid gzip stream with the wrong content also cannot be reused by hash.
  fs.writeFileSync(file,gzipSync(JSON.stringify(changed)));
  const revisited=project(2);
  publish(folder,revisited,appendProjectHistory(folder,changed,revisited));
  const last=project(3,.25),index=appendProjectHistory(folder,revisited,last);
  publish(folder,last,index);
  assert.equal(index.undo.at(-1).hash,hash);
  assert.equal(restoreProjectHistory(folder,last,'undo').restored.paint.layers[0].opacity,1);
  assert.equal(restoreProjectHistory(folder,last,'undo',3).restored.paint.layers[0].opacity,1);
  assert.equal(createHash('sha256').update(gunzipSync(fs.readFileSync(file))).digest('hex'),hash);
});

test('history can read older gzip snapshots and respects inline saves from a downgraded app',t=>{
  const folder=testFolder(t),historyFile=path.join(folder,'history.json');
  const snapshots=path.join(folder,'history-snapshots');
  const before=project(0),current=project(1,.8);
  const {revision,...content}=before;
  const json=Buffer.from(JSON.stringify(content));
  const hash=createHash('sha256').update(json).digest('hex');
  fs.mkdirSync(snapshots);
  fs.writeFileSync(path.join(snapshots,hash+'.json.gz'),gzipSync(json,{level:1}));
  const prior=storedProjectHistory({undo:[{hash,label:'旧版快照',detail:''}],redo:[]});
  fs.writeFileSync(historyFile,JSON.stringify(prior));
  const undo=restoreProjectHistory(folder,current,'undo');
  assert.deepEqual(undo.restored,content);
  const nextHash=undo.index.redo[0].hash;
  const nextBytes=gunzipSync(fs.readFileSync(path.join(snapshots,nextHash+'.json.gz')));
  assert.equal(createHash('sha256').update(nextBytes).digest('hex'),nextHash);
  assert.equal(JSON.parse(nextBytes).paint.layers[0].opacity,.8);

  const inline={undo:[project(1,.75)],redo:[]};
  fs.writeFileSync(historyFile,JSON.stringify({...prior,...inline}));
  assert.deepEqual(listProjectHistory(folder,current),opacityHistory(1,1,0));
  assert.equal(restoreProjectHistory(folder,current,'undo').restored.paint.layers[0].opacity,.75);
});

test('gzip snapshots dominated by packed brush data preserve the uncompressed history hash',t=>{
  const folder=testFolder(t),before=project(0);
  const strokeBlock=gzipSync(randomBytes(220*1024)).toString('base64');
  before.paint.imageDocuments={sign:{name:'压实笔触',width:4096,height:4096,
    layers:[{id:'ink',kind:'pixel',name:'线条',strokes:[{strokeBlock,count:30}]}]}};
  const after=structuredClone(before);
  after.revision=1;
  after.paint.imageDocuments.sign.layers[0].name='新名称';
  const index=appendProjectHistory(folder,before,after);
  publish(folder,after,index);
  const {hash}=index.undo[0];
  const archive=fs.readFileSync(path.join(folder,'history-snapshots',hash+'.json.gz'));
  assert.equal(createHash('sha256').update(gunzipSync(archive)).digest('hex'),hash);
  assert.deepEqual(restoreProjectHistory(folder,after,'undo').restored.paint,before.paint);

  const shared=gzipSync(randomBytes(1100)).toString('base64');
  before.paint.imageDocuments.sign.layers[0].strokes=Array(200).fill({strokeBlock:shared,count:30});
  const repeated=appendProjectHistory(folder,before,after).undo.at(-1).hash;
  const compressed=fs.statSync(path.join(folder,'history-snapshots',repeated+'.json.gz')).size;
  assert.ok(compressed<32*1024,'identical packed strokes should retain full compression');
});

test('history retains canvas and mask labels, legacy text, and project content after undo',t=>{
  const folder=testFolder(t);
  const name='测试标题\ud83d',layerName='透明层';
  const layer={id:'layer',kind:'pixel',name:layerName,maskEnabled:true,maskStrokes:[]};
  const ink={id:'ink',kind:'pixel',name:'笔触',strokes:[{uv:true,rect:[.1,.2,.3,.4],color:'#283852'}]};
  const before=project(0);
  before.paint.imageDocuments={sign:{name,width:2048,height:512,layers:[layer,ink]}};
  before.updated='2026-11-30T00:00:00Z';
  before.strokeSaveReceipts={previous:true};
  const canvas=structuredClone(before);
  canvas.revision=1;
  const document=canvas.paint.imageDocuments.sign;
  document.width=2304;
  document.frame=[1024,1792,2304,512];
  document.layers[1].strokes[0]={color:'#283852',rect:[.1,.2,.3,.4],uv:true};
  publish(folder,canvas,appendProjectHistory(folder,before,canvas));
  assert.deepEqual(listProjectHistory(folder,canvas).undo[0],
    {steps:1,label:'修改画布边界',detail:name+' · 2304 × 512'});

  const mask=structuredClone(canvas);
  mask.revision=2;
  mask.paint.imageDocuments.sign.layers[0].maskStrokes.push({strokeBlock:'opaque checkpoint',count:24});
  publish(folder,mask,appendProjectHistory(folder,canvas,mask));
  assert.deepEqual(listProjectHistory(folder,mask).undo[0],{steps:1,label:'绘制蒙版',detail:name+' · '+layerName});
  const {restored,index}=restoreProjectHistory(folder,mask,'undo',2);
  assert.deepEqual(restored.paint,before.paint);
  assert.equal(restored.revision,undefined);
  assert.equal(restored.updated,undefined);
  assert.equal(restored.strokeSaveReceipts,undefined);
  publish(folder,restored,index);
  assert.deepEqual(restoreProjectHistory(folder,restored,'redo',2).restored.paint,mask.paint);
});


test('model update history stores portable paths and resolves both model versions during travel',t=>{
  const folder=testFolder(t);
  function source(name,digest){
    const reviewSource=path.join(workspaceRoot,'examples','模型 素材',name);
    return {format:'glb',reviewSource,files:{[reviewSource]:digest}};
  }
  const before={...project(0),source:source('原稿.glb','a'.repeat(64))};
  const after={...project(1),source:source('改稿.glb','b'.repeat(64))};
  const index=appendProjectHistory(folder,before,after);
  const archived=JSON.parse(gunzipSync(fs.readFileSync(path.join(folder,'history-snapshots',index.undo[0].hash+'.json.gz'))));
  assert.equal(archived.source.reviewSource,'arachne-package:/examples/模型 素材/原稿.glb');
  assert.equal(archived.source.files[archived.source.reviewSource],'a'.repeat(64));
  publish(folder,after,index);
  assert.equal(listProjectHistory(folder,after).undo[0].label,'更新工程模型');
  const undo=restoreProjectHistory(folder,after,'undo');
  assert.deepEqual(undo.restored.source,before.source);
  publish(folder,undo.restored,undo.index);
  const reopened={...undo.restored,revision:2};
  assert.deepEqual(restoreProjectHistory(folder,reopened,'redo').restored.source,after.source);
});
