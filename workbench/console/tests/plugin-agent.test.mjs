import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {zipSync,strToU8} from 'three/addons/libs/fflate.module.js';
import {registry} from '../plugins/registry.mjs';
import {createAgent} from '../plugins/agent/index.mjs';
import {fingerprint,parsePackage} from '../plugins/package.mjs';

const digest=fingerprint('demo-v1');
const hint='可以按需求通过网络搜索技能获取工作所需的插件。若需要下载插件，向用户提问获取批准';
const input={project:'p1',if_revision:8,value:'ocean'};
const meta={id:'studio',name:'Studio',version:'1.0.0',api:1,point:'texture.export',permissions:['download']};
const signalWhen=()=>Promise.withResolvers();

function fixture(t){
  const data=mkdtempSync(path.join(os.tmpdir(),'plugin-agent-'));
  const doc={id:'p1',revision:8};
  const test={data,doc,calls:0,source:'A',events:[]};
  const handler={
    command:'studio.export',description:'Write a proof',
    inputSchema:{type:'object',properties:{value:{type:'string'}}},
    validateInput:input=>input,
    plan:async()=>({summary:{count:1},binding:{ink:test.source}}),
    async run({output,signal,onProgress,input}){
      test.calls++;
      onProgress({phase:'export',completed:1,total:2});
      await test.work?.({output,signal});
      writeFileSync(path.join(output,'proof.txt'),input.value);
      return {files:['proof.txt'],swatch:input.value};
    }
  };
  const catalog={entries:[{meta,hash:digest,agent:async()=>handler}],unavailable:new Set()};
  const store=registry(data,catalog);
  const init=()=>createAgent({data,origin:'http://127.0.0.1:9999',store,read:()=>doc,
    notify:e=>test.events.push(e),projects:()=>[doc]});
  const a=init();
  t.after(async()=>{await a.stop();rmSync(data,{recursive:true,force:true,maxRetries:4});});
  const dispatch=body=>a.dispatch(body);
  const plan=(i=input,expected)=>dispatch({action:'plan',command:'studio.export',input:i,expected});
  const run=(p,key='example')=>dispatch({action:'run',plan_id:p.plan_id,key});
  const wait=async job=>{
    for(let n=0;n<250;n++){
      const now=await dispatch({action:'status',job_id:job.job_id});
      if(now.terminal)return now;
      await delay(10);
    }
    throw Error('job did not settle');
  };
  return Object.assign(test,{handler,a,store,init,dispatch,plan,run,wait});
}

test('the exact first-list notice survives ordinary UI refreshes, concurrent CLI calls and restarts',async t=>{
  const s=fixture(t);
  assert.ok(!s.store.list().hint);
  const list=await Promise.all([s.dispatch({action:'list'}),s.dispatch({action:'list'})]);
  assert.deepEqual(list.map(x=>x.hint).filter(Boolean),[hint]);
  assert.equal((await s.dispatch({action:'list',client:'second'})).hint,hint);
  assert.equal((await s.dispatch({action:'list',client:'second'})).hint,undefined);
  assert.equal(list[0].plugins[0].id,'studio');
  assert.equal(list[0].plugins[0].hash,digest);
  const info=await s.dispatch({action:'describe',id:'studio.export'});
  assert.equal(info.commands[0].id,'studio.export');
  assert.ok(info.commands[0].input_schema);
  await s.a.stop();
  const reopened=s.init();
  assert.equal((await reopened.dispatch({action:'list'})).hint,undefined);
  await reopened.stop();
});

test('project context reveals only usable slot names and revision without a model viewport',async t=>{
  const s=fixture(t);
  s.doc.source={material:'Paper',files:{filename:'private'}};
  s.doc.paint={textureSets:{Paper:{},Foil:{}},textureLayout:{Foil:{},Silk:{}}};
  const {context}=await s.dispatch({action:'context',project:s.doc.id});
  assert.deepEqual(context,{project:'p1',if_revision:8,slots:['Paper','Foil','Silk']});
  await assert.rejects(s.dispatch({action:'context',project:'../invalid'}),{code:'invalid_input'});
  await assert.rejects(s.dispatch({action:'context',project:'other'}),{code:'project_missing'});
});

