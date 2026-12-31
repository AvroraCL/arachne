import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {callProjectStorage,callProjectKernel,callProjectFileKernel,createJobOutput,createModelBuildOutput,projectSnapshot,writeJobUpdate} from '../project-transaction.mjs';

test('job log tails preserve complete boundary lines and oversized final diagnostics',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-log-tail-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const read=text=>{
    fs.writeFileSync(path.join(folder,'run.log'),text);
    return callProjectFileKernel(folder,'jobs_call',5,Buffer.alloc(0),bytes=>JSON.parse(bytes));
  };
  const limit=32768;
  const exact='X'.repeat(limit-4)+'\nOK\n';
  assert.deepEqual(read(exact),{text:exact,truncated:false});
  assert.deepEqual(read('old\n'+exact),{text:exact,truncated:true});
  for(const end of ['','\n','\r\n']){
    const tail=read('警'.repeat(limit)+'错误'+end);
    assert.equal(tail.truncated,true);
    assert.equal(tail.text,'警'.repeat(Math.floor((limit-end.length)/3)-2)+'错误'+end);
  }
  assert.deepEqual(read('x'.repeat(limit)+'\n完成\n'),{text:'完成\n',truncated:true});
  // A short positioned read is not EOF, even in the middle of a character.
  const original=fs.readSync;
  t.mock.method(fs,'readSync',(fd,buffer,offset,length,position)=>
    original(fd,buffer,offset,Math.min(5,length),position));
  const text='正在处理模型\r\n导出完成\n';
  assert.deepEqual(read(text),{text,truncated:false});
});

test('job request lookup keeps list ordering and excludes malformed or unrelated records',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-request-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const now='2025-04-01T03:00:00Z',before='2025-04-01T01:00:00Z';
  const rows=[
    ['old','batch:front',before],['tied-b','batch:front',now],['tied-a','batch:front',now],
    ['unrelated','batch-new:front',now],['invalid','batch:front',now,'damaged'],
    ['number',15,now],['string','15',now],['escaped','saved-name',now],['legacy','first-id',now]
  ];
  for(const [id,requestId,created,status='queued'] of rows){
    fs.mkdirSync(path.join(folder,id));
    let record=JSON.stringify({id,requestId,created,status,projectId:'project',revision:3,
      type:'paint-render',stage:'等待执行'});
    if(id==='escaped')record=record.replace('saved-name',String.raw`\u0073aved-name`);
    if(id==='legacy')record=record.slice(0,-1)+',"requestId":"last-id"}';
    fs.writeFileSync(path.join(folder,id,'job.json'),record);
  }
  const query=(key,mode)=>callProjectFileKernel(folder,'jobs_call',16,
    Buffer.from(JSON.stringify(['project',rows.map(([id])=>id),key,mode])),bytes=>JSON.parse(bytes));
  assert.equal(query('batch:front','exact').id,'tied-a');
  assert.deepEqual(query('batch:','prefix').map(job=>job.id),['tied-a','tied-b','old']);
  assert.equal(query('missing','exact'),null);
  assert.equal(query(15,'exact').id,'number');
  assert.equal(query('saved-name','exact').id,'escaped');
  assert.equal(query('last-id','exact').id,'legacy');
  assert.equal(query('first-id','exact'),null);
});

test('viewport and reuse queries return only the published bake data their callers need',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-bakes-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const now='2025-04-01T03:00:00Z',earlier='2025-04-01T01:00:00Z',later='2025-04-01T05:00:00Z';
  const jobFile=(id,name)=>`/api/projects/project/jobs/${id}/files/${name}`;
  const ids=['tied-b','tied-a','old','render','future','running','backup','corrupt'];
  for(const id of ids){
    const root=path.join(folder,id),file=name=>jobFile(id,name);
    fs.mkdirSync(root);
    const job={id,projectId:'project',revision:3,type:'paint-preview',status:'completed',
      stage:'已完成',created:now,colorUrl:file('color.png'),materialUrls:{normal:file('normal.png')},
      paintReport:{activeChannels:['color','normal'],otherDetails:'omit'}};
    if(id==='old')job.created=earlier;
    if(id==='render'||id==='future'){
      Object.assign(job,{type:'paint-render',created:later,renderUrl:file('render.png')});
      delete job.colorUrl;
    }
    if(id==='future')job.revision=4;
    if(id==='running')Object.assign(job,{status:'running',created:later});
    if(id==='backup'){
      Object.assign(job,{type:'paint-backup',created:later,archiveUrl:file('project.zip')});
      delete job.colorUrl;
    }
    if(id==='corrupt')Object.assign(job,{projectId:'other',created:later});
    fs.writeFileSync(path.join(root,'job.json'),JSON.stringify(job));
  }
  const query=(operation,records,...options)=>callProjectFileKernel(folder,'jobs_call',operation,
    Buffer.from(JSON.stringify(['project',records,...options])),bytes=>JSON.parse(bytes));
  assert.deepEqual(query(18,ids),{status:'completed',revision:3,colorUrl:jobFile('tied-a','color.png'),
    materialUrls:{normal:jobFile('tied-a','normal.png')},paintReport:{activeChannels:['color','normal']}});
  assert.equal(query(18,['backup','running','render','corrupt']),null);
  assert.deepEqual(query(19,ids,3),['render','tied-a','tied-b','old']);
  assert.deepEqual(query(19,ids,2),[]);

  const file=id=>path.join(folder,id,'job.json');
  const running=JSON.parse(fs.readFileSync(file('running'),'utf8'));
  writeJobUpdate(folder,running,{status:'completed',stage:'已完成'},later);
  assert.equal(query(18,ids).colorUrl,jobFile('running','color.png'));
  fs.writeFileSync(file('running'),'{"id":');
  assert.equal(query(18,ids).colorUrl,jobFile('tied-a','color.png'));

  const edited=JSON.parse(fs.readFileSync(file('tied-a'),'utf8'));
  fs.writeFileSync(file('tied-a'),JSON.stringify({...edited,revision:2}));
  assert.equal(query(18,ids).revision,2);
  fs.unlinkSync(file('tied-a'));
  fs.mkdirSync(file('tied-a'));
  assert.equal(query(18,ids).colorUrl,jobFile('tied-b','color.png'));
  assert.equal(query(18,ids.filter(id=>id!=='tied-b')).colorUrl,jobFile('old','color.png'));
});

