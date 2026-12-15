import fs from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {check,problem,errorInfo,hashObject,sha,validHash,validateProject,checkProject} from './protocol.mjs';
import {scanArtifacts,compareArtifacts,expectations} from './storage.mjs';
import {validateReplacement} from './model-guard.mjs';

const planLifetime=15*60*1000;
const jobTimeout=30*60*1000;
const jobLimit=16;
const now=()=>new Date().toISOString();
const final=new Set(['succeeded','failed','verification_failed','cancelled','interrupted']);
const receipt=job=>({...job,terminal:final.has(job.status),passed:!['failed','cancelled','verification_failed','interrupted'].includes(job.status)});
const summary=({job_id,command,project,revision,status,created_at,updated_at,progress,artifacts_published,verified})=>
  ({job_id,command,project,revision,status,created_at,updated_at,progress,artifacts_published,verified,terminal:final.has(status)});
function keyId(key){
  check(typeof key==='string'&&/^[\w.-]{1,128}$/.test(key),'请提供 1 至 128 位字母、数字、点、横线或下划线作为执行键','key');
  return sha('plugin-job-v1:'+key);
}
function getId({key,job_id}){
  check((key!==undefined)!==(job_id!==undefined),'请指定任务 ID 或执行键');
  return key!==undefined?keyId(key):job_id;
}
function planSignature(plan){
  const {command,plugin,hash,input,binding,expected}=plan;
  return hashObject({command,plugin,hash,input,binding,expected});
}