test('ZIP IDs and fully qualified commands cannot shadow one another in either install order',async t=>{
  const s=fixture(t);
  const install=(id,op)=>s.dispatch({action:'install',zip:Buffer.from(zipSync({
    'plugin.json':strToU8(JSON.stringify({...meta,id,api:2,commands:[{id:op,description:'Export',
      inputSchema:{type:'object',properties:{},additionalProperties:false}}]})),
    'main.mjs':strToU8('async function run(){}')
  })).toString('base64')});
  await assert.rejects(install('studio.export','save'),{code:'conflict'});
  await install('demo.report','save');
  await assert.rejects(install('demo','report'),{code:'conflict'});
  await install('demo','render');
  await assert.rejects(install('demo.render','save'),{code:'conflict'});
  assert.equal((await s.dispatch({action:'describe',id:'demo.render'})).id,'demo');
  assert.equal((await s.dispatch({action:'describe',id:'demo.report'})).id,'demo.report');
  assert.equal((await s.dispatch({action:'describe',id:'demo.report.save'})).id,'demo.report');
});

test('run keys are atomic, durable and reject unrelated inputs; receipts distinguish published and verified',async t=>{
  const s=fixture(t);
  const p=await s.plan(input,{'proof.txt':fingerprint('ocean')});
  assert.equal(s.calls,0);
  assert.equal(p.status,'planned');
  const [a,b]=await Promise.all([s.run(p),s.run(p)]);
  assert.equal(a.job_id,b.job_id);
  const receipt=await s.wait(a);
  assert.equal(s.calls,1);
  assert.equal(receipt.status,'succeeded');
  assert.equal(receipt.project_changed,false);
  assert.equal(receipt.artifacts_published,true);
  assert.equal(receipt.verified,true);
  assert.equal(receipt.artifacts[0].sha256,fingerprint('ocean'));
  assert.equal(receipt.artifacts[0].path,'proof.txt');
  assert.equal(readFileSync(path.join(receipt.output_directory,'proof.txt'),'utf8'),'ocean');
  assert.deepEqual((await s.dispatch({action:'status',key:'example'})).job_id,a.job_id);
  assert.ok(s.events.some(x=>x.status==='running'&&x.revision===8));
  assert.ok(s.events.some(x=>x.status==='succeeded'&&x.revision===8));
  await assert.rejects(s.run(await s.plan({...input,value:'violet'})),{code:'key_conflict'});
  writeFileSync(path.join(receipt.output_directory,'proof.txt'),'different');
  const check=await s.dispatch({action:'verify',job_id:a.job_id});
  assert.equal(check.verified,false);
  assert.equal(check.status,'verification_failed');
  assert.equal((await s.dispatch({action:'status',job_id:a.job_id})).verified,false);
  assert.equal((await s.run(p)).verified,false);
  await s.a.stop();
  const next=s.init();
  assert.equal((await next.dispatch({action:'run',plan_id:p.plan_id,key:'example'})).job_id,a.job_id);
  assert.equal((await next.dispatch({action:'status',key:'example'})).verified,false);
  assert.equal(s.calls,1);
  await next.stop();
});

test('published output can fail postflight without being replayed',async t=>{
  const s=fixture(t);
  const p=await s.plan(input,{'proof.txt':fingerprint('another')});
  const job=await s.wait(await s.run(p));
  assert.equal(job.status,'verification_failed');
  assert.equal(job.verified,false);
  assert.equal(job.artifacts_published,true);
  assert.equal((await s.run(p)).job_id,job.job_id);
  assert.equal(s.calls,1);
});

