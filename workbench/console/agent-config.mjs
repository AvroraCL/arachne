// 内置智能体的本机配置。配置文件只保存在工作台数据目录，API 响应与日志
// 永远不返回 API key 明文；环境变量可作为只读覆盖（便于开发与测试）。
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

function atomicJsonWrite(target, value) {
  const text = JSON.stringify(value, null, 2) + '\n';
  const temp = target + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(temp, text, {mode: 0o600});
  try {
    fs.renameSync(temp, target);
  } catch (error) {
    try {
      fs.rmSync(temp, {force: true});
    } catch {
      // ignore cleanup errors
    }
    throw error;
  }
}

export const PROVIDERS = ['demo', 'openai-compatible'];
export const APPROVAL_MODES = ['none', 'mutations', 'all'];

export const DEFAULT_CONFIG = Object.freeze({
  provider: 'demo',
  baseUrl: '',
  model: '',
  apiKey: '',
  temperature: 0.2,
  maxTokens: 0,
  maxSteps: 24,
  timeoutS: 120,
  retries: 2,
  approvalMode: 'mutations',
  approvalTimeoutS: 300,
  autoCheckpoint: true,
  autoRollback: false,
});

const MASK_PLACEHOLDER = '********';

function fail(message) {
  throw Object.assign(Error(message), {status: 400});
}

function normalizeProvider(value) {
  const provider = String(value ?? '').trim().toLowerCase();
  if (!PROVIDERS.includes(provider)) fail('不支持的智能体提供者');
  return provider;
}

function asString(value, name, max = 2048) {
  if (typeof value !== 'string') fail(`${name} 必须是字符串`);
  const text = value.trim();
  if (text.length > max) fail(`${name} 过长`);
  return text;
}

