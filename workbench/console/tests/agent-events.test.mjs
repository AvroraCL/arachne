import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAgentEvents, createProjectEventBus, formatSse} from '../agent-events.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'arachne-agent-events-'));
}

test('event bus assigns monotonic seq and replays from history', () => {
  const bus = createProjectEventBus({project: 'p1'});
  const received = [];
  const subscription = bus.subscribe(event => received.push(event));
  const a = bus.publish('task.created', {taskId: 'task-1', payload: {goal: 'hi'}});
  const b = bus.publish('tool.started', {taskId: 'task-1', payload: {tool: 'project_status'}});
  assert.equal(a.seq, 1);
  assert.equal(b.seq, 2);
  assert.equal(b.project, 'p1');
  assert.equal(received.length, 2);
  assert.deepEqual(bus.since(1).map(event => event.seq), [2]);
  assert.deepEqual(bus.since(0).map(event => event.seq), [1, 2]);
  assert.deepEqual(bus.since(null), []);
  assert.equal(bus.lastSeq, 2);
  subscription.unsubscribe();
  bus.publish('task.finished', {taskId: 'task-1'});
  assert.equal(received.length, 2);
  assert.match(formatSse(bus.since(2)[0]), /^id: 3\nevent: task.finished\ndata: \{/);
});

test('JSONL persistence survives reload and ignores torn lines', () => {
  const dataDir = tempDir();
  const events = createAgentEvents({dataDir});
  const bus = events.bus('proj-a');
  bus.publish('task.created', {taskId: 'task-9', payload: {goal: 'x'}});
  bus.publish('assistant.delta', {taskId: 'task-9', payload: {text: '你'}});
  bus.publish('assistant.delta', {taskId: 'task-9', payload: {text: '好'}});
  events.close();
  const file = path.join(dataDir, 'agent', 'projects', 'proj-a.jsonl');
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 3);
  fs.appendFileSync(file, '{"broken":');
  const reopened = createAgentEvents({dataDir});
  const restored = reopened.bus('proj-a');
  assert.equal(restored.lastSeq, 3);
  assert.deepEqual(restored.since(1).map(event => event.payload.text ?? event.type), ['你', '好']);
  assert.deepEqual(restored.since(0).map(event => event.seq), [1, 2, 3]);
  reopened.close();
  assert.throws(() => reopened.bus('../bad'), /工程 ID 无效/);
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('slow subscribers drop oldest queued events instead of blocking publishing', () => {
  const bus = createProjectEventBus({historySize: 4});
  const subscription = bus.subscribe();
  for (let index = 0; index < 8; index++) bus.publish('assistant.delta', {payload: {text: String(index)}});
  assert.equal(subscription.queue.length, 8);
  assert.deepEqual(subscription.queue.map(event => event.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(bus.since(0).map(event => event.seq), [5, 6, 7, 8]);
  assert.deepEqual(subscription.drain().map(event => event.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(subscription.drain().length, 0);
  subscription.unsubscribe();
});
