import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DEFAULT_CONFIG, applyEnvironment, createAgentConfigStore, maskApiKey, normalizeConfig, publicConfig} from '../agent-config.mjs';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'arachne-agent-config-'));
}

test('defaults and validation', () => {
  const config = normalizeConfig({});
  assert.equal(config.provider, 'demo');
  assert.equal(config.approvalMode, 'mutations');
  assert.equal(config.maxSteps, 24);
  assert.equal(config.apiKey, '');
  assert.throws(() => normalizeConfig({provider: 'other'}), /不支持的智能体提供者/);
  assert.throws(() => normalizeConfig({approvalMode: 'sometimes'}), /审批模式无效/);
  assert.throws(() => normalizeConfig({maxSteps: 0}), /maxSteps/);
  assert.throws(() => normalizeConfig({temperature: 3}), /temperature/);
  assert.throws(() => normalizeConfig({autoCheckpoint: 'yes'}), /autoCheckpoint/);
  const partial = normalizeConfig({model: 'm'}, {base: {...DEFAULT_CONFIG, temperature: 0.7}, partial: true});
  assert.equal(partial.model, 'm');
  assert.equal(partial.temperature, 0.7);
});

test('API key is always masked and never returned in public views', () => {
  assert.equal(maskApiKey(''), '');
  assert.equal(maskApiKey('short'), '••••••');
  assert.equal(maskApiKey('sk-1234567890abcdef'), 'sk-…cdef');
  const view = publicConfig({...DEFAULT_CONFIG, apiKey: 'sk-1234567890abcdef'});
  assert.equal(view.apiKey, undefined);
  assert.equal(view.apiKeySet, true);
  assert.equal(view.apiKeyMask, 'sk-…cdef');
  assert.ok(!JSON.stringify(view).includes('1234567890'));
});

test('store persists, masks and clears the API key', async () => {
  const dataDir = tempDir();
  const store = createAgentConfigStore({dataDir, env: {}, fetchImpl: null});
  assert.equal(store.publicView().apiKeySet, false);
  const saved = store.save({provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:9999/v1', model: 'demo-model', apiKey: 'sk-secret-12345678'});
  assert.equal(saved.provider, 'openai-compatible');
  assert.equal(saved.apiKeySet, true);
  assert.equal(saved.apiKeyMask, 'sk-…5678');
  assert.ok(!JSON.stringify(saved).includes('sk-secret'));
  const onDisk = JSON.parse(fs.readFileSync(store.file, 'utf8'));
  assert.equal(onDisk.apiKey, 'sk-secret-12345678');
  const loaded = store.load();
  assert.equal(loaded.model, 'demo-model');
  assert.equal(loaded.apiKey, 'sk-secret-12345678');
  const changed = {baseUrl: 'http://127.0.0.1:9988/v1'};
  assert.throws(() => store.save(changed), /原密钥/);
  await assert.rejects(store.test(changed), /原密钥/);
  // Sending the mask placeholder back keeps the stored key.
  const kept = store.save({model: 'demo-model-2', apiKey: '********'});
  assert.equal(kept.apiKeySet, true);
  assert.equal(store.load().apiKey, 'sk-secret-12345678');
  const cleared = store.save({clearApiKey: true});
  assert.equal(cleared.apiKeySet, false);
  assert.equal(store.load().apiKey, '');
  assert.throws(() => store.save({provider: 'nope'}), /不支持的智能体提供者/);
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('environment overrides apply on top of stored configuration', () => {
  const dataDir = tempDir();
  const env = {
    ARACHNE_AGENT_PROVIDER: 'openai-compatible',
    ARACHNE_LLM_BASE_URL: 'http://127.0.0.1:9876/v1',
    ARACHNE_LLM_MODEL: 'env-model',
    ARACHNE_LLM_API_KEY: 'sk-env-1234567890',
    ARACHNE_AGENT_APPROVAL_MODE: 'all',
    ARACHNE_AGENT_MAX_STEPS: '7',
    ARACHNE_AGENT_AUTO_CHECKPOINT: 'false',
  };
  const store = createAgentConfigStore({dataDir, env, fetchImpl: null});
  const resolved = store.load();
  assert.equal(resolved.provider, 'openai-compatible');
  assert.equal(resolved.baseUrl, 'http://127.0.0.1:9876/v1');
  assert.equal(resolved.model, 'env-model');
  assert.equal(resolved.apiKey, 'sk-env-1234567890');
  assert.equal(resolved.approvalMode, 'all');
  assert.equal(resolved.maxSteps, 7);
  assert.equal(resolved.autoCheckpoint, false);
  const view = store.publicView();
  assert.equal(view.apiKeyMask, 'sk-…7890');
  assert.equal(view.apiKeySource, 'env');
  assert.ok(!JSON.stringify(view).includes('sk-env'));
  const applied = applyEnvironment({...DEFAULT_CONFIG, provider: 'demo'}, {ARACHNE_LLM_BASE_URL: 'http://x/v1', ARACHNE_LLM_MODEL: 'm'});
  assert.equal(applied.provider, 'openai-compatible');
  fs.rmSync(dataDir, {recursive: true, force: true});
});

test('config connection test uses injected fetch and hides the key', async () => {
  const dataDir = tempDir();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({url, init});
    return new Response(JSON.stringify({choices: [{message: {content: 'pong'}, finish_reason: 'stop'}]}), {
      status: 200,
      headers: {'content-type': 'application/json'},
    });
  };
  const store = createAgentConfigStore({dataDir, env: {}, fetchImpl});
  const result = await store.test({provider: 'openai-compatible', baseUrl: 'http://127.0.0.1:9876/v1', model: 'm', apiKey: 'sk-test-123456'});
  assert.equal(result.ok, true);
  assert.equal(result.reply, 'pong');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:9876/v1/chat/completions');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer sk-test-123456');
  assert.ok(!JSON.stringify(result).includes('sk-test'));
  const demo = await store.test({provider: 'demo'});
  assert.equal(demo.ok, true);
  const bad = await store.test({provider: 'openai-compatible', baseUrl: '', model: 'm'});
  assert.equal(bad.ok, false);
  fs.rmSync(dataDir, {recursive: true, force: true});
});
