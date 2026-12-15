import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAgentTools,classifyCli} from '../agent-tools.mjs';
import {builtinAgentPlugins} from '../plugins/agent/builtin.mjs';

test('the embedded agent is scoped to the approved project and cannot smuggle management commands',async()=>{
  const calls=[],ctx={projectId:'p1',taskId:'t1',expectedRevision:17,signal:new AbortController().signal};
  const pluginTools=builtinAgentPlugins(async req=>{
    calls.push(req);
    if(req.action==='news')return {};
    if(req.action==='plan')return {passed:true,plan_id:'a'.repeat(64)};
    if(req.action==='run')return {passed:true,terminal:true,job_id:'b'.repeat(64)};
    if(req.action==='verify')return {passed:true,terminal:true,verified:true,project:'p1',artifacts:[]};
    if(req.action==='status')return {project:'p2'};
    throw Error('unexpected dispatch');
  });
  const tools=createAgentTools({workbench:{},bridge:{},pluginTools});
  assert.equal(tools.risk('plugin_find'),'read');
  assert.equal(tools.risk('plugin_execute'),'mutate');
  assert.equal(tools.risk('plugin_info',{action:'usage',id:'blender.demo'}),'mutate');
  assert.throws(()=>classifyCli(['plugin','install','foreign.zip']));
  const run={command:'studio.test',input:{params:{count:1}},key:'abc'};
  for(const input of [{project:'p2'},{if_revision:99}]){
    const outcome=await tools.execute('plugin_execute',{...run,input},ctx);
    assert.equal(outcome.ok,false);
  }
  assert.equal((await tools.execute('plugin_info',{action:'enable',id:'demo'},ctx)).ok,false);
  assert.equal(calls.length,0);
  const success=await tools.execute('plugin_execute',run,ctx);
  assert.equal(success.ok,true);
  assert.deepEqual(calls.map(c=>c.action),['plan','run','verify']);
  assert.equal(calls[0].input.project,ctx.projectId);
  assert.equal(calls[0].input.if_revision,ctx.expectedRevision);
  assert.equal((await tools.execute('plugin_job',{action:'cancel',job_id:'c'.repeat(64)},ctx)).ok,false);
  assert.equal(calls.at(-1).action,'status');
});
