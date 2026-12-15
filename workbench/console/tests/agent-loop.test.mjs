import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAgentService} from '../agent-service.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'arachne-agent-loop-'));
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return {promise, resolve, reject};
}

function fakeWorkbench({failMutation = false} = {}) {
  let revision = 5;
  const calls = [];
  const project = {
    id: 'p1',
    name: 'Demo',
    revision,
    workflowType: 'pbr_paint',
    source: {format: 'glb', material: 'Shell'},
    paint: {
      layers: [{id: 'l1'}],
      base: {color: '#111111', metallic: 0.1, roughness: 0.6},
      textureSets: {},
      imageDocuments: {},
    },
  };
  const workbench = {
    calls,
    project,
    get revision() {
      return revision;
    },
    set revision(value) {
      revision = value;
      project.revision = value;
    },
    async getProject() {
      return structuredClone(project);
    },
    async getRevision() {
      calls.push({method: 'getRevision', revision});
      return revision;
    },
    async getHistory() {
      return {revision, undoCount: Math.max(0, revision - 1), redoCount: 0, undo: [], redo: []};
    },
    async undo(id, expected, steps) {
      calls.push({method: 'undo', id, expected, steps});
      assert.equal(expected, revision);
      const previous = revision;
      revision += 1;
      project.revision = revision;
      return {previousRevision: previous, revision};
    },
    async materialCommand(id, request) {
      calls.push({method: 'materialCommand', id, request});
      if (request.action === 'inspect') return {project: id, revision, slots: []};
      if (failMutation) throw Object.assign(Error('工程修订已变化'), {status: 409, details: {currentRevision: revision}});
      revision += 1;
      project.revision = revision;
      return {
        project: id,
        revision,
        changed: true,
        changes: [{field: 'values.color', before: '#111111', after: request.color ?? '#111111'}],
        verification: {maskUnchanged: true},
      };
    },
    async commands(id, rev, operations) {
      calls.push({method: 'commands', id, revision: rev, operations});
      assert.equal(rev, revision);
      revision += 1;
      project.revision = revision;
      return {revision, createdLayers: []};
    },
    async partEdit() {
      throw Error('not used');
    },
    async text() {
      throw Error('not used');
    },
    async listJobs() {
      return [];
    },
    async getJob() {
      throw Error('not used');
    },
    async preview() {
      throw Error('not used');
    },
  };
  return workbench;
}

function scripted(step) {
  const state = {calls: [], step};
  const providerFactory = () => ({
    async chat(messages, options = {}) {
      const index = state.calls.length;
      state.calls.push({messages: structuredClone(messages), tools: options.tools, signal: options.signal});
      const next = state.step[index];
      if (!next) return {content: '完成', toolCalls: [], usage: {promptTokens: 1, completionTokens: 1, totalTokens: 2}, finishReason: 'stop'};
      return typeof next === 'function' ? next(messages, options) : next;
    },
  });
  return {state, providerFactory};
}

function toolCall(name, args, id = 'call_1') {
  return {
    content: '',
    toolCalls: [{id, name, arguments: args}],
    usage: {promptTokens: 10, completionTokens: 5, totalTokens: 15},
    finishReason: 'tool_calls',
  };
}

function finalText(text) {
  return {
    content: text,
    toolCalls: [],
    usage: {promptTokens: 4, completionTokens: 2, totalTokens: 6},
    finishReason: 'stop',
  };
}

async function waitFor(fn, timeout = 3000) {
  const started = Date.now();
  while (true) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeout) throw Error('等待条件超时');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

function createService(workbench, state, dataDir, extra = {}) {
  return createAgentService({
    dataDir,
    env: {},
    workbench,
    providerFactory: state.providerFactory,
    ...extra,
  });
}