test('job recovery isolates malformed records and preserves the original bytes', async t=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-recovery-'));
  let readOnly=null;
  t.after(()=>{
    if(readOnly&&fs.existsSync(readOnly))fs.chmodSync(readOnly,0o755);
    fs.rmSync(data,{recursive:true,force:true});
  });
  const env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
  const project=(id)=>{
    const folder=path.join(data,'projects',id);
    fs.mkdirSync(folder,{recursive:true});
    fs.writeFileSync(path.join(folder,'project.json'),JSON.stringify({id,name:id,source:{},revision:0,workflowType:'pbr_paint'}));
    return folder;
  };
  const mixed=project('mixed'),other=project('other');
  const damagedDraft=path.join(project('blocked-draft'),'project-draft.json');
  fs.mkdirSync(damagedDraft);
  const truncatedProject=path.join(project('truncated-project'),'project.json');
  fs.writeFileSync(truncatedProject,'{"id":');
  function write(folder,id,status,raw){
    const parent=path.join(folder,'jobs',id);
    fs.mkdirSync(parent,{recursive:true});
    const file=path.join(parent,'job.json');
    const projectId=path.basename(folder);
    fs.writeFileSync(file,raw??JSON.stringify({id,projectId,type:'paint-backup',
      status,revision:0,stage:'任务',created:'2025-01-01T00:00:00Z',
      ...(status==='completed'?{archiveUrl:`/api/projects/${projectId}/jobs/${id}/files/backup/project.zip`}:{})}));
    return file;
  }
  const truncated=write(mixed,'truncated',null,'{"id":');
  const incomplete=write(mixed,'incomplete',null,'{"status":"completed"}');
  const tooLarge=write(mixed,'oversized',null,'{}');
  fs.truncateSync(tooLarge,32*1024*1024+1);
  const notAFile=write(mixed,'directory-record',null,'{}');
  fs.unlinkSync(notAFile);
  fs.mkdirSync(notAFile);
  write(mixed,'array',null,'[]');
  const completed=(id,properties)=>JSON.stringify({id,projectId:'mixed',type:'paint-backup',
    status:'completed',revision:0,stage:'已完成',created:'2025-01-01T00:00:00Z',
    archiveUrl:`/api/projects/mixed/jobs/${id}/files/backup/project.zip`,...properties});
  write(mixed,'foreign-output',null,completed('foreign-output',{archiveUrl:'/api/projects/another/jobs/foreign-output/files/backup/project.zip'}));
  write(mixed,'wrong-revision',null,completed('wrong-revision',{revision:2**53}));
  write(mixed,'no-output',null,JSON.stringify({id:'no-output',projectId:'mixed',status:'completed',
    type:'paint-backup',revision:0,stage:'已完成',created:'2025-01-01T00:00:00Z'}));
  const finished=write(mixed,'finished','completed'),finishedBytes=fs.readFileSync(finished);
  write(mixed,'active','running');
  write(mixed,'cannot-read','running');
  const checkWriteFailure=process.getuid?.()>0;
  const cannotWrite=checkWriteFailure?write(mixed,'cannot-write','running'):null;
  readOnly=cannotWrite&&path.dirname(cannotWrite);
  if(readOnly)fs.chmodSync(readOnly,0o555);
  fs.mkdirSync(path.join(mixed,'jobs','without-record'));
  write(other,'waiting','queued');
  const program=`
    import fs from 'node:fs';
    import path from 'node:path';
    import {recover,listJobs,getJob} from './jobs.mjs';
    import {list} from './store.mjs';
    const lstat=fs.lstatSync;
    const matches=(file,id)=>path.basename(file)==='job.json'&&path.basename(path.dirname(file))===id;
    const denied=()=>{throw Object.assign(Error('simulated access error'),{code:'EACCES'});};
    fs.lstatSync=(file,...args)=>matches(file,'cannot-read')?denied():lstat(file,...args);
    recover();
    console.log(JSON.stringify({projects:list().map(item=>item.id).sort(),mixed:listJobs('mixed'),other:listJobs('other'),
      direct:getJob('mixed','truncated')}));
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',program],{
    cwd:path.resolve(import.meta.dirname,'..'),env
  });
  let stdout='',stderr='';
  child.stdout.on('data',bytes=>stdout+=bytes);
  child.stderr.on('data',bytes=>stderr+=bytes);
  assert.equal((await once(child,'close'))[0],0,stderr);
  const {projects,mixed:jobs,other:otherJobs,direct}=JSON.parse(stdout);
  assert.deepEqual(projects,['mixed','other']);
  assert.match(stderr,/无法读取工程 blocked-draft/);
  assert.ok(fs.statSync(damagedDraft).isDirectory());
  assert.match(stderr,/truncated-project/);
  assert.equal(fs.readFileSync(truncatedProject,'utf8'),'{"id":');
  assert.deepEqual(Object.fromEntries(jobs.map(job=>[job.id,job.status])),
    {active:'interrupted',array:'corrupt','cannot-read':'corrupt',...(checkWriteFailure?{'cannot-write':'interrupted'}:{}),
      'directory-record':'corrupt',finished:'completed','foreign-output':'corrupt',
      incomplete:'corrupt','no-output':'corrupt',oversized:'corrupt',truncated:'corrupt','wrong-revision':'corrupt'});
  assert.equal(otherJobs[0].status,'interrupted');
  assert.equal(JSON.parse(fs.readFileSync(path.join(mixed,'jobs','active','job.json'),'utf8')).status,'interrupted');
  assert.equal(JSON.parse(fs.readFileSync(path.join(other,'jobs','waiting','job.json'),'utf8')).status,'interrupted');
  assert.deepEqual(fs.readFileSync(finished),finishedBytes);
  assert.match(direct.error,/JSON 格式无效/);
  assert.match(stderr,/incomplete.*字段缺失/);
  assert.match(stderr,/array.*必须是 JSON 对象/);
  assert.match(stderr,/foreign-output.*output/);
  assert.match(stderr,/wrong-revision.*revision/);
  assert.match(stderr,/oversized.*文件类型或大小/);
  assert.match(stderr,/truncated.*JSON/);
  assert.match(stderr,/cannot-read.*读取记录.*EACCES/);
  if(cannotWrite){
    assert.match(stderr,/cannot-write.*写入中断状态.*EACCES/);
    const unsaved=jobs.find(job=>job.id==='cannot-write');
    assert.equal(unsaved.type,'paint-backup');
    assert.equal(unsaved.statusUnwritten,true);
    assert.match(unsaved.error,/恢复写入权限后可重试/);
    assert.equal(JSON.parse(fs.readFileSync(cannotWrite,'utf8')).status,'running');
  }
  assert.equal(fs.readFileSync(truncated,'utf8'),'{"id":');
  assert.equal(fs.readFileSync(incomplete,'utf8'),'{"status":"completed"}');
});

test('Rust progress writes publish one complete record and invalidate its snapshot only on success',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-progress-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const folder=path.join(dir,'render'),file=path.join(folder,'job.json');
  const original={id:'render',projectId:'fixture',type:'paint-render',status:'running',revision:7,
    stage:'路径追踪渲染冻结修订',created:'2026-12-03T00:00:00.000Z',renderBookmark:{name:'主机位'}};
  fs.mkdirSync(folder);
  fs.writeFileSync(file,JSON.stringify(original));
  const request={id:original.projectId,known:'7',version:'unchanged-file'};
  const first=projectSnapshot({...request,jobIds:[original.id]},dir,{head:{paint:true,revision:'7'}});
  const cached=tag=>projectSnapshot({...request,clientTag:tag});
  const updated='2026-12-03T00:00:01.000Z',progress={phase:'sample',sample:4,total:64};
  const next=writeJobUpdate(dir,original,{progress},updated);
  assert.deepEqual(next,{...original,progress,updated});
  const saved=fs.readFileSync(file,'utf8');
  assert.deepEqual(JSON.parse(saved),next);
  assert.deepEqual(cached(first.etag),{readDocument:false});
  const refreshed=projectSnapshot({...request,clientTag:first.etag,jobIds:[original.id]},dir);
  assert.notEqual(refreshed.etag,first.etag);
  assert.deepEqual(JSON.parse(refreshed.body),{document:null,jobs:[next]});

  const rename=fs.renameSync;
  t.mock.method(fs,'renameSync',(source,target)=>{
    if(target===file)throw Object.assign(Error('simulated rename failure'),{code:'EACCES'});
    return rename(source,target);
  });
  assert.throws(()=>writeJobUpdate(dir,next,{status:'completed'},updated),{code:'EACCES'});
  assert.deepEqual(cached(refreshed.etag),{status:304,etag:refreshed.etag});
  assert.equal(fs.readFileSync(file,'utf8'),saved);
  assert.deepEqual(fs.readdirSync(dir),['render']);
});

test('terminal write failures preserve task identity and allow retry of the frozen project',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-full-disk-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const program=`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import {setTimeout as delay} from 'node:timers/promises';
    import {cancel,getJob,hasPendingJobs,jobDir,retryJob,setBaseUrl,submit,waitForJob} from './jobs.mjs';
    import {EventEmitter} from 'node:events';
    import {createPaint} from './paint.mjs';
    const doc=await createPaint({name:'任务写入故障验收',modelTemplate:'cube'});
    const backup=request=>submit(doc.id,'paint-backup',doc.revision,request);
    const rename=fs.renameSync;
    fs.renameSync=(source,target)=>{
      if(path.basename(target)==='job.json'&&
         ['completed','failed','cancelled'].includes(JSON.parse(fs.readFileSync(source)).status)){
        throw Object.assign(Error('simulated full disk'),{code:'ENOSPC'});
      }
      return rename(source,target);
    };
    const waiting=backup('waiting'),waitingDir=jobDir(doc.id,waiting.id);
    const connection=new EventEmitter();
    const wait=(job,timeout=2000)=>waitForJob(doc.id,job.id,timeout,connection);
    async function terminal(job){
      const deadline=Date.now()+10000;
      let result;
      do{result=await wait(job);}while(['queued','running'].includes(result.status)&&Date.now()<deadline);
      return result;
    }
    assert.equal((await wait(waiting,5)).status,'queued');
    assert.equal(connection.listenerCount('close'),0);
    const disconnected=wait(waiting);
    connection.emit('close');
    assert.equal((await disconnected).status,'queued');
    assert.equal(connection.listenerCount('close'),0);
    const subscribers=[wait(waiting),wait(waiting)];
    assert.equal(connection.listenerCount('close'),2);
    assert.equal((await cancel(doc.id,waiting.id)).status,'cancelled');
    assert.equal(connection.listenerCount('close'),0);
    for(const receipt of await Promise.all(subscribers))assert.equal(receipt.status,'cancelled');
    assert.equal((await wait(waiting)).status,'cancelled');
    assert.equal(getJob(doc.id,waiting.id).statusUnwritten,true);
    assert.equal(JSON.parse(fs.readFileSync(path.join(waitingDir,'job.json'))).status,'queued');
    setBaseUrl('http://127.0.0.1:8766');
    async function settle(){
      const deadline=Date.now()+10000;
      while(hasPendingJobs()&&Date.now()<deadline)await delay(20);
      assert.equal(hasPendingJobs(),false);
    }
    const working=backup('full'),folder=jobDir(doc.id,working.id);
    const failed=terminal(working);
    await settle();
    const status=getJob(doc.id,working.id);
    assert.equal((await failed).status,'failed');
    assert.equal(status.status,'failed');
    assert.equal(status.type,'paint-backup');
    assert.equal(status.revision,doc.revision);
    assert.equal(status.statusUnwritten,true);
    assert.match(status.error,/磁盘空间不足/);
    const jobFile=path.join(folder,'job.json'),original=fs.readFileSync(jobFile);
    const snapshot=fs.readFileSync(path.join(folder,'snapshot.json'));
    assert.equal(JSON.parse(original).status,'running');

    fs.renameSync=rename;
    fs.writeFileSync(path.join(folder,'..','..','project.json'),JSON.stringify({...doc,revision:doc.revision+1}));
    const next=retryJob(doc.id,working.id,'space-freed');
    const completed=terminal(next);
    await settle();
    assert.equal(getJob(doc.id,next.id).status,'completed');
    assert.equal((await completed).status,'completed');
    assert.equal(connection.listenerCount('close'),0);
    assert.deepEqual(fs.readFileSync(path.join(jobDir(doc.id,next.id),'snapshot.json')),snapshot);
    assert.deepEqual(fs.readFileSync(jobFile),original);
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',program],{
    cwd:path.resolve(import.meta.dirname,'..'),env:{...process.env,ARACHNE_DATA_DIR:dir,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
  });
  let stderr='';
  child.stderr.on('data',bytes=>stderr+=bytes);
  assert.equal((await once(child,'close'))[0],0,stderr);
});