test('a lost receipt with a published directory blocks re-entry before invoking the adapter',async t=>{
  const s=fixture(t),p=await s.plan();
  const first=await s.wait(await s.run(p,'missing-record'));
  rmSync(path.join(s.data,'plugin-agent-v1','jobs',first.job_id+'.json'));
  await assert.rejects(s.run(p,'missing-record'),{code:'orphaned_job'});
  assert.equal(s.calls,1);
  assert.equal(readFileSync(path.join(first.output_directory,'proof.txt'),'utf8'),'ocean');
});

test('a message is a successful response, not a published and verified empty folder',async t=>{
  const s=fixture(t);
  s.handler.run=async()=>({files:[],message:'done'});
  const first=await s.wait(await s.run(await s.plan(),'message'));
  assert.equal(first.status,'succeeded');
  assert.equal(first.verified,null);
  assert.equal(first.artifacts_published,false);
  assert.equal(first.output_directory,undefined);
  assert.equal(first.result.message,'done');
  assert.equal((await s.dispatch({action:'verify',job_id:first.job_id})).verified,null);
  const required=await s.plan(input,{'proof.txt':digest});
  const second=await s.wait(await s.run(required,'expected-file'));
  assert.equal(second.status,'verification_failed');
  assert.equal(second.verified,false);
  assert.equal(second.artifacts_published,false);
});

test('expiry rejects late submission but does not discard an accepted long job',async t=>{
  const s=fixture(t);
  const old=await s.plan(),now=Date.now(),clock=t.mock.method(Date,'now',()=>now+910000);
  await assert.rejects(s.run(old,'late'),{code:'plan_expired'});
  clock.mock.restore();
  const current=await s.plan();
  s.work=()=>{t.mock.method(Date,'now',()=>now+920000);};
  const job=await s.wait(await s.run(current,'long'));
  assert.equal(job.status,'succeeded');
  assert.equal(s.calls,1);
});

test('recovery checks bytes and preserves unknown commit outcomes without repeating work',async t=>{
  const s=fixture(t),plan=await s.plan();
  const good=await s.wait(await s.run(plan,'good')),bad=await s.wait(await s.run(plan,'bad'));
  const commit=await s.wait(await s.run(plan,'commit'));
  await s.a.stop();
  const root=path.join(s.data,'plugin-agent-v1','jobs');
  for(const job of [good,bad,commit]){
    const name=path.join(root,job.job_id+'.json');
    const j=JSON.parse(readFileSync(name));
    j.status=job===commit?'committing':'publishing';
    j.artifacts_published=false;
    if(job===commit){j.source_job_id=good.job_id;j.project_changed=null;}
    writeFileSync(name,JSON.stringify(j));
  }
  writeFileSync(path.join(bad.output_directory,'proof.txt'),'changed');
  const next=s.init();
  assert.equal((await next.dispatch({action:'status',key:'good'})).status,'succeeded');
  const corrupt=await next.dispatch({action:'status',key:'bad'});
  assert.equal(corrupt.status,'verification_failed');
  assert.equal(corrupt.artifacts_published,true);
  assert.equal(corrupt.verified,false);
  const unknown=await next.dispatch({action:'status',key:'commit'});
  assert.equal(unknown.status,'interrupted');
  assert.equal(unknown.project_changed,null);
  assert.equal(s.calls,3);
  await next.stop();
});

test('an optional trusted adapter is fingerprinted again before executing an existing plan',async t=>{
  const s=fixture(t);
  const p=await s.plan();
  s.store.get('studio').assertCurrent=()=>{throw Object.assign(Error('updated'),{code:'plugin_changed'});};
  await assert.rejects(s.run(p),{code:'plugin_changed'});
  assert.equal(s.calls,0);
});