test('tool loop runs an approved mutation and streams task/tool events', async () => {
  const dataDir = tempDir();
  const workbench = fakeWorkbench();
  const {state, providerFactory} = scripted([
    toolCall('material_set', {slot: 'Shell', color: '#824c32'}, 'call_1'),
    finalText('已改成赭色，修订 r6。'),
  ]);
  const service = createService(workbench, state, dataDir, {providerFactory});
  const events = [];
  service.events.bus('p1').subscribe(event => events.push(event));

  const reply = await service.chat('p1', {message: '把外壳改成赭色', refs: {workspace: 'material', layerId: 'l1'}});
  assert.equal(reply.ok, true);
  assert.ok(reply.taskId.startsWith('task-'));
  await waitFor(() => events.find(event => event.type === 'approval.requested'));
  const approval = events.find(event => event.type === 'approval.requested');
  assert.equal(approval.payload.tool, 'material_set');
  assert.equal(approval.payload.risk, 'mutate');
  assert.equal(approval.payload.arguments.color, '#824c32');
  assert.equal(service.approvals('p1').length, 1);
  assert.equal(service.statePayload('p1').task.status, 'waiting_approval');

  const approved = service.approve('p1', approval.payload.approvalId);
  assert.equal(approved.ok, true);
  await waitFor(() => events.find(event => event.type === 'task.finished'));
  assert.equal(events.find(event => event.type === 'task.finished').payload.status, 'done');

  const stateNow = service.statePayload('p1');
  assert.equal(stateNow.task.status, 'done');
  assert.equal(stateNow.task.step, 2);
  assert.deepEqual(stateNow.task.tokens, {promptTokens: 14, completionTokens: 7, totalTokens: 21});
  assert.equal(stateNow.task.checkpoint.revision, 5);
  assert.equal(stateNow.task.mutationSteps, 1);
  assert.equal(workbench.calls.filter(call => call.method === 'materialCommand' && call.request.action === 'set').length, 1);
  const types = events.map(event => event.type);
  for (const type of ['task.created', 'task.checkpoint', 'chat.message', 'tool.started', 'tool.finished', 'approval.requested', 'approval.resolved', 'task.stage', 'task.finished']) {
    assert.ok(types.includes(type), 'missing event ' + type);
  }
  const toolFinished = events.find(event => event.type === 'tool.finished');
  assert.equal(toolFinished.payload.ok, true);
  assert.equal(toolFinished.payload.tool, 'material_set');
  assert.ok(toolFinished.payload.content.includes('changes'));
  assert.equal(state.calls.length, 2);
  const secondCall = state.calls[1].messages;
  const toolMessage = secondCall.find(message => message.role === 'tool');
  assert.equal(toolMessage.tool_call_id, 'call_1');
  assert.ok(toolMessage.content.includes('values.color'));
  assert.equal(secondCall[0].role, 'system');
  assert.ok(secondCall[1].content.includes('把外壳改成赭色'));
  assert.ok(secondCall[1].content.includes('workspace'));
  service.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('rejected approval becomes a tool error without executing the mutation', async () => {
  const dataDir = tempDir();
  const workbench = fakeWorkbench();
  const {state, providerFactory} = scripted([
    toolCall('material_set', {slot: 'Shell', color: '#824c32'}, 'call_r'),
    finalText('好的，不修改。'),
  ]);
  const service = createService(workbench, state, dataDir, {providerFactory});
  const events = [];
  service.events.bus('p1').subscribe(event => events.push(event));
  await service.chat('p1', {message: '改色'});
  await waitFor(() => events.find(event => event.type === 'approval.requested'));
  service.reject('p1', events.find(event => event.type === 'approval.requested').payload.approvalId, '先不要改');
  await waitFor(() => events.find(event => event.type === 'task.finished'));
  assert.equal(events.find(event => event.type === 'task.finished').payload.status, 'done');
  assert.equal(workbench.calls.some(call => call.method === 'materialCommand'), false);
  const rejectedTool = events.find(event => event.type === 'tool.finished');
  assert.equal(rejectedTool.payload.ok, false);
  assert.equal(rejectedTool.payload.rejected, true);
  assert.match(rejectedTool.payload.error, /先不要改/);
  const toolMessage = state.calls[1].messages.find(message => message.role === 'tool');
  assert.match(toolMessage.content, /用户拒绝了工具调用/);
  assert.equal(service.approvals('p1').length, 0);
  service.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('approvalMode all gates read-only tools and approvalMode none runs without approval', async () => {
  const dataDir = tempDir();
  const workbench = fakeWorkbench();
  let {state, providerFactory} = scripted([toolCall('project_status', {}, 'call_s'), finalText('看到了')]);
  let service = createService(workbench, state, dataDir, {providerFactory});
  service.configStore.save({approvalMode: 'all'});
  const events = [];
  service.events.bus('p1').subscribe(event => events.push(event));
  await service.chat('p1', {message: '看看状态'});
  await waitFor(() => events.find(event => event.type === 'approval.requested'));
  assert.equal(events.find(event => event.type === 'approval.requested').payload.risk, 'read');
  service.approve('p1', events.find(event => event.type === 'approval.requested').payload.approvalId);
  await waitFor(() => events.find(event => event.type === 'task.finished'));
  assert.equal(events.find(event => event.type === 'task.finished').payload.status, 'done');
  service.shutdown();

  const workbench2 = fakeWorkbench();
  ({state, providerFactory} = scripted([toolCall('material_set', {color: '#000000'}, 'call_n'), finalText('done')]));
  service = createService(workbench2, state, dataDir, {providerFactory});
  service.configStore.save({approvalMode: 'none'});
  const events2 = [];
  service.events.bus('p1').subscribe(event => events2.push(event));
  await service.chat('p1', {message: '直接改'});
  await waitFor(() => events2.find(event => event.type === 'task.finished'));
  assert.equal(events2.find(event => event.type === 'task.finished').payload.status, 'done');
  assert.equal(events2.some(event => event.type === 'approval.requested'), false);
  assert.equal(workbench2.revision, 6);
  service.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('pause, resume and steering are handled at step boundaries', async () => {
  const dataDir = tempDir();
  const workbench = fakeWorkbench();
  const gate = deferred();
  let providerCalls = 0;
  const providerFactory = () => ({
    async chat(messages) {
      providerCalls++;
      if (providerCalls === 1) {
        await gate.promise;
        return toolCall('project_status', {}, 'call_gate');
      }
      return finalText('收到补充指令并完成。');
    },
  });
  const service = createAgentService({dataDir, env: {}, workbench, providerFactory});
  const events = [];
  service.events.bus('p1').subscribe(event => events.push(event));

  const first = await service.chat('p1', {message: '先看状态'});
  await waitFor(() => providerCalls === 1);
  const paused = service.pause('p1');
  assert.equal(paused.ok, true);
  assert.equal(service.statePayload('p1').task.status, 'paused');

  const steering = await service.chat('p1', {message: '顺便看看图层'});
  assert.equal(steering.steering, true);
  assert.equal(steering.taskId, first.taskId);
  const steeringEvent = events.find(event => event.type === 'chat.message' && event.payload.steering);
  assert.equal(steeringEvent.payload.content, '顺便看看图层');

  gate.resolve();
  await new Promise(resolve => setTimeout(resolve, 30));
  // Still paused at the step boundary: provider must not be called again yet.
  assert.equal(providerCalls, 1);
  const resumed = service.resume('p1');
  assert.equal(resumed.ok, true);
  await waitFor(() => events.find(event => event.type === 'task.finished'));
  assert.equal(events.find(event => event.type === 'task.finished').payload.status, 'done');
  assert.equal(providerCalls, 2);
  const done = service.statePayload('p1').task;
  assert.equal(done.status, 'done');
  service.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('cancel aborts an in-flight provider call and finishes as cancelled', async () => {
  const dataDir = tempDir();
  const workbench = fakeWorkbench();
  let started = false;
  const providerFactory = () => ({
    async chat(_messages, options = {}) {
      started = true;
      await new Promise((resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal.reason || new DOMException('aborted', 'AbortError')), {once: true});
      });
    },
  });
  const service = createAgentService({dataDir, env: {}, workbench, providerFactory});
  const events = [];
  service.events.bus('p1').subscribe(event => events.push(event));
  await service.chat('p1', {message: '慢任务'});
  await waitFor(() => started);
  const cancelled = service.cancel('p1');
  assert.equal(cancelled.ok, true);
  await waitFor(() => events.find(event => event.type === 'task.cancelled'));
  const task = service.statePayload('p1').task;
  assert.equal(task.status, 'cancelled');
  assert.equal(task.error, '任务已取消');
  assert.equal(service.statePayload('p1').task.status, 'cancelled');
  service.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('rollback undoes exactly the task mutations and refuses divergent edits', async () => {
  const dataDir = tempDir();
  const workbench = fakeWorkbench();
  const {state, providerFactory} = scripted([
    toolCall('material_set', {slot: 'Shell', color: '#222222'}, 'call_a'),
    toolCall('material_set', {slot: 'Shell', roughness: 0.2}, 'call_b'),
    finalText('改了两处'),
  ]);
  const service = createService(workbench, state, dataDir, {providerFactory});
  service.configStore.save({approvalMode: 'none'});
  const events = [];
  service.events.bus('p1').subscribe(event => events.push(event));
  const reply = await service.chat('p1', {message: '改两处'});
  await waitFor(() => events.find(event => event.type === 'task.finished'));
  assert.equal(events.find(event => event.type === 'task.finished').payload.status, 'done');
  assert.equal(workbench.revision, 7);
  const doneTask = service.tasks('p1').find(task => task.id === reply.taskId);
  assert.equal(doneTask.mutationSteps, 2);

  const rollback = await service.rollbackTask('p1', reply.taskId);
  assert.equal(rollback.ok, true);
  assert.equal(rollback.undoneSteps, 2);
  assert.equal(rollback.previousRevision, 7);
  assert.equal(rollback.checkpointRevision, 5);
  const undoCall = workbench.calls.find(call => call.method === 'undo');
  assert.deepEqual({id: undoCall.id, expected: undoCall.expected, steps: undoCall.steps}, {id: 'p1', expected: 7, steps: 2});
  assert.equal(workbench.revision, 8);
  const rolledEvent = events.find(event => event.type === 'task.rolled_back');
  assert.equal(rolledEvent.payload.ok, true);
  assert.equal(rolledEvent.payload.undoneSteps, 2);

  // A second task that changes the project then faces external edits must refuse rollback.
  const second = scripted([toolCall('material_set', {slot: 'Shell', color: '#333333'}, 'call_c'), finalText('done')]);
  const service2 = createService(workbench, second.state, dataDir, {providerFactory: second.providerFactory});
  service2.configStore.save({approvalMode: 'none'});
  const events2 = [];
  service2.events.bus('p1').subscribe(event => events2.push(event));
  const reply2 = await service2.chat('p1', {message: '再改一次'});
  await waitFor(() => events2.find(event => event.type === 'task.finished'));
  assert.equal(workbench.revision, 9);
  workbench.revision = 10; // simulate a user edit after the task
  await assert.rejects(() => service2.rollbackTask('p1', reply2.taskId), error => error.status === 409 && /其他修改/.test(error.message));
  assert.equal(workbench.calls.filter(call => call.method === 'undo').length, 1);
  service.shutdown();
  service2.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('autoRollback restores the checkpoint when a task fails', async () => {
  const dataDir = tempDir();
  const workbench = fakeWorkbench();
  let calls = 0;
  const providerFactory = () => ({
    async chat() {
      calls++;
      if (calls === 1) return toolCall('material_set', {slot: 'Shell', color: '#444444'}, 'call_auto');
      throw Error('模型服务异常');
    },
  });
  const service = createAgentService({dataDir, env: {}, workbench, providerFactory});
  service.configStore.save({approvalMode: 'none', autoRollback: true});
  const events = [];
  service.events.bus('p1').subscribe(event => events.push(event));
  await service.chat('p1', {message: '会失败的任务'});
  await waitFor(() => events.find(event => event.type === 'task.failed'));
  await waitFor(() => events.find(event => event.type === 'task.rolled_back'));
  assert.equal(events.find(event => event.type === 'task.failed').payload.error, '模型服务异常');
  const rolled = events.find(event => event.type === 'task.rolled_back').payload;
  assert.equal(rolled.ok, true);
  assert.equal(rolled.undoneSteps, 1);
  assert.equal(workbench.calls.some(call => call.method === 'undo' && call.steps === 1), true);
  service.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('task history and state are rebuilt from persisted events after restart', async () => {
  const dataDir = tempDir();
  const workbench = fakeWorkbench();
  const {state, providerFactory} = scripted([toolCall('project_status', {}, 'call_p'), finalText('第一轮完成')]);
  let service = createService(workbench, state, dataDir, {providerFactory});
  service.configStore.save({approvalMode: 'none'});
  const events = [];
  service.events.bus('p1').subscribe(event => events.push(event));
  const reply = await service.chat('p1', {message: '第一轮'});
  await waitFor(() => events.find(event => event.type === 'task.finished'));
  service.shutdown();

  const service2 = createAgentService({dataDir, env: {}, workbench, providerFactory});
  const tasks = service2.tasks('p1');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, reply.taskId);
  assert.equal(tasks[0].status, 'done');
  assert.equal(tasks[0].goal, '第一轮');
  assert.equal(tasks[0].messages.length, 2);
  assert.equal(tasks[0].messages[0].role, 'user');
  assert.equal(tasks[0].messages[1].role, 'assistant');
  assert.equal(tasks[0].messages[1].content, '第一轮完成');
  assert.equal(tasks[0].checkpoint.revision, 5);
  const payload = service2.statePayload('p1');
  assert.equal(payload.task.id, reply.taskId);
  assert.ok(payload.events.some(event => event.type === 'tool.finished'));
  service2.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('SSE route replays Last-Event-ID history and streams live events', async () => {
  const dataDir = tempDir();
  const workbench = fakeWorkbench();
  const service = createAgentService({dataDir, env: {}, workbench});
  const bus = service.events.bus('p1');
  bus.publish('task.created', {taskId: 'task-1', payload: {goal: 'x'}});
  bus.publish('task.stage', {taskId: 'task-1', payload: {status: 'executing', stage: 'model'}});

  const writes = [];
  const listeners = new Map();
  const res = {
    destroyed: false,
    writableEnded: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    write(chunk) {
      writes.push(chunk);
    },
    end() {
      this.writableEnded = true;
    },
    once(event, handler) {
      listeners.set(event, handler);
    },
  };
  const req = {method: 'GET', headers: {'last-event-id': '1'}};
  const send = () => {
    throw Error('should not send JSON for SSE');
  };
  await service.handleProject(req, res, 'p1', ['events'], new URL('http://127.0.0.1/p1'), async () => ({}), send);
  assert.equal(res.status, 200);
  assert.match(res.headers['Content-Type'], /text\/event-stream/);
  const replay = writes.join('');
  assert.ok(replay.includes('id: 2\nevent: task.stage\ndata: '));
  assert.ok(!replay.includes('id: 1\nevent: task.created'));
  bus.publish('task.finished', {taskId: 'task-1', payload: {status: 'done', step: 1}});
  assert.ok(writes.join('').includes('event: task.finished'));
  listeners.get('close')?.();
  service.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});

async function startWrite(t, workbench, approvalMode = 'none') {
  const dataDir = tempDir();
  const {state, providerFactory} = scripted([
    toolCall('material_set', {slot: 'Shell', color: '#222222'}), finalText('done'),
  ]);
  const service = createService(workbench, state, dataDir, {providerFactory});
  t.after(() => { service.shutdown(); fs.rmSync(dataDir, {recursive: true, force: true}); });
  service.configStore.save({approvalMode});
  const {taskId} = await service.chat('p1', {message: 'test'});
  const done = () => waitFor(() => service.tasks('p1').at(-1)?.status === 'done');
  return {service, taskId, done, dataDir};
}

test('failed write cannot claim or undo a simultaneous manual edit', async t => {
  const wb = fakeWorkbench({failMutation: true});
  const entered = deferred(), release = deferred(), request = wb.materialCommand;
  wb.materialCommand = async (...args) => {
    entered.resolve();
    await release.promise;
    return request(...args);
  };
  const {service, taskId, done} = await startWrite(t, wb);
  await entered.promise;
  wb.revision++;
  release.resolve();
  await done();
  await assert.rejects(service.rollbackTask('p1', taskId), error => error.status === 409);
  assert.equal(wb.calls.some(call => call.method === 'undo'), false);
});

test('a completed write can be rolled back after restart', async t => {
  const wb = fakeWorkbench();
  const {service, done, taskId, dataDir} = await startWrite(t, wb);
  await done();
  service.shutdown();
  const fresh = createService(wb, {}, dataDir);
  assert.equal((await fresh.rollbackTask('p1', taskId)).undoneSteps, 1);
  fresh.shutdown();
});

test('manual changes invalidate a pending approval before dispatch', async t => {
  const wb = fakeWorkbench();
  const {service, done} = await startWrite(t, wb, 'mutations');
  const pending = await waitFor(() => service.approvals('p1')[0]);
  assert.equal(pending.revision, 5);
  wb.revision++;
  service.approve('p1', pending.approvalId);
  await done();
  assert.equal(wb.calls.some(c => c.method === 'materialCommand'), false);
  const event = service.events.bus('p1').recent().find(e => e.type === 'tool.finished');
  assert.match(event.payload.error, /重新确认/);
});