test('tool output decodes split UTF-8 and CRLF across reads and flushes progress on exit',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-output-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const stream=createJobOutput(dir,true);
  try{
    const brush=Buffer.from('绘\r'), warning=Buffer.from('告警\r\n');
    assert.deepEqual(stream.stdout(brush.subarray(0,1)),[]);
    assert.deepEqual(stream.stderr(warning.subarray(0,2)),[]);
    assert.deepEqual(stream.stderr(warning.subarray(2)),[]);
    assert.deepEqual(stream.stdout(brush.subarray(1)),[]);
    assert.deepEqual(stream.stdout(Buffer.from('\n\n进行')),['绘','']);
    assert.deepEqual(stream.stdout(Buffer.from([0xf0,0x9f])),[]);
    assert.deepEqual(stream.finish(),['进行�']);
    assert.equal(fs.readFileSync(path.join(dir,'run.log'),'utf8'),'告警\r\n绘\r\n\n进行�');
  }finally{stream.dispose();}
});

test('large GLB receipts survive arbitrary splits and discarded lines cannot publish a suffix',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-lines-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const stream=createJobOutput(dir,true);
  const line='ARACHNE_GLB_EXPORT '+JSON.stringify({udimAtlases:Array(3000).fill({material:'陶瓷机身',tiles:[1001,1002]})});
  const bytes=Buffer.from(line+'\r\n');
  try{
    const received=[];
    for(let i=0;i<bytes.length;i+=4093)received.push(...stream.stdout(bytes.subarray(i,i+4093)));
    assert.equal(received.length,1);
    assert.equal(received[0].length,line.length);
    assert.equal(received[0],line);
    const noise=Buffer.alloc(65537,120);
    assert.deepEqual(stream.stdout(noise),[]);
    assert.deepEqual(stream.stdout(Buffer.from('material-bake\nmaterial-documents\n')),['material-documents']);
    assert.deepEqual(stream.finish(),[]);
    assert.equal(fs.readFileSync(path.join(dir,'run.log'),'utf8'),line+'\r\n'+noise+'material-bake\nmaterial-documents\n');
  }finally{stream.dispose();}
});