export function jobEngine({repo,prepare,confirmSource,read,applyModel,notify=()=>{},online=true}){
  let closing=false,draining=null;
  const queue=[],live=new Map(),reserving=new Map(),admitting=new Map();
  function persist(job){
    job.updated_at=now();
    repo.put('jobs',job.job_id,job);
    const {project,revision,plugin,name,job_id,command,status,progress}=job;
    // Delivery is a view hint. It may neither commit nor roll back work.
    try{notify({project,revision,plugin,name,job_id,command,status,progress});}catch{}
  }
  function stored(id){
    const j=repo.read('jobs',id);
    if(!j)throw problem('not_found','任务不存在',404);
    check(j.job_id===id,'任务记录不匹配');
    return j;
  }
  function getPlan(id){
    const p=repo.read('plans',id);
    if(!p)throw problem('not_found','计划不存在',404);
    check(p.plan_id===id&&p.signature===planSignature(p),'计划记录已变化');
    return p;
  }
  async function plan({command,input,expected}){
    if(!online)throw problem('service_required','请先启动本机工作台服务，无需打开界面',409);
    const wanted=expectations(expected);
    const {run,...bound}=await prepare(command,input,AbortSignal.timeout(120000));
    const p={...bound,command,expected:wanted,status:'planned',created_at:now(),
      plan_id:randomBytes(32).toString('hex'),expires_at:new Date(Date.now()+planLifetime).toISOString()};
    p.signature=planSignature(p);
    repo.put('plans',p.plan_id,p);
    return p;
  }
  async function fresh(p,signal){
    signal.throwIfAborted();
    const current=await prepare(p.command,p.input,signal);
    if(planSignature({...current,command:p.command,expected:p.expected})!==p.signature)
      throw problem('plan_changed','插件、工程或输入资源有变化，请重新预检',409);
    signal.throwIfAborted();
    return current;
  }
  function replay(job,p){
    if(job.signature!==p.signature)throw problem('key_conflict','该执行键已绑定其他输入',409,{job_id:job.job_id});
    return {...receipt(job),replayed:true};
  }
  function requireUnused(id){
    if([repo.paths.out,repo.paths.stage].some(root=>fs.lstatSync(path.join(root,id),{throwIfNoEntry:false})))
      throw problem('orphaned_job','存在执行记录以外的任务文件，请先核对历史任务',409,{job_id:id});
  }
  async function reserve(id,p){
    if(closing||!online)throw problem('service_required','工作台服务不可用',503);
    if(!(Date.parse(p.expires_at)>Date.now()))throw problem('plan_expired','计划已过期，请重新预检',409);
    if(live.size+reserving.size>=jobLimit)throw problem('busy','任务队列已满',409);
    const job={job_id:id,signature:p.signature,plan_id:p.plan_id,command:p.command,plugin:p.plugin,kind:p.kind,
      installation_id:p.binding?.installation,
      name:p.name,hash:p.hash,status:'checking',created_at:now(),project:p.input.project,revision:p.input.if_revision,
      project_changed:false,artifacts_published:false,verified:null,artifacts:[],progress:{phase:'checking',progress:0}};
    const task={job,p,controller:new AbortController()};
    admitting.set(id,task);
    try{
      await fresh(p,AbortSignal.any([task.controller.signal,AbortSignal.timeout(120000)]));
      task.controller.signal.throwIfAborted();
    }catch(error){
      if(!task.controller.signal.aborted)throw error;
      fail(job,error,task.controller.signal);
      return job;
    }finally{admitting.delete(id);}
    if(closing)throw problem('service_unavailable','工作台正在退出',503);
    job.status=job.progress.phase='queued';
    persist(job);
    live.set(id,task);queue.push(task);
    if(!draining)draining=drain();
    return job;
  }
  async function run({plan_id,key}){
    const id=keyId(key),p=getPlan(plan_id);
    const previous=repo.read('jobs',id);
    if(previous)return replay(previous,p);
    if(reserving.has(id))return replay(await reserving.get(id),p);
    requireUnused(id);
    const pending=reserve(id,p);
    reserving.set(id,pending);
    try{return receipt(await pending);}finally{reserving.delete(id);}
  }
  function progress(job,info){
    if(job.status!=='running')return;
    const {phase,completed,total,message}=info;
    const fraction=info.progress??(total>0?completed/total:undefined);
    const value=Number.isFinite(fraction)?Math.max(0,Math.min(1,fraction)):undefined;
    job.progress={phase:String(phase??'working').slice(0,64),progress:value,
      completed:Number.isSafeInteger(completed)?completed:undefined,total:Number.isSafeInteger(total)?total:undefined,
      message:typeof message==='string'?message.slice(0,180):undefined};
    persist(job);
  }
  function fail(job,e,signal){
    const err=signal.aborted?signal.reason:e;
    const cancelled=err?.code==='cancelled';
    job.status=cancelled?'cancelled':'failed';
    job.error=errorInfo(err);
    job.finished_at=now();persist(job);
  }
  function complete(job,out){
    job.output_directory=out;
    job.artifacts_published=true;
    job.status=job.verified?'succeeded':'verification_failed';
    job.progress={phase:'complete',progress:1};
    job.finished_at=now();
    persist(job);
  }
  async function execute({job,p,controller}){
    const {signal}=controller;
    const timer=setTimeout(()=>controller.abort(problem('timeout','任务执行超时',408)),jobTimeout);
    const stage=path.join(repo.paths.stage,job.job_id),out=path.join(repo.paths.out,job.job_id);
    let created=false;
    try{
      signal.throwIfAborted();
      job.status='running';job.started_at=now();progress(job,{phase:'checking',progress:0});
      const current=await fresh(p,signal);
      fs.mkdirSync(stage,{mode:0o700});created=true;
      const {files,...result}=await current.run({signal,output:stage,onProgress:info=>progress(job,info)});
      signal.throwIfAborted();
      progress(job,{phase:'verifying'});
      const artifacts=await scanArtifacts(stage,files,signal);
      await fresh(p,signal);
      job.result=result;
      job.artifacts=artifacts;
      job.verification=compareArtifacts(artifacts,p.expected);
      if(!artifacts.length){
        job.status=p.expected?'verification_failed':'succeeded';
        job.verified=p.expected?false:null;
        job.progress={phase:'complete',progress:1};
        job.finished_at=now();
        persist(job);
        return;
      }
      job.verified=job.verification.mismatches.length===0;
      job.status='publishing';persist(job);
      // Persist the exact manifest before the single atomic rename. A restart
      // can reconcile this window without ever replaying the adapter.
      check(!fs.existsSync(out),'输出目录已存在');
      fs.renameSync(stage,out);created=false;
      complete(job,out);
    }catch(error){
      if(job.artifacts_published)throw error;
      job.artifacts=[];job.verified=null;
      delete job.verification;
      fail(job,error,signal);
    }finally{
      clearTimeout(timer);
      if(created)await fs.promises.rm(stage,{recursive:true,force:true,maxRetries:4});
    }
  }
  async function drain(){
    try{
      while(queue.length){
        const task=queue.shift();
        try{await execute(task);}catch(e){console.error('plugin job storage:',e.message);}
        finally{live.delete(task.job.job_id);}
      }
    }finally{draining=null;}
  }
  function status(input){
    const id=getId(input);
    return receipt(admitting.get(id)?.job??stored(id));
  }
  function cancel(input){
    const id=getId(input),task=live.get(id)??admitting.get(id);
    if(task&&!task.controller.signal.aborted&&!final.has(task.job.status)){
      const index=queue.indexOf(task);
      const error=problem('cancelled','已取消任务',409);
      task.controller.abort(error);
      if(index>=0){
        queue.splice(index,1);live.delete(id);
        fail(task.job,error,task.controller.signal);
      }else if(task.job.status!=='publishing'){
        task.job.status='cancelling';persist(task.job);
      }
    }
    return status(input);
  }
  async function integrityOf(job){
    const want=Object.fromEntries(job.artifacts.map(f=>[f.path,f.sha256]));
    try{
      const actual=await scanArtifacts(path.join(repo.paths.out,job.job_id),Object.keys(want));
      return compareArtifacts(actual,want);
    }catch(e){
      return {error:errorInfo(e),mismatches:Object.keys(want),matched:0,total:job.artifacts.length};
    }
  }
  async function verify(input){
    const job=stored(getId(input));
    if(job.source_job_id){
      if(job.status!=='succeeded'||job.project_changed!==true)return receipt(job);
      check(!stored(job.source_job_id).source_job_id,'工程写回记录不能引用其他写回记录');
      const source=await verify({job_id:job.source_job_id});
      const verified=source.verified&&source.artifacts.some(a=>a.path==='result.glb'&&a.sha256===job.confirm);
      if(!verified){
        job.status='verification_failed';job.verified=false;job.integrity=source.integrity;
        persist(job);
      }
      return {...receipt(job),integrity:source.integrity};
    }
    if(!job.artifacts_published&&['succeeded','verification_failed'].includes(job.status)&&!job.artifacts.length)
      return receipt(job);
    if(!job.artifacts_published||!final.has(job.status))throw problem('not_published','尚无已发布的结果',409);
    const integrity=await integrityOf(job);
    const verified=Boolean(job.verified&&!integrity.error&&integrity.mismatches.length===0);
    // Never allow a concurrent or later status/replay to advertise a known bad file.
    // Preserve the original expected digests and require a fresh job after failure.
    if(!verified){
      job.verified=false;job.status='verification_failed';job.integrity=integrity;
      persist(job);
    }else if(stored(job.job_id).verified===false)return receipt(stored(job.job_id));
    return {...receipt(job),integrity};
  }
  // Only native Blender output, never an arbitrary path supplied by a plugin.
  // Rehash the exact bytes that will be handed to the downloader or importer.
  async function download(id,name){
    const job=stored(id);
    if(job.kind!=='blender'||job.source_job_id||job.status!=='succeeded'||!job.verified||
       !/^result\.(glb|blend|stl|ply|obj|fbx|dxf|bvh|chan|mdd|pc2)$/.test(name))
      throw problem('not_found','没有可下载的模型结果',404);
    const file=job.artifacts.find(item=>item.path===name);
    if(!file)throw problem('not_found','未找到该结果文件',404);
    const dir=path.join(repo.paths.out,id),target=path.join(dir,name);
    check((await fs.promises.lstat(dir)).isDirectory(),'输出目录不能重定向');
    const stat=await fs.promises.lstat(target);
    check(stat.isFile()&&stat.nlink===1&&stat.size===file.size&&stat.size<=256*1024**2,'产物无效');
    const bytes=await fs.promises.readFile(target);
    if(sha(bytes)!==file.sha256)throw problem('integrity_failed','产物摘要已变化',409);
    return bytes;
  }
  async function commitModel(id,signature,{job_id,project,if_revision,confirm}){
    if(!online||closing||!applyModel)throw problem('service_required','需要本机工作台服务',409);
    const source=stored(job_id);
    if(source.kind!=='blender'||source.project!==project||source.source_job_id||!source.verified)
      throw problem('permission_denied','只能应用基于原工程生成且验收通过的 Blender 模型',403);
    if(source.revision!==if_revision)throw problem('revision_mismatch','需要生成产物时的工程修订',409);
    if(!validHash(confirm)||!source.artifacts.some(a=>a.path==='result.glb'&&a.sha256===confirm))
      throw problem('confirmation_required','请先预览并确认结果 GLB 的完整 SHA-256',409);
    const guard=()=>{
      if(closing)throw problem('service_unavailable','服务正在停止',503);
      confirmSource(source);
      const doc=read(project);
      checkProject({project,if_revision},doc);
      validateReplacement(doc,source);
    };
    guard();
    if(!(await verify({job_id})).verified)throw problem('integrity_failed','结果回读校验未通过',409);
    const bytes=await download(job_id,'result.glb');
    guard();
    const job={job_id:id,signature,source_job_id:job_id,command:'job.apply',plugin:source.plugin,hash:source.hash,
      name:source.name,project,source_revision:if_revision,revision:if_revision,confirm,created_at:now(),
      status:'committing',project_changed:null,artifacts_published:false,verified:null,artifacts:[]};
    persist(job);
    try{
      const result=await applyModel({project,revision:if_revision,bytes,guard});
      job.project_changed=true;
      job.revision=result.revision;job.verified=job.revision===if_revision+1;
      job.status=job.verified?'succeeded':'verification_failed';
    }catch(error){
      job.error=errorInfo(error);
      job.status='failed';job.verified=false;
      // A communication failure after the host commit may leave its outcome
      // unknown. Do not promise a rollback or retry it automatically.
      try{if(read(project).revision===if_revision)job.project_changed=false;}catch{}
    }
    job.finished_at=now();persist(job);
    return job;
  }
  async function apply(req){
    validateProject(req);
    const {project,if_revision,confirm,job_id,key}=req,id=keyId(key);
    const signature=hashObject({action:'apply',project,if_revision,confirm,job_id});
    if(reserving.has(id))return replay(await reserving.get(id),{signature});
    const previous=repo.read('jobs',id);
    if(previous)return replay(previous,{signature});
    requireUnused(id);
    if(reserving.size>=jobLimit)throw problem('busy','提交队列已满',409);
    const pending=commitModel(id,signature,req);
    reserving.set(id,pending);
    try{return receipt(await pending);}finally{reserving.delete(id);}
  }
  function list({project,limit=50}){
    check(Number.isInteger(limit)&&limit>0&&limit<=500,'任务数量应为 1 至 500');
    const jobs=repo.records('jobs').map(id=>stored(id)).filter(job=>!project||job.project===project)
      .sort((a,b)=>b.created_at.localeCompare(a.created_at)).slice(0,limit).map(summary);
    return {jobs};
  }
  function revoke(plugin){
    for(const {job} of [...live.values(),...admitting.values()])if(job.plugin===plugin)cancel({job_id:job.job_id});
  }
  async function stop(){
    closing=true;
    for(const {job} of [...live.values(),...admitting.values()])cancel({job_id:job.job_id});
    await Promise.allSettled(reserving.values());
    await draining;
  }
  async function recover(){
    if(!online)return;
    for(const id of repo.records('jobs')){
      try{
        const j=stored(id);
        if(final.has(j.status))continue;
        const out=path.join(repo.paths.out,id);
        if(j.status==='publishing'&&fs.existsSync(out)&&fs.lstatSync(out).isDirectory()){
          j.integrity=await integrityOf(j);
          j.verified=Boolean(j.verified&&!j.integrity.error&&!j.integrity.mismatches.length);
          complete(j,out);
        }else{
          j.status='interrupted';j.finished_at=now();
          j.error={code:'service_restarted',message:'服务中断，任务未自动重放',retryable:false};
          j.artifacts=[];j.verified=null;
          persist(j);
        }
        const tmp=path.join(repo.paths.stage,id);
        if(fs.existsSync(tmp)&&fs.lstatSync(tmp).isDirectory())fs.rmSync(tmp,{recursive:true,force:true});
      }catch(e){console.error('plugin job recovery:',e.message);}
    }
  }
  return {plan,run,status,cancel,verify,apply,download,list,revoke,recover,stop};
}
