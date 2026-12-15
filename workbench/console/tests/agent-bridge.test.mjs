import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAgentBridge} from '../agent-bridge.mjs';
import {createProjectEventBus} from '../agent-events.mjs';

test('bridge publishes executor requests and resolves by requestId', async () => {
  const bus = createProjectEventBus({project: 'p1'});
  const published = [];
  bus.subscribe(event => published.push(event));
  const bridge = createAgentBridge({timeoutMs: 1000});
  const promise = bridge.request('p1', bus, {tool: 'ui_query', arguments: {prefix: 'material.'}, taskId: 'task-1'});
  assert.equal(published.length, 1);
  assert.equal(published[0].type, 'executor.request');
  assert.equal(published[0].payload.tool, 'ui_query');
  assert.deepEqual(published[0].payload.arguments, {prefix: 'material.'});
  const requestId = published[0].payload.requestId;
  assert.equal(bridge.pendingFor('p1').length, 1);
  const resolved = bridge.resolve('p1', {requestId, result: {passed: true, controls: []}});
  assert.equal(resolved.ok, true);
  assert.deepEqual(await promise, {passed: true, controls: []});
  assert.equal(bridge.pendingFor('p1').length, 0);
  assert.throws(() => bridge.resolve('p1', {requestId, result: {}}), /执行请求已失效/);
  assert.throws(() => bridge.resolve('p1', {}), /缺少 requestId/);
});

test('bridge rejects requests without a connected panel, wrong project and aborts', async () => {
  const bus = createProjectEventBus({project: 'p1'});
  const bridge = createAgentBridge({timeoutMs: 60000});
  await assert.rejects(() => bridge.request('p1', bus, {tool: 'ui_query'}), /智能体面板未连接/);
  const unsubscribe = bus.subscribe(() => {});
  const controller = new AbortController();
  const promise = bridge.request('p1', bus, {tool: 'ui_run', signal: controller.signal});
  assert.equal(bridge.pendingFor('p1').length, 1);
  controller.abort(Error('已中止'));
  await assert.rejects(() => promise, /已中止/);
  assert.equal(bridge.pendingFor('p1').length, 0);
  const live = bridge.request('p1', bus, {tool: 'ui_query'});
  const requestId = bridge.pendingFor('p1')[0];
  assert.throws(() => bridge.resolve('p2', {requestId, result: {}}), error => error.status === 409);
  bridge.rejectProject('p1', Error('任务已结束'));
  await assert.rejects(() => live, /任务已结束/);
  unsubscribe.unsubscribe();
});

test('bridge times out and rejects all pending requests on shutdown', async () => {
  const bus = createProjectEventBus({project: 'p1'});
  const unsubscribe = bus.subscribe(() => {});
  const bridge = createAgentBridge({timeoutMs: 1000});
  const timed = bridge.request('p1', bus, {tool: 'ui_query', timeoutMs: 10});
  await assert.rejects(() => timed, /浏览器执行超时/);
  const pending = bridge.request('p1', bus, {tool: 'ui_run'});
  const bus2 = createProjectEventBus({project: 'p2'});
  const unsubscribe2 = bus2.subscribe(() => {});
  const other = bridge.request('p2', bus2, {tool: 'ui_query'});
  bridge.rejectAll(Error('工作台已关闭'));
  unsubscribe2.unsubscribe();
  await assert.rejects(() => pending, /工作台已关闭/);
  await assert.rejects(() => other, /工作台已关闭/);
  unsubscribe.unsubscribe();
});

test('only the initiating panel executes and cancellation cannot be replayed', async () => {
  const bus = createProjectEventBus({project: 'p1'});
  const owner = bus.subscribe(null, 'one'), other = bus.subscribe(null, 'two');
  const bridge = createAgentBridge();
  const controller = new AbortController();
  const reply = bridge.request('p1', bus, {tool: 'ui_run', panelId: 'one', signal: controller.signal});
  const requestId = owner.queue[0].payload.requestId;
  assert.throws(() => bridge.resolve('p1', {requestId, panelId: 'two'}), e => e.status === 409);
  controller.abort(Error('stop'));
  await assert.rejects(reply, /stop/);
  assert.deepEqual(owner.queue.map(e => e.type), ['executor.request', 'executor.cancel']);
  assert.equal(other.queue.length, 0);
  assert.deepEqual(bus.since(0), []);
  const next = bridge.request('p1', bus, {tool: 'ui_run', panelId: 'one'});
  owner.unsubscribe();
  await assert.rejects(next, /断开/);
  await assert.rejects(bridge.request('p1', bus, {tool: 'ui_run', panelId: 'one'}), /未连接/);
  assert.equal(other.queue.length, 0);
});