test('model build output preserves raw logs and only publishes valid stdout stages',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-model-output-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const stream=createModelBuildOutput(dir);
  try{
    const line=Buffer.from('ARACHNE_MODEL_STAGE {"stage":"重建表面"}\r\n');
    const split=line.indexOf(Buffer.from('重'))+1;
    const warning=Buffer.concat([Buffer.from('ARACHNE_MODEL_STAGE {"stage":"不要发布"}\n'),Buffer.from([0xff])]);
    const tail=Buffer.from('ARACHNE_MODEL_STAGE {broken}\nARACHNE_MODEL_STAGE {"stage":"检查原 UV"}');
    assert.deepEqual(stream.stdout(line.subarray(0,split)),[]);
    assert.deepEqual(stream.stderr(warning),[]);
    assert.deepEqual(stream.stdout(line.subarray(split)),['重建表面']);
    assert.deepEqual(stream.stdout(tail),[]);
    assert.deepEqual(stream.finish(),['检查原 UV']);
    assert.deepEqual(fs.readFileSync(path.join(dir,'build.log')),Buffer.concat([
      line.subarray(0,split),warning,line.subarray(split),tail
    ]));
    assert.equal(fs.existsSync(path.join(dir,'run.log')),false);
  }finally{stream.dispose();}
});

