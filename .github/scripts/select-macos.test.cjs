const test=require('node:test');
const assert=require('node:assert/strict');
const select=require('./select-macos.cjs');

const arm='macos-15', intel='macos-15-intel';
const now=Date.parse('2026-12-27T01:30Z');
const ago=minutes=>new Date(now-minutes*60_000).toISOString();
const waiting={name:`verify (${arm})`,status:'queued',runner_id:0,steps:null};
const unavailable={...waiting,status:'completed',conclusion:'cancelled'};

function pick(history,inputs={}){
  const actions={
    async listWorkflowRuns(){
      return {data:{workflow_runs:history.map(({age=20,conclusion='failure'},id)=>
        ({id,created_at:ago(age),conclusion}))}};
    },
    async listJobsForWorkflowRun({run_id}){
      return {data:{jobs:[history[run_id].job]}};
    }
  };
  return select({now,context:{repo:{owner:'org',repo:'app'},payload:{inputs},runId:99},
    github:{rest:{actions}},core:{notice(){},warning:assert.fail}});
}

test('use Intel for a stalled queue or missing runner, including absent steps',async()=>{
  assert.equal(await pick([{job:waiting,age:9,conclusion:null}]),arm);
  assert.equal(await pick([{job:waiting,age:10,conclusion:null}]),intel);
  assert.equal(await pick([{job:{...waiting,created_at:ago(1)},age:20,conclusion:null}]),arm);
  assert.equal(await pick([{job:unavailable}]),intel);
  assert.equal(await pick([{job:{...unavailable,steps:[]}}]),intel);
});

test('do not turn test failures, user cancellation or expired history into a shortage',async()=>{
  assert.equal(await pick([{job:unavailable,conclusion:'cancelled'}]),arm);
  assert.equal(await pick([{job:{...unavailable,steps:[{name:'Build'}]}}]),arm);
  assert.equal(await pick([{job:unavailable,age:361}]),arm);
  assert.equal(await pick([{job:{...unavailable,runner_id:7,conclusion:'failure'}},{job:unavailable}]),arm);
});

test('Intel availability is independent and signed candidates always require ARM',async()=>{
  const backup={...unavailable,name:`verify (${intel})`};
  assert.equal(await pick([{job:{...backup,runner_id:3,conclusion:'success'}},{job:unavailable}]),intel);
  assert.equal(await pick([{job:backup},{job:unavailable}]),arm);
  assert.equal(await pick([], {macos_runner:intel}),intel);
  assert.equal(await pick([{job:unavailable}], {macos_runner:intel,prepare:'true'}),arm);
});
