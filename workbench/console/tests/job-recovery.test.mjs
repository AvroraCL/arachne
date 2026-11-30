import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {callProjectKernel} from '../project-transaction.mjs';

test('job recovery isolates malformed records and preserves the original bytes', async t=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-recovery-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
  const project=(id)=>{
    const folder=path.join(data,'projects',id);
    fs.mkdirSync(folder,{recursive:true});
    fs.writeFileSync(path.join(folder,'project.json'),JSON.stringify({id,name:id,source:{},revision:0,workflowType:'pbr_paint'}));
    return folder;
  };
  const mixed=project('mixed'),other=project('other');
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
  write(mixed,'finished','completed');
  write(mixed,'active','running');
  write(other,'waiting','queued');
  const program=`
    import {recover,listJobs,getJob} from './jobs.mjs';
    recover();
    console.log(JSON.stringify({mixed:listJobs('mixed'),other:listJobs('other'),direct:getJob('mixed','truncated')}));
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',program],{
    cwd:path.resolve(import.meta.dirname,'..'),env
  });
  let stdout='',stderr='';
  child.stdout.on('data',bytes=>stdout+=bytes);
  child.stderr.on('data',bytes=>stderr+=bytes);
  assert.equal((await once(child,'close'))[0],0,stderr);
  const {mixed:jobs,other:otherJobs,direct}=JSON.parse(stdout);
  assert.deepEqual(Object.fromEntries(jobs.map(job=>[job.id,job.status])),
    {active:'interrupted',array:'corrupt','directory-record':'corrupt',finished:'completed','foreign-output':'corrupt',
      incomplete:'corrupt','no-output':'corrupt',oversized:'corrupt',truncated:'corrupt','wrong-revision':'corrupt'});
  assert.equal(otherJobs[0].status,'interrupted');
  assert.match(direct.error,/JSON 格式无效/);
  assert.match(stderr,/incomplete.*字段缺失/);
  assert.match(stderr,/array.*必须是 JSON 对象/);
  assert.match(stderr,/foreign-output.*output/);
  assert.match(stderr,/wrong-revision.*revision/);
  assert.match(stderr,/oversized.*文件类型或大小/);
  assert.match(stderr,/truncated.*JSON/);
  assert.equal(fs.readFileSync(truncated,'utf8'),'{"id":');
  assert.equal(fs.readFileSync(incomplete,'utf8'),'{"status":"completed"}');
});

test('cancelled work leaves the queue and the file lane advances independently in submission order',()=>{
  const schedule=(active,queue)=>callProjectKernel('jobs_call',1,Buffer.from(JSON.stringify([active,queue])),
    bytes=>JSON.parse(bytes.toString('utf8')));
  const queue=[['paint-export',true],['paint-preview',false],['paint-render',false],
    ['paint-backup',false],['paint-texture-export',false]];
  assert.deepEqual(schedule(['render'],queue),{keep:[1,2,4],start:[{index:3,lane:'file'}]});
  assert.deepEqual(schedule(['file'],queue),{keep:[2,3,4],start:[{index:1,lane:'bake'}]});
  assert.deepEqual(schedule([],queue),{keep:[2,4],start:[{index:1,lane:'bake'},{index:3,lane:'file'}]});
});

test('a render batch rolls back incomplete submission and retries its own frozen revision',async t=>{
  const data=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-job-batch-'));
  t.after(()=>fs.rmSync(data,{recursive:true,force:true}));
  const env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
  const program=`
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import {cancel,listJobs,readJobLog,retryJob,runProcess,submitRenderBatch} from './jobs.mjs';
    const camera={projection:'perspective',eye:[2,2,2],target:[0,0,0],up:[0,1,0],fov:50,orthoHeight:4};
    const doc={id:'batch',name:'批量取景',revision:4,workflowType:'pbr_paint',paint:{renderBookmarks:[
      {id:'front',name:'正面',camera},{id:'side',name:'侧面',camera:{...camera,eye:[3,2,2]}}
    ]}};
    const request={revision:4,requestId:'submission',bookmarkIds:['front','side']};
    const folder=path.join(process.env.ARACHNE_DATA_DIR,'projects',doc.id,'jobs');
    const rename=fs.renameSync;
    let writes=0;
    fs.renameSync=(source,target)=>{
      if(path.dirname(target)===folder&&++writes===2)throw Object.assign(Error('simulated failure'),{code:'EACCES'});
      return rename(source,target);
    };
    assert.throws(()=>submitRenderBatch(doc,request),{code:'EACCES'});
    assert.deepEqual(fs.readdirSync(folder),[]);
    fs.renameSync=rename;
    const items=submitRenderBatch(doc,request);
    assert.equal(items.length,2);
    assert.deepEqual(submitRenderBatch(doc,request).map(job=>job.id),items.map(job=>job.id));
    assert.equal(listJobs(doc.id).length,2);
    for(const job of items){
      const stash=path.join(folder,job.id);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stash,'snapshot.json'))),doc);
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stash,'job.json'))),job);
    }
    fs.writeFileSync(path.join(folder,'..','project.json'),JSON.stringify({...doc,source:{},revision:5}));
    const [first,second]=items;
    await cancel(doc.id,first.id);
    const retried=retryJob(doc.id,first.id,'retry-first');
    assert.equal(retried.revision,4);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder,retried.id,'snapshot.json'))),doc);
    await cancel(doc.id,second.id);
    const snapshot=path.join(folder,second.id,'snapshot.json');
    fs.unlinkSync(snapshot);
    fs.writeFileSync(snapshot,JSON.stringify({...doc,id:'foreign'}));
    assert.throws(()=>retryJob(doc.id,second.id,'retry-foreign'),{status:409});
    fs.writeFileSync(snapshot,'{"id":');
    assert.throws(()=>retryJob(doc.id,second.id,'retry-corrupt'),{status:422});
    assert.equal(listJobs(doc.id).length,3);
    assert.deepEqual(readJobLog(doc.id,retried.id),{jobId:retried.id,text:'',truncated:false});
    await runProcess(retried,process.execPath,['-e','console.log("较早的中文日志")']);
    assert.equal(readJobLog(doc.id,retried.id).text,'较早的中文日志\\n');
    const repeated='后续处理\\n';
    const retained='完成\\n';
    fs.appendFileSync(path.join(folder,retried.id,'run.log'),repeated.repeat(3000)+retained);
    const tail=readJobLog(doc.id,retried.id);
    const completeLines=Math.floor((32768-Buffer.byteLength(retained)-1)/Buffer.byteLength(repeated));
    assert.equal(tail.truncated,true);
    assert.equal(tail.text,repeated.repeat(completeLines)+retained);
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',program],{
    cwd:path.resolve(import.meta.dirname,'..'),env
  });
  let stderr='';
  child.stderr.on('data',bytes=>stderr+=bytes);
  assert.equal((await once(child,'close'))[0],0,stderr);
});