test('project snapshots only reread jobs for the project that changed',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-snapshot-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const request={id:'snapshot-test',known:'2',version:'file-v2'};
  const foreign={...request,id:'other-snapshot-test'};
  const job={id:'next',projectId:request.id,revision:2,status:'queued',type:'paint-preview',
    stage:'等待执行',created:'2025-04-01T03:00:00Z'};
  const remote={...job,projectId:foreign.id};
  const localFolder=path.join(folder,request.id),remoteFolder=path.join(folder,foreign.id);
  for(const [dir,record] of [[localFolder,job],[remoteFolder,remote]]){
    fs.mkdirSync(path.join(dir,record.id),{recursive:true});
    fs.writeFileSync(path.join(dir,record.id,'job.json'),JSON.stringify(record));
  }
  const body={jobIds:[job.id]};
  const legacy=Buffer.from('{"workflowType":"pbr_paint","revision":2.0,"name":"旧工程"}');
  const document={head:{paint:true,revision:'2'},bytes:legacy};
  assert.equal(projectSnapshot(request).readDocument,true);
  const changed=projectSnapshot({...request,known:'1',...body},localFolder,document);
  assert.equal(changed.body[1],legacy);
  assert.deepEqual(JSON.parse(Buffer.concat(changed.body)),{document:JSON.parse(legacy),jobs:[job]});
  const initial=projectSnapshot({...request,known:null,...body},localFolder,document);
  assert.equal(initial.etag,undefined);
  assert.deepEqual(Buffer.concat(initial.body),Buffer.concat(changed.body));
  const otherWorkflow=projectSnapshot({...request,...body},localFolder,{head:{paint:false,revision:'2'}});
  assert.equal(otherWorkflow.status,404);
  const first=projectSnapshot({...request,...body},localFolder,document);
  const remoteFirst=projectSnapshot({...foreign,...body},remoteFolder,document);
  assert.match(first.etag,/^"[0-9a-f]{64}"$/);
  assert.deepEqual(JSON.parse(first.body),{document:null,jobs:[job]});
  const poll={...request,clientTag:first.etag},remotePoll={...foreign,clientTag:remoteFirst.etag};
  const updated='2025-04-01T03:01:00Z';
  writeJobUpdate(remoteFolder,remote,{status:'running'},updated);
  assert.deepEqual(projectSnapshot(poll),{status:304,etag:first.etag});
  assert.deepEqual(projectSnapshot(remotePoll),{readDocument:false});

  const next=writeJobUpdate(localFolder,job,{status:'running'},updated);
  assert.deepEqual(projectSnapshot(poll),{readDocument:false});
  const refreshed=projectSnapshot({...poll,jobIds:[job.id]},localFolder);
  assert.notEqual(refreshed.etag,first.etag);
  assert.deepEqual(JSON.parse(refreshed.body),{document:null,jobs:[next]});
  assert.deepEqual(projectSnapshot({...poll,clientTag:refreshed.etag}),{status:304,etag:refreshed.etag});

  callProjectKernel('jobs_call',13,Buffer.from(JSON.stringify([request.id,job.id,'failed','ENOSPC',updated])),()=>true);
  assert.deepEqual(projectSnapshot({...poll,clientTag:refreshed.etag}),{readDocument:false});
  const unsaved=JSON.parse(projectSnapshot({...poll,jobIds:[job.id]},localFolder).body).jobs[0];
  assert.equal(unsaved.status,'failed');
  assert.equal(unsaved.type,job.type);
  assert.equal(unsaved.statusUnwritten,true);
  assert.match(unsaved.error,/磁盘空间不足/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(localFolder,job.id,'job.json'))),next);
  const durable=writeJobUpdate(localFolder,next,{status:'cancelled',stage:'已取消'},updated);
  assert.deepEqual(JSON.parse(projectSnapshot({...poll,jobIds:[job.id]},localFolder).body).jobs,[durable]);
});

