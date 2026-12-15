import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createAgentService} from '../agent-service.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'arachne-agent-http-'));
}

function mockResponse() {
  return {result: null, send(res, status, data) { res.result = {status, data}; }};
}

test('global config routes validate, mask and test providers through injected fetch', async () => {
  const dataDir = tempDir();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({url, init});
    return new Response(JSON.stringify({choices: [{finish_reason: 'stop', message: {content: 'pong'}}]}), {
      status: 200,
      headers: {'content-type': 'application/json'},
    });
  };
  const service = createAgentService({dataDir, env: {}, fetchImpl, workbench: {}});
  const res = mockResponse();
  const send = res.send;
  await service.handleGlobal({method: 'GET'}, res, new URL('http://127.0.0.1:8766/api/agent/config'), async () => ({}), send);
  assert.equal(res.result.status, 200);
  assert.equal(res.result.data.provider, 'demo');
  assert.equal(res.result.data.apiKeySet, false);

  const putRes = mockResponse();
  await service.handleGlobal({method: 'PUT'}, putRes, new URL('http://127.0.0.1:8766/api/agent/config'), async () => ({
    provider: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:9876/v1',
    model: 'fake-model',
    apiKey: 'sk-http-secret-123456',
    approvalMode: 'none',
  }), putRes.send);
  assert.equal(putRes.result.status, 200);
  assert.equal(putRes.result.data.model, 'fake-model');
  assert.equal(putRes.result.data.apiKeySet, true);
  assert.ok(!JSON.stringify(putRes.result.data).includes('sk-http-secret'));

  const testRes = mockResponse();
  await service.handleGlobal({method: 'POST'}, testRes, new URL('http://127.0.0.1:8766/api/agent/config/test'), async () => ({}), testRes.send);
  assert.equal(testRes.result.status, 200);
  assert.equal(testRes.result.data.ok, true);
  assert.equal(testRes.result.data.reply, 'pong');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:9876/v1/chat/completions');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-http-secret-123456');

  const notFound = mockResponse();
  await service.handleGlobal({method: 'GET'}, notFound, new URL('http://127.0.0.1:8766/api/agent/nope'), async () => ({}), notFound.send);
  assert.equal(notFound.result.status, 404);
  service.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('project routes expose state, tasks and approval endpoints with validation', async () => {
  const dataDir = tempDir();
  const workbench = {
    async getRevision() {
      return 3;
    },
    async getProject() {
      return {id: 'p1', name: 'Demo', revision: 3, workflowType: 'pbr_paint', paint: {layers: [], textureSets: {}, imageDocuments: {}}};
    },
    async getHistory() {
      return {revision: 3, undoCount: 2, redoCount: 0, undo: [], redo: []};
    },
  };
  const service = createAgentService({dataDir, env: {}, workbench});
  const send = (res, status, data) => {
    res.result = {status, data};
  };
  const stateRes = mockResponse();
  await service.handleProject({method: 'GET'}, stateRes, 'p1', ['state'], new URL('http://127.0.0.1:8766/api/projects/p1/agent/state'), async () => ({}), send);
  assert.equal(stateRes.result.status, 200);
  assert.deepEqual(Object.keys(stateRes.result.data).sort(), ['approvals', 'config', 'events', 'task', 'tasks']);
  assert.equal(stateRes.result.data.config.apiKeySet, false);

  const tasksRes = mockResponse();
  await service.handleProject({method: 'GET'}, tasksRes, 'p1', ['tasks'], new URL('http://127.0.0.1:8766/api/projects/p1/agent/tasks'), async () => ({}), send);
  assert.deepEqual(tasksRes.result.data, {tasks: []});

  const approvalsRes = mockResponse();
  await service.handleProject({method: 'GET'}, approvalsRes, 'p1', ['approvals'], new URL('http://127.0.0.1:8766/api/projects/p1/agent/approvals'), async () => ({}), send);
  assert.deepEqual(approvalsRes.result.data, {approvals: []});

  await assert.rejects(
    () => service.handleProject({method: 'POST'}, mockResponse(), 'p1', ['approve'], new URL('http://127.0.0.1:8766/api/projects/p1/agent/approve'), async () => ({approvalId: 'missing'}), send),
    error => error.status === 404,
  );
  await assert.rejects(
    () => service.handleProject({method: 'GET'}, mockResponse(), '../bad', ['state'], new URL('http://127.0.0.1:8766/api/projects/../bad/agent/state'), async () => ({}), send),
    error => error.status === 400,
  );
  await assert.rejects(
    () => service.handleProject({method: 'POST'}, mockResponse(), 'p1', ['rollback'], new URL('http://127.0.0.1:8766/api/projects/p1/agent/rollback'), async () => ({}), send),
    error => error.status === 404,
  );
  service.shutdown();
  fs.rmSync(dataDir, {recursive: true, force: true});
});