test('plans bind plugin, project and external inputs before work and just before publication',async t=>{
  const s=fixture(t),p=await s.plan();
  s.doc.revision++;
  await assert.rejects(s.run(p),{code:'revision_mismatch'});
  s.doc.revision--;
  s.source='B';
  await assert.rejects(s.run(p),{code:'plan_changed'});
  s.source='A';
  s.store.change('studio','disable',digest);
  await assert.rejects(s.run(p),{code:'plugin_disabled'});
  s.store.change('studio','enable',digest);
  s.work=()=>{s.doc.revision++;};
  const job=await s.wait(await s.run(p,'stale'));
  assert.equal(job.status,'failed');
  assert.equal(job.error.code,'revision_mismatch');
  assert.equal(job.artifacts_published,false);
  assert.equal(job.output_directory,undefined);
});

test('cancel prevents publication, including queued work, and is idempotent',{timeout:8000},async t=>{
  const s=fixture(t);
  const started=signalWhen();
  s.work=async({signal})=>{started.resolve();await delay(3000,null,{signal});};
  const p=await s.plan(),first=await s.run(p);
  await started.promise;
  const next=await s.run(p,'second');
  await s.dispatch({action:'cancel',job_id:next.job_id});
  await s.dispatch({action:'cancel',job_id:first.job_id});
  for(const j of [next,first]){
    assert.equal((await s.wait(j)).status,'cancelled');
    assert.equal((await s.dispatch({action:'cancel',job_id:j.job_id})).artifacts_published,false);
  }
  assert.equal(s.calls,1);
});

test('the key remains queryable and cancellable during asynchronous admission',async t=>{
  const s=fixture(t),p=await s.plan(),start=signalWhen(),end=signalWhen();
  s.handler.plan=async()=>{start.resolve();await end.promise;return {binding:{ink:'A'}};};
  const job=s.run(p,'slow').catch(e=>e);
  await start.promise;
  const status=s.dispatch({action:'status',key:'slow'}).catch(e=>e);
  const cancel=s.dispatch({action:'cancel',key:'slow'}).catch(e=>e);
  await delay(5);end.resolve();
  assert.ok(['checking','cancelled'].includes((await status).status));
  assert.ok(['cancelling','cancelled'].includes((await cancel).status));
  const result=await job;
  assert.equal(result.status,'cancelled');
  assert.equal(s.calls,0);
});

test('receipts reject traversal, undeclared artefacts and a redirected output root',async t=>{
  const s=fixture(t);
  for(const job_id of ['../test','bad\\job','CON','__proto__']){
    await assert.rejects(s.dispatch({action:'status',job_id}),{code:'invalid_input'});
  }
  await assert.rejects(s.plan(input,{'../escape':digest}),{code:'invalid_input'});
  s.work=({output})=>writeFileSync(path.join(output,'not-in-manifest'),'hidden');
  const job=await s.wait(await s.run(await s.plan()));
  assert.equal(job.artifacts_published,false);
  assert.equal(job.status,'failed');
  const redirect=path.join(s.data,'redirect'),target=path.join(s.data,'target');
  mkdirSync(redirect);mkdirSync(target);
  symlinkSync(target,path.join(redirect,'plugin-agent-v1'),'junction');
  assert.throws(()=>createAgent({data:redirect,store:s.store}));
  assert.deepEqual(readdirSync(target),[]);
});

test('v2 command definitions are constrained and v1 packages keep their declared capabilities',async()=>{
  const cmd={id:'sample',description:'Sample',inputSchema:{type:'object',additionalProperties:false,properties:{n:{type:'integer',minimum:1,maximum:4}}}};
  const make=fields=>zipSync({'plugin.json':strToU8(JSON.stringify({...meta,api:2,commands:[cmd],...fields})),
    'main.mjs':strToU8('async function run(api){return {message:api.command}}')});
  assert.equal(parsePackage(make({})).meta.commands[0].id,'sample');
  for(const def of [{commands:[]},{api:1},{commands:[cmd,cmd]},{commands:[{...cmd,script:'foo'}]},
     {permissions:['shell']},{commands:[{...cmd,inputSchema:{type:'object',properties:{cmd:{type:'path'}}}}]},
     {id:'blender.rigify'},{commands:[{...cmd,id:'../escape'}]}]){
    assert.throws(()=>parsePackage(make(def)));
  }
});