test('render sampling transmits only the newest progress and keeps full snapshots available',t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-sampling-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const original={id:'render',projectId:'sample-test',type:'paint-render',status:'running',revision:3,
    created:'2025-04-01T03:00:00Z',stage:'路径追踪'};
  fs.mkdirSync(path.join(folder,original.id));
  fs.writeFileSync(path.join(folder,original.id,'job.json'),JSON.stringify(original));
  const request={id:original.projectId,known:'3',version:'file-r3',progressDelta:true};
  const first=projectSnapshot({...request,jobIds:[original.id]},folder,{head:{paint:true,revision:'3'}});
  const poll={...request,clientTag:first.etag};
  const updated='2025-04-01T03:00:01Z';
  const next=writeJobUpdate(folder,original,{progress:{phase:'sample',sample:1,total:64}},updated);
  const progress={phase:'sample',sample:3,total:64};
  const stored=writeJobUpdate(folder,next,{progress},updated);
  assert.deepEqual(projectSnapshot({...poll,progressDelta:false}),{readDocument:false});
  const delta=projectSnapshot(poll);
  assert.equal(delta.status,200);
  assert.notEqual(delta.etag,first.etag);
  assert.deepEqual(JSON.parse(delta.body),{document:null,jobProgress:{id:original.id,progress,updated}});
  assert.deepEqual(projectSnapshot({...poll,clientTag:delta.etag}),{status:304,etag:delta.etag});
  assert.deepEqual(projectSnapshot(poll),{readDocument:false});
  const full=projectSnapshot({...poll,jobIds:[original.id]},folder);
  assert.deepEqual(JSON.parse(full.body),{document:null,jobs:[stored]});

  const saved=writeJobUpdate(folder,stored,{progress:{...progress,sample:4}},updated);
  const cancelled=writeJobUpdate(folder,saved,{status:'cancelled',stage:'已取消'},updated);
  const end={...poll,clientTag:full.etag};
  assert.deepEqual(projectSnapshot(end),{readDocument:false});
  assert.deepEqual(JSON.parse(projectSnapshot({...end,jobIds:[original.id]},folder).body),{
    document:null,jobs:[cancelled]
  });
});

test('two concurrent stages coalesce without losing the preceding stage or serving stale clients',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-pair-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const id='pair',jobIds=['one','two'],updated='2026-01-01T00:00:00Z';
  const jobs=jobIds.map((key,i)=>{
    fs.mkdirSync(path.join(dir,key));
    const job={id:key,projectId:id,status:'running',revision:1,stage:'start',created:updated,type:i?'paint-backup':'paint-render'};
    fs.writeFileSync(path.join(dir,key,'job.json'),JSON.stringify(job));
    return job;
  });
  const req={id,known:'1',version:'v1',taskDeltas:true};
  req.clientTag=projectSnapshot({...req,jobIds},dir,{head:{paint:true,revision:'1'}}).etag;
  const first=writeJobUpdate(dir,jobs[0],{stage:'render',progress:{phase:'stage'}},updated);
  writeJobUpdate(dir,jobs[1],{stage:'archive',progress:{phase:'stage'}},updated);
  const progress={phase:'sample',sample:3,total:32};
  const live=writeJobUpdate(dir,first,{progress},updated);
  assert.deepEqual(projectSnapshot({...req,taskDeltas:false,progressDelta:true}),{readDocument:false});
  const result=projectSnapshot(req);
  assert.deepEqual(JSON.parse(result.body).jobUpdates,[
    {id:'one',stage:'render',progress,updated},{id:'two',stage:'archive',progress:{phase:'stage'},updated}]);
  assert.deepEqual(projectSnapshot(req),{readDocument:false});
  req.clientTag=result.etag;
  assert.equal(projectSnapshot(req).status,304);
  writeJobUpdate(dir,live,{status:'cancelled',stage:'stop'},updated);
  assert.deepEqual(projectSnapshot(req),{readDocument:false});
});

test('export publication checks the live revision and backups keep their frozen revision',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-publication-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const job=path.join(directory,'jobs','export');
  fs.mkdirSync(job,{recursive:true});
  fs.writeFileSync(path.join(directory,'project.json'),JSON.stringify({id:'project',name:'Fixture',source:{},revision:8}));
  const finish=(output,revision=7)=>callProjectStorage(directory,'job-finish-output',{
    projectId:'project',jobId:'export',revision,output
  });
  const glb={kind:'glb',sha256:'1'.repeat(64)};
  fs.writeFileSync(path.join(job,'model.glb.tmp'),'completed GLB');
  assert.match(finish(glb).error,/工程已变化/);
  assert.equal(fs.readFileSync(path.join(job,'model.glb.tmp'),'utf8'),'completed GLB');
  assert.equal(fs.existsSync(path.join(job,'model.glb')),false);
  assert.match(finish({kind:'textures',portable:true}).error,/工程已变化/);
  assert.deepEqual(finish({kind:'backup',portable:true}),{
    portable:true,archiveUrl:'/api/projects/project/jobs/export/files/backup/project.zip'
  });
  assert.deepEqual(finish(glb,8),{
    glbUrl:'/api/projects/project/jobs/export/files/model.glb',glbSha256:glb.sha256
  });
  assert.equal(fs.readFileSync(path.join(job,'model.glb'),'utf8'),'completed GLB');
  assert.equal(fs.existsSync(path.join(job,'model.glb.tmp')),false);
  fs.writeFileSync(path.join(directory,'project-draft.json'),JSON.stringify({id:'project',name:'Fixture',source:{},revision:9}));
  assert.match(finish({kind:'textures',portable:true},8).error,/工程已变化/);
  assert.equal(finish({kind:'textures',portable:true},9).portable,true);
});