function asNumber(value, name, min, max, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${name} 必须是数字`);
  if (value < min || value > max || (integer && !Number.isInteger(value))) fail(`${name} 超出有效范围`);
  return value;
}

function asBoolean(value, name) {
  if (typeof value !== 'boolean') fail(`${name} 必须是布尔值`);
  return value;
}

/** Validate a full configuration object and return a normalized copy. */
export function normalizeConfig(input = {}, {base = DEFAULT_CONFIG, partial = false} = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) fail('配置格式无效');
  const out = {...base};
  const has = key => Object.hasOwn(input, key) && input[key] !== undefined;
  if (has('provider')) out.provider = normalizeProvider(input.provider);
  if (has('baseUrl')) out.baseUrl = asString(input.baseUrl, 'baseUrl', 2048);
  if (has('model')) out.model = asString(input.model, 'model', 512);
  if (has('apiKey')) out.apiKey = input.apiKey === null ? '' : asString(input.apiKey, 'apiKey', 4096);
  if (has('temperature')) out.temperature = asNumber(input.temperature, 'temperature', 0, 2);
  if (has('maxTokens')) out.maxTokens = asNumber(input.maxTokens, 'maxTokens', 0, 1_000_000, true);
  if (has('maxSteps')) out.maxSteps = asNumber(input.maxSteps, 'maxSteps', 1, 256, true);
  if (has('timeoutS')) out.timeoutS = asNumber(input.timeoutS, 'timeoutS', 1, 600);
  if (has('retries')) out.retries = asNumber(input.retries, 'retries', 0, 10, true);
  if (has('approvalMode')) {
    const mode = String(input.approvalMode ?? '').trim().toLowerCase();
    if (!APPROVAL_MODES.includes(mode)) fail('审批模式无效');
    out.approvalMode = mode;
  }
  if (has('approvalTimeoutS')) out.approvalTimeoutS = asNumber(input.approvalTimeoutS, 'approvalTimeoutS', 1, 86400);
  if (has('autoCheckpoint')) out.autoCheckpoint = asBoolean(input.autoCheckpoint, 'autoCheckpoint');
  if (has('autoRollback')) out.autoRollback = asBoolean(input.autoRollback, 'autoRollback');
  if (has('clearApiKey') && input.clearApiKey === true) out.apiKey = '';
  if (has('apiKey') && input.apiKey === MASK_PLACEHOLDER) out.apiKey = base.apiKey;
  return out;
}

/** Return a short, non-reversible display mask for a stored API key. */
export function maskApiKey(key) {
  if (typeof key !== 'string' || !key) return '';
  if (key.length <= 8) return '••••••';
  return `${key.slice(0, 3)}…${key.slice(-4)}`;
}

function envBool(env, name) {
  const raw = env[name];
  if (raw === undefined || raw === '') return undefined;
  return ['1', 'true', 'yes', 'on'].includes(String(raw).trim().toLowerCase());
}

function envNumber(env, name) {
  const raw = env[name];
  if (raw === undefined || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) fail(`环境变量 ${name} 无效`);
  return value;
}

const ENV_MAP = [
  ['ARACHNE_AGENT_PROVIDER', 'provider'],
  ['ARACHNE_LLM_BASE_URL', 'baseUrl'],
  ['ARACHNE_LLM_MODEL', 'model'],
  ['ARACHNE_LLM_API_KEY', 'apiKey'],
];
const ENV_NUMBER_MAP = [
  ['ARACHNE_AGENT_TEMPERATURE', 'temperature'],
  ['ARACHNE_AGENT_MAX_TOKENS', 'maxTokens'],
  ['ARACHNE_AGENT_MAX_STEPS', 'maxSteps'],
  ['ARACHNE_AGENT_TIMEOUT_S', 'timeoutS'],
  ['ARACHNE_AGENT_RETRIES', 'retries'],
  ['ARACHNE_AGENT_APPROVAL_TIMEOUT_S', 'approvalTimeoutS'],
];

/** Apply environment overrides on top of a stored configuration. */
export function applyEnvironment(config, env = process.env) {
  const overlay = {};
  for (const [name, key] of ENV_MAP) {
    const raw = env[name];
    if (raw !== undefined && raw !== '') overlay[key] = raw;
  }
  if (overlay.provider === undefined && (env.ARACHNE_LLM_BASE_URL || env.ARACHNE_LLM_MODEL)) {
    if (config.provider === 'demo' && !config.baseUrl && !config.model) overlay.provider = 'openai-compatible';
  }
  for (const [name, key] of ENV_NUMBER_MAP) {
    const value = envNumber(env, name);
    if (value !== undefined) overlay[key] = value;
  }
  const approval = env.ARACHNE_AGENT_APPROVAL_MODE;
  if (approval !== undefined && approval !== '') overlay.approvalMode = approval;
  const checkpoint = envBool(env, 'ARACHNE_AGENT_AUTO_CHECKPOINT');
  if (checkpoint !== undefined) overlay.autoCheckpoint = checkpoint;
  const rollback = envBool(env, 'ARACHNE_AGENT_AUTO_ROLLBACK');
  if (rollback !== undefined) overlay.autoRollback = rollback;
  const resolved = normalizeConfig(overlay, {base: config, partial: true});
  if (resolved.baseUrl !== config.baseUrl && !overlay.apiKey) resolved.apiKey = '';
  return resolved;
}

/** Shape returned to the browser: never contains the plaintext key. */
export function publicConfig(config) {
  const {apiKey, ...rest} = config;
  return {...rest, apiKeySet: Boolean(apiKey), apiKeyMask: maskApiKey(apiKey)};
}

export function createAgentConfigStore({dataDir, env = process.env, fetchImpl = globalThis.fetch} = {}) {
  if (!dataDir) throw Error('缺少智能体配置目录');
  const file = path.join(dataDir, 'agent-config.json');
  if (!env || typeof env !== 'object') env = process.env;
  if (!fetchImpl) fetchImpl = globalThis.fetch;

  function readStored() {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      return normalizeConfig(raw, {base: DEFAULT_CONFIG, partial: true});
    } catch (error) {
      if (error.code === 'ENOENT') return {...DEFAULT_CONFIG};
      if (error.status === 400) return {...DEFAULT_CONFIG};
      return {...DEFAULT_CONFIG};
    }
  }

  function writeStored(next) {
    fs.mkdirSync(dataDir, {recursive: true});
    atomicJsonWrite(file, next);
  }

  function load() {
    return applyEnvironment(readStored(), env);
  }

  function publicView() {
    const stored = readStored();
    const resolved = applyEnvironment(stored, env);
    const view = publicConfig(resolved);
    // Expose whether the key came from an environment override without leaking it.
    view.apiKeySource = env.ARACHNE_LLM_API_KEY ? 'env' : stored.apiKey ? 'file' : 'none';
    return view;
  }

  function checkEndpoint(stored, next) {
    if (stored.baseUrl === next.baseUrl) return;
    if (env.ARACHNE_LLM_API_KEY && !env.ARACHNE_LLM_BASE_URL)
      fail('使用环境变量中的密钥时，请同时配置 ARACHNE_LLM_BASE_URL');
    if (stored.apiKey && stored.apiKey === next.apiKey)
      fail('服务地址已变化，请先清除原密钥或填写新密钥');
  }

  function save(input) {
    if (input === null || typeof input !== 'object' || Array.isArray(input)) fail('配置格式无效');
    const stored = readStored();
    const base = {...stored};
    if (Object.hasOwn(input, 'apiKey') && input.apiKey === MASK_PLACEHOLDER) {
      input = {...input};
      delete input.apiKey;
    }
    if (Object.hasOwn(input, 'clearApiKey') && input.clearApiKey === true) {
      input = {...input};
      delete input.clearApiKey;
      input.apiKey = '';
    }
    const next = normalizeConfig(input, {base, partial: true});
    checkEndpoint(stored, next);
    writeStored({
      provider: next.provider,
      baseUrl: next.baseUrl,
      model: next.model,
      apiKey: next.apiKey,
      temperature: next.temperature,
      maxTokens: next.maxTokens,
      maxSteps: next.maxSteps,
      timeoutS: next.timeoutS,
      retries: next.retries,
      approvalMode: next.approvalMode,
      approvalTimeoutS: next.approvalTimeoutS,
      autoCheckpoint: next.autoCheckpoint,
      autoRollback: next.autoRollback,
    });
    return publicView();
  }

  async function test(input) {
    const {testProviderConnection} = await import('./agent-providers.mjs');
    const stored = readStored();
    let candidate = stored;
    if (input && typeof input === 'object') {
      const patch = {...input};
      if (Object.hasOwn(patch, 'apiKey') && (patch.apiKey === MASK_PLACEHOLDER || !patch.apiKey)) delete patch.apiKey;
      if (patch.clearApiKey) patch.apiKey = '';
      candidate = normalizeConfig(patch, {base: stored, partial: true});
    }
    checkEndpoint(stored, candidate);
    const effective = applyEnvironment(candidate, env);
    return testProviderConnection(effective, {fetchImpl});
  }

  return {file, load, publicView, save, test};
}
