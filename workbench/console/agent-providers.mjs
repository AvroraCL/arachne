// 内置智能体的模型提供者：离线演示与 OpenAI 兼容接口。
// 不依赖任何第三方包；支持工具调用、可选流式文本增量、超时与指数退避重试。
const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
const MAX_ERROR_TEXT = 500;

function providerError(message, status = null, retryAfterMs = 0) {
  const error = Error(message);
  error.status = status;
  error.retryAfterMs = retryAfterMs;
  return error;
}

function chatEndpoint(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw providerError('baseUrl 不是有效的 URL');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw providerError('baseUrl 仅支持 http 或 https');
  const clean = baseUrl.replace(/\/+$/, '');
  return clean.endsWith('/chat/completions') ? clean : clean + '/chat/completions';
}

export function parseToolArguments(raw) {
  if (raw === null || raw === undefined) return {arguments: {}, error: null};
  if (typeof raw === 'object' && !Array.isArray(raw)) return {arguments: raw, error: null};
  const text = String(raw).trim();
  if (!text) return {arguments: {}, error: null};
  try {
    const value = JSON.parse(text);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return {arguments: {}, error: '工具参数必须是 JSON 对象'};
    }
    return {arguments: value, error: null};
  } catch (error) {
    return {arguments: {}, error: '工具参数不是有效的 JSON：' + String(error.message).slice(0, 160)};
  }
}

function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return {promptTokens: 0, completionTokens: 0, totalTokens: 0};
  const promptTokens = Number(usage.prompt_tokens ?? usage.promptTokens ?? 0) || 0;
  const completionTokens = Number(usage.completion_tokens ?? usage.completionTokens ?? 0) || 0;
  const totalTokens = Number(usage.total_tokens ?? usage.totalTokens ?? promptTokens + completionTokens) || 0;
  return {promptTokens, completionTokens, totalTokens};
}

function collectToolCalls(entries) {
  return [...entries.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, entry], offset) => {
      const parsed = parseToolArguments(entry.arguments);
      return {
        id: entry.id || `call_${index}_${offset}`,
        name: (entry.name || '').trim(),
        arguments: parsed.arguments,
        ...(parsed.error ? {error: parsed.error} : {}),
      };
    })
    .filter(call => call.name);
}

function buildToolSpecs(tools) {
  if (!Array.isArray(tools) || !tools.length) return undefined;
  return tools.map(tool => {
    if (tool.type === 'function' && tool.function) return tool;
    return {
      type: 'function',
      function: {name: tool.name, description: tool.description || '', parameters: tool.parameters || {type: 'object', properties: {}}},
    };
  });
}

// 部分兼容服务以 HTTP 200 返回错误，错误信息放在响应体或流式数据块的 error 字段里。
function throwIfErrorBody(data) {
  if (!data?.error) return;
  const {error} = data;
  const text = String(typeof error === 'string' ? error : error.message || JSON.stringify(error)).slice(0, MAX_ERROR_TEXT);
  const code = Number(error.code);
  throw providerError(`模型服务返回错误：${text}`, code >= 400 && code < 600 ? code : null);
}

async function readJson(response) {
  const text = await response.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw providerError('模型服务返回了无效 JSON');
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || providerError('已取消'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', stop);
      resolve();
    }, ms);
    timer.unref?.();
    function stop() {
      clearTimeout(timer);
      reject(signal.reason || providerError('已取消'));
    }
    signal?.addEventListener?.('abort', stop, {once: true});
  });
}