test('cancelled work leaves the queue and the file lane advances independently in submission order',t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-lanes-'));
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const queue=(operation,input=null)=>callProjectKernel('jobs_call',operation,Buffer.from(JSON.stringify(input)),
    bytes=>JSON.parse(bytes.toString('utf8')));
  const time='2025-01-01T00:00:00Z', snapshot={id:'project',revision:7};
  const submissions=[['obsolete','paint-export'],['preview','paint-preview'],['render','paint-render'],
    ['backup','paint-backup'],['export','paint-texture-export']]
    .map(([id,type])=>({id,type,created:time,fields:{},task:{labId:'test',taskId:null}}));
  const published=callProjectStorage(directory,'job-publish',[snapshot,submissions,time]);
  assert.equal(queue(4),false);
  assert.equal(queue(3,published),true);
  assert.equal(queue(20,['project','render']),3);
  assert.equal(queue(20,['project','export']),2);
  assert.equal(queue(20,['other','render']),null);
  assert.equal(queue(4),true);
  assert.deepEqual(published[0],{id:'obsolete',projectId:'project',type:'paint-export',revision:7,
    requestId:null,retryOf:null,task:{labId:'test',taskId:null},status:'queued',stage:'等待执行',created:time,updated:time});
  assert.equal(queue(8,['other-project','obsolete']),null);
  assert.deepEqual(queue(8,['project','obsolete']),published[0]);
  assert.deepEqual(queue(1),[published[1],published[3]]);
  assert.equal(queue(20,['project','preview']),null);
  assert.equal(queue(20,['project','render']),1);
  assert.equal(queue(20,['project','export']),1);
  assert.deepEqual(queue(1),[]);
  assert.equal(queue(8,['project','preview']),null);
  assert.equal(queue(9,'backup'),true);
  assert.deepEqual(queue(1),[published[4]]);
  assert.equal(queue(9,'obsolete'),false);
  assert.deepEqual(queue(1),[]);
  assert.equal(queue(9,'preview'),true);
  assert.deepEqual(queue(1),[published[2]]);
  assert.equal(queue(9,'render'),true);
  assert.equal(queue(9,'export'),true);
  assert.equal(queue(4),false);
});

test('a render batch rolls back incomplete submission and retries its own frozen revision',async t=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-batch-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
  const program=`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import {cancel,cancelWaiting,hasPendingJobs,listJobs,readJobLog,retryJob,runProcess,setBaseUrl,stop,submit,submitRenderBatch} from './jobs.mjs';
    import {callProjectStorage} from './project-transaction.mjs';
    const camera={projection:'perspective',eye:[2,2,2],target:[0,0,0],up:[0,1,0],fov:50,orthoHeight:4};
    const doc={id:'batch',name:'批量取景',revision:4,workflowType:'pbr_paint',paint:{renderBookmarks:[
      {id:'front',name:'正面',camera},{id:'side',name:'侧面',camera:{...camera,eye:[3,2,2]}}
    ]}};
    const request={revision:4,requestId:'submission',bookmarkIds:['front','side']};
    const folder=path.join(process.env.ARACHNE_DATA_DIR,'projects',doc.id,'jobs');
    const occupied=path.join(folder,'occupied');
    fs.mkdirSync(occupied,{recursive:true});
    const submissions=['first','occupied'].map(id=>({id,type:'paint-render',
      created:'2025-01-01T00:00:00Z',fields:{}}));
    assert.throws(()=>callProjectStorage(folder,'job-publish',[doc,submissions,submissions[0].created]));
    assert.deepEqual(fs.readdirSync(folder),['occupied']);
    assert.equal(listJobs(doc.id).length,0);
    fs.rmdirSync(occupied);
    const layered={...doc,id:'layered',paint:{...doc.paint,renderViewLayers:[
      {name:'机身',samples:3,collections:[],lights:null,material:null}
    ]}};
    const layerRequest={...request,settings:{viewLayer:'机身',samples:512}};
    const shots=submitRenderBatch(layered,layerRequest);
    assert.deepEqual(shots.map(j=>j.paintSettings.samples),[3,3]);
    assert.deepEqual(submitRenderBatch(layered,layerRequest).map(j=>j.id),shots.map(j=>j.id));
    assert.throws(()=>submitRenderBatch(layered,{...request,requestId:'other',settings:{viewLayer:'已删除'}}),/找不到视图层/);
    assert.equal(listJobs(layered.id).length,2);
    assert.equal(cancelWaiting(layered.id,shots.map(j=>j.id)).cancelled.length,2);
    const items=submitRenderBatch(doc,request);
    assert.equal(items.length,2);
    assert.deepEqual(submitRenderBatch(doc,request).map(job=>job.id),items.map(job=>job.id));
    assert.deepEqual(submitRenderBatch(doc,{...request,bookmarkIds:['side','front']}).map(job=>job.id),[items[1].id,items[0].id]);
    assert.throws(()=>submitRenderBatch(doc,{...request,settings:{samples:12}}),/其他出图设置/);
    assert.throws(()=>submitRenderBatch(doc,{...request,bookmarkIds:['front','front']}),/不重复/);
    assert.throws(()=>submitRenderBatch(doc,{...request,settings:{camera}}),/使用相机书签/);
    const [first,second]=items;
    const options={settings:first.paintSettings};
    assert.equal(submit(doc.id,'paint-render',4,first.requestId,null,null,options).id,first.id);
    assert.throws(()=>submit(doc.id,'paint-render',4,first.requestId,null,null,{settings:{...options.settings,samples:5}}),/其他渲染设置/);
    assert.equal(listJobs(doc.id).length,2);
    for(const job of items){
      const stash=path.join(folder,job.id);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stash,'snapshot.json'))),doc);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stash,'job.json'))),job);
    }
    fs.writeFileSync(path.join(folder,'..','project.json'),JSON.stringify({...doc,source:{},revision:5}));
    await cancel(doc.id,first.id);
    const originalSnapshot=path.join(folder,first.id,'snapshot.json');
    const originalBytes=JSON.stringify(doc,null,2);
    // Replace only this batch member. Fresh batch snapshots may share an inode.
    fs.writeFileSync(originalSnapshot+'.next',originalBytes);
    fs.renameSync(originalSnapshot+'.next',originalSnapshot);
    const retried=retryJob(doc.id,first.id,'retry-first',null,'paint-render');
    assert.equal(retryJob(doc.id,first.id,'retry-first',null,'paint-render').id,retried.id);
    assert.equal(listJobs(doc.id).length,3);
    assert.equal(retried.revision,4);
    assert.deepEqual(retried.paintSettings,first.paintSettings);
    assert.deepEqual(retried.renderBookmark,first.renderBookmark);
    const retrySnapshot=path.join(folder,retried.id,'snapshot.json');
    assert.equal(fs.readFileSync(retrySnapshot,'utf8'),originalBytes);
    fs.writeFileSync(originalSnapshot,'{"id":');
    assert.equal(fs.readFileSync(retrySnapshot,'utf8'),originalBytes);
    await cancel(doc.id,second.id);
    const snapshot=path.join(folder,second.id,'snapshot.json');
    fs.unlinkSync(snapshot);
    assert.throws(()=>retryJob(doc.id,second.id,'retry-missing'),{code:'ENOENT'});
    fs.writeFileSync(snapshot,JSON.stringify({...doc,id:'foreign'}));
    assert.throws(()=>retryJob(doc.id,second.id,'retry-foreign'),{status:409});
    fs.writeFileSync(snapshot,JSON.stringify({...doc,revision:5}));
    assert.throws(()=>retryJob(doc.id,second.id,'retry-wrong-revision'),{status:409});
    fs.writeFileSync(snapshot,JSON.stringify({...doc,workflowType:'other'}));
    assert.throws(()=>retryJob(doc.id,second.id,'retry-wrong-workflow'),/对应的涂装工程/);
    fs.writeFileSync(snapshot,'{"id":');
    assert.throws(()=>retryJob(doc.id,second.id,'retry-corrupt'),{status:422});
    assert.equal(fs.readFileSync(snapshot,'utf8'),'{"id":');
    assert.equal(listJobs(doc.id).length,3);
    assert.deepEqual(readJobLog(doc.id,retried.id),{jobId:retried.id,text:'',truncated:false});
    const lines=[];
    const source='process.stdout.write('+JSON.stringify('较早的中文日志\\r\\n最后一行')+')';
    await runProcess(retried,process.execPath,['-e',source],{onLine:line=>lines.push(line)});
    assert.deepEqual(lines,['较早的中文日志','最后一行']);
    assert.equal(readJobLog(doc.id,retried.id).text,'较早的中文日志\\r\\n最后一行');
    const repeated='后续处理\\n';
    const retained='完成\\n';
    fs.appendFileSync(path.join(folder,retried.id,'run.log'),repeated.repeat(3000)+retained);
    const tail=readJobLog(doc.id,retried.id);
    const completeLines=Math.floor((32768-Buffer.byteLength(retained)-1)/Buffer.byteLength(repeated));
    assert.equal(tail.truncated,true);
    assert.equal(tail.text,repeated.repeat(completeLines)+retained);
    setBaseUrl('http://127.0.0.1:8766');
    const running=submit(doc.id,'paint-backup',5,'running');
    const waiting=submit(doc.id,'paint-backup',5,'waiting');
    assert.equal(running.status,'running');
    assert.equal(waiting.status,'queued');
    assert.equal(hasPendingJobs(),true);
    assert.throws(()=>cancelWaiting(doc.id,[waiting.id,'../invalid']),/无效/);
    assert.deepEqual(cancelWaiting('other',[waiting.id]),{cancelled:[]});
    assert.deepEqual(cancelWaiting(doc.id,[waiting.id,running.id,waiting.id]),{cancelled:[waiting.id]});
    assert.equal(listJobs(doc.id).find(j=>j.id===running.id).status,'running');
    assert.equal(listJobs(doc.id).find(j=>j.id===waiting.id).status,'cancelled');
    const frozen=retryJob(doc.id,waiting.id,'retry-backup');
    assert.equal(frozen.retryOf,waiting.id);
    assert.equal(fs.readFileSync(path.join(folder,frozen.id,'snapshot.json'),'utf8'),
      fs.readFileSync(path.join(folder,waiting.id,'snapshot.json'),'utf8'));
    await stop();
    assert.equal(hasPendingJobs(),false);
    assert.deepEqual(listJobs(doc.id).map(job=>job.status),Array(6).fill('cancelled'));
    assert.throws(()=>submit(doc.id,'paint-backup',5,'after-stop'),{status:503});
    assert.equal(listJobs(doc.id).length,6);
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',program],{
    cwd:path.resolve(import.meta.dirname,'..'),env
  });
  let stderr='';
  child.stderr.on('data',bytes=>stderr+=bytes);
  assert.equal((await once(child,'close'))[0],0,stderr);
});