async function parseStreamingResponse(response, onDelta) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const state = {content: '', toolCalls: new Map(), usage: null, finishReason: null};
  let buffer = '';
  let done = false;
  function handleLine(rawLine) {
    const line = rawLine.trim();
    if (!line || line.startsWith(':') || !line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') return;
    let chunk;
    try {
      chunk = JSON.parse(payload);
    } catch {
      return;
    }
    throwIfErrorBody(chunk);
    if (chunk.usage) state.usage = normalizeUsage(chunk.usage);
    const choice = chunk.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) state.finishReason = choice.finish_reason;
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === 'string' && delta.content) {
      state.content += delta.content;
      try {
        onDelta?.(delta.content);
      } catch {
        // Delta listeners must never abort the stream.
      }
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const part of delta.tool_calls) {
        const index = Number.isSafeInteger(part.index) ? part.index : 0;
        let entry = state.toolCalls.get(index);
        if (!entry) {
          entry = {id: '', name: '', arguments: ''};
          state.toolCalls.set(index, entry);
        }
        if (part.id) entry.id = String(part.id);
        if (part.function && typeof part.function.name === 'string' && part.function.name) {
          entry.name = part.function.name;
        }
        if (part.function && typeof part.function.arguments === 'string') {
          entry.arguments += part.function.arguments;
        }
      }
    }
  }
  try {
    while (true) {
      const {value, done: finished} = await reader.read();
      if (finished) break;
      buffer += decoder.decode(value, {stream: true});
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        handleLine(line);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  return {
    content: state.content,
    toolCalls: collectToolCalls(state.toolCalls),
    usage: state.usage || normalizeUsage(null),
    finishReason: state.finishReason || (state.toolCalls.size ? 'tool_calls' : 'stop'),
    streamed: true,
  };
}

function parseJsonResponse(data) {
  throwIfErrorBody(data);
  const choice = data.choices?.[0] || {};
  const message = choice.message || {};
  const entries = new Map();
  if (Array.isArray(message.tool_calls)) {
    message.tool_calls.forEach((call, index) => {
      entries.set(index, {
        id: call.id || '',
        name: call.function?.name || '',
        arguments: call.function?.arguments ?? '',
      });
    });
  }
  const content = typeof message.content === 'string' ? message.content : '';
  return {
    content,
    toolCalls: collectToolCalls(entries),
    usage: normalizeUsage(data.usage),
    finishReason: choice.finish_reason || (entries.size ? 'tool_calls' : 'stop'),
    streamed: false,
  };
}

class OpenAICompatibleProvider {
  constructor(config, {fetchImpl = globalThis.fetch} = {}) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async chat(messages, {tools, signal, onDelta} = {}) {
    if (!this.config.baseUrl) throw providerError('请先在智能体设置中填写 OpenAI 兼容接口的 baseUrl');
    if (!this.config.model) throw providerError('请先在智能体设置中填写模型名称');
    const url = chatEndpoint(this.config.baseUrl);
    const body = {
      model: this.config.model,
      messages,
      temperature: this.config.temperature,
      stream: Boolean(onDelta),
    };
    if (this.config.maxTokens > 0) body.max_tokens = this.config.maxTokens;
    const toolSpecs = buildToolSpecs(tools);
    if (toolSpecs) {
      body.tools = toolSpecs;
      body.tool_choice = 'auto';
    }
    let attempt = 0;
    let lastError;
    while (attempt <= this.config.retries) {
      try {
        const timeout = AbortSignal.timeout(Math.max(1, this.config.timeoutS) * 1000);
        const guards = signal ? [signal, timeout] : [timeout];
        const headers = {'Content-Type': 'application/json'};
        if (this.config.apiKey) headers.Authorization = `Bearer ${this.config.apiKey}`;
        const response = await this.fetchImpl(url, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.any(guards),
        });
        if (!response.ok) {
          let text = '';
          try {
            text = (await response.text()).slice(0, MAX_ERROR_TEXT);
          } catch {
            // ignore body read errors
          }
          const retryAfter = Number(response.headers.get('retry-after'));
          const retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0;
          throw providerError(`模型请求失败 (HTTP ${response.status})${text ? '：' + text : ''}`, response.status, retryAfterMs);
        }
        const contentType = response.headers.get('content-type') || '';
        if (contentType.includes('text/event-stream')) {
          return await parseStreamingResponse(response, onDelta);
        }
        return parseJsonResponse(await readJson(response));
      } catch (error) {
        lastError = error;
        if (signal?.aborted) throw signal.reason || error;
        if (error?.name === 'AbortError') throw error;
        const retryable = error?.status === null || error?.status === undefined || RETRYABLE.has(error.status);
        if (!retryable || attempt >= this.config.retries) throw error;
        const delay = error.retryAfterMs > 0 ? Math.min(error.retryAfterMs, 10_000) : Math.min(8000, 400 * 2 ** attempt);
        attempt++;
        await sleep(delay, signal);
      }
    }
    throw lastError;
  }
}

class DemoProvider {
  name = 'demo';

  async chat(messages) {
    const lastUser = messages.map(message => message.role).lastIndexOf('user');
    const after = lastUser >= 0 ? messages.slice(lastUser + 1) : messages;
    const toolMessages = after.filter(message => message.role === 'tool');
    if (!toolMessages.length) {
      return {
        content: '我先查看一下当前工程状态。',
        toolCalls: [{id: 'call_demo_status', name: 'project_status', arguments: {}}],
        usage: {promptTokens: 0, completionTokens: 0, totalTokens: 0},
        finishReason: 'tool_calls',
        streamed: false,
      };
    }
    let summary = '';
    try {
      const data = JSON.parse(toolMessages.at(-1).content);
      const pieces = [];
      if (data.revision !== undefined) pieces.push(`修订 r${data.revision}`);
      if (data.name) pieces.push(String(data.name));
      if (data.workspace) pieces.push(String(data.workspace));
      if (data.slots && typeof data.slots === 'object') pieces.push(`材质槽 ${Object.keys(data.slots).length} 个`);
      summary = pieces.length ? `：${pieces.join('，')}` : '';
    } catch {
      summary = '';
    }
    return {
      content: `演示提供者已读取工程状态${summary}。演示提供者只读，不会修改工程；请在设置中配置 OpenAI 兼容接口以获得完整能力。`,
      toolCalls: [],
      usage: {promptTokens: 0, completionTokens: 0, totalTokens: 0},
      finishReason: 'stop',
      streamed: false,
    };
  }
}

export function createProvider(config, options = {}) {
  if (config.provider === 'demo') return new DemoProvider();
  if (config.provider === 'openai-compatible') return new OpenAICompatibleProvider(config, options);
  throw providerError('不支持的智能体提供者');
}

export async function testProviderConnection(config, {fetchImpl = globalThis.fetch} = {}) {
  const started = Date.now();
  try {
    if (config.provider === 'demo') {
      return {ok: true, provider: 'demo', model: 'demo', latencyMs: 0, reply: '离线演示提供者可用'};
    }
    if (!config.baseUrl) return {ok: false, error: '请填写 baseUrl'};
    if (!config.model) return {ok: false, error: '请填写模型名称'};
    const provider = createProvider({...config, maxTokens: Math.min(config.maxTokens || 16, 16), timeoutS: Math.min(config.timeoutS || 30, 30), retries: 0}, {fetchImpl});
    const result = await provider.chat([{role: 'user', content: 'ping'}], {});
    return {
      ok: true,
      provider: 'openai-compatible',
      model: config.model,
      latencyMs: Date.now() - started,
      reply: (result.content || '').slice(0, 120),
    };
  } catch (error) {
    return {ok: false, error: String(error?.message || error).slice(0, 300)};
  }
}

export {OpenAICompatibleProvider, DemoProvider};
