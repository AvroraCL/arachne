import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createProvider, parseToolArguments, testProviderConnection} from '../agent-providers.mjs';

async function withServer(handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  return {base, close: () => new Promise(resolve => server.close(resolve))};
}

function baseConfig(overrides = {}) {
  return {
    provider: 'openai-compatible',
    baseUrl: 'http://127.0.0.1:1/v1',
    model: 'test-model',
    apiKey: 'sk-test-key-123456',
    temperature: 0.2,
    maxTokens: 0,
    maxSteps: 8,
    timeoutS: 10,
    retries: 0,
    approvalMode: 'mutations',
    approvalTimeoutS: 60,
    autoCheckpoint: true,
    autoRollback: false,
    ...overrides,
  };
}

test('parseToolArguments tolerates empty, invalid and non-object JSON', () => {
  assert.deepEqual(parseToolArguments(''), {arguments: {}, error: null});
  assert.deepEqual(parseToolArguments('{"a":1}'), {arguments: {a: 1}, error: null});
  const invalid = parseToolArguments('{bad');
  assert.equal(invalid.error.includes('不是有效的 JSON'), true);
  assert.ok(parseToolArguments('[1,2]').error);
  assert.ok(parseToolArguments('"x"').error);
});

test('non-streaming OpenAI-compatible call returns content, tool calls and usage', async () => {
  let seen;
  const server = await withServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen = {url: req.url, headers: req.headers, body: JSON.parse(body)};
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify({
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: '先查询',
          tool_calls: [
            {id: 'call_1', type: 'function', function: {name: 'project_status', arguments: '{}'}},
            {id: 'call_2', type: 'function', function: {name: 'material_set', arguments: '{oops'}},
          ],
        },
      }],
      usage: {prompt_tokens: 11, completion_tokens: 5, total_tokens: 16},
    }));
  });
  try {
    const provider = createProvider(baseConfig({baseUrl: server.base}));
    const result = await provider.chat([{role: 'user', content: 'hi'}], {
      tools: [{name: 'project_status', description: 'status', parameters: {type: 'object', properties: {}}}],
    });
    assert.equal(result.content, '先查询');
    assert.equal(result.streamed, false);
    assert.equal(result.finishReason, 'tool_calls');
    assert.equal(result.toolCalls.length, 2);
    assert.deepEqual(result.toolCalls[0], {id: 'call_1', name: 'project_status', arguments: {}});
    assert.equal(result.toolCalls[1].name, 'material_set');
    assert.ok(result.toolCalls[1].error);
    assert.deepEqual(result.usage, {promptTokens: 11, completionTokens: 5, totalTokens: 16});
    assert.equal(seen.url, '/v1/chat/completions');
    assert.equal(seen.headers.authorization, 'Bearer sk-test-key-123456');
    assert.equal(seen.body.model, 'test-model');
    assert.equal(seen.body.stream, false);
    assert.equal(seen.body.tools[0].type, 'function');
    assert.equal(seen.body.tools[0].function.name, 'project_status');
  } finally {
    await server.close();
  }
});

test('streaming response emits deltas and accumulates fragmented tool calls', async () => {
  let seen;
  const server = await withServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    seen = JSON.parse(body);
    res.writeHead(200, {'content-type': 'text/event-stream'});
    const chunks = [
      {choices: [{delta: {content: '你好'}}]},
      {choices: [{delta: {content: '，世界'}}]},
      {choices: [{delta: {tool_calls: [{index: 0, id: 'call_a', function: {name: 'paint_commands', arguments: '{"revision":'}}]}}]},
      {choices: [{delta: {tool_calls: [{index: 0, function: {arguments: '3,"operations":[]}'}}]}}]},
      {choices: [{delta: {}, finish_reason: 'tool_calls'}], usage: {prompt_tokens: 3, completion_tokens: 4}},
    ];
    for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
  try {
    const provider = createProvider(baseConfig({baseUrl: server.base}));
    const deltas = [];
    const result = await provider.chat([{role: 'user', content: 'hi'}], {onDelta: text => deltas.push(text)});
    assert.equal(seen.stream, true);
    assert.deepEqual(deltas, ['你好', '，世界']);
    assert.equal(result.content, '你好，世界');
    assert.equal(result.streamed, true);
    assert.equal(result.toolCalls.length, 1);
    assert.deepEqual(result.toolCalls[0], {id: 'call_a', name: 'paint_commands', arguments: {revision: 3, operations: []}});
    assert.deepEqual(result.usage, {promptTokens: 3, completionTokens: 4, totalTokens: 7});
  } finally {
    await server.close();
  }
});

test('retryable HTTP errors back off and retry', async () => {
  let attempts = 0;
  const server = await withServer((req, res) => {
    attempts++;
    if (attempts === 1) {
      res.writeHead(429, {'content-type': 'application/json', 'retry-after': '0.01'});
      res.end('{"error":"slow down"}');
      return;
    }
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify({choices: [{finish_reason: 'stop', message: {content: 'ok'}}]}));
  });
  try {
    const provider = createProvider(baseConfig({baseUrl: server.base, retries: 1}));
    const result = await provider.chat([{role: 'user', content: 'hi'}], {});
    assert.equal(result.content, 'ok');
    assert.equal(attempts, 2);
  } finally {
    await server.close();
  }
});

test('non-retryable HTTP errors surface status and body', async () => {
  const server = await withServer((req, res) => {
    res.writeHead(401, {'content-type': 'application/json'});
    res.end('{"error":"bad key"}');
  });
  try {
    const provider = createProvider(baseConfig({baseUrl: server.base, retries: 2}));
    await assert.rejects(() => provider.chat([{role: 'user', content: 'hi'}], {}), /HTTP 401/);
  } finally {
    await server.close();
  }
});

test('errors inside an HTTP 200 body or stream are reported', async () => {
  let attempts = 0;
  let reply;
  const server = await withServer((req, res) => {
    attempts++;
    res.writeHead(200, {'content-type': reply.type});
    res.end(reply.body);
  });
  const event = value => `data: ${JSON.stringify(value)}\n\n`;
  const cases = [
    ['application/json', JSON.stringify({error: {message: 'bad model', code: 400}}), /bad model/],
    ['application/json', JSON.stringify({error: 'quota used up', choices: []}), /quota used up/],
    ['text/event-stream', event({error: {message: 'bad model', code: 400}}), /bad model/],
    ['text/event-stream', event({choices: [{delta: {content: '你好'}}]}) + event({error: {type: 'server_error'}}), /server_error/],
  ];
  try {
    const provider = createProvider(baseConfig({baseUrl: server.base}));
    for (const [type, body, message] of cases) {
      reply = {type, body};
      await assert.rejects(() => provider.chat([{role: 'user', content: 'hi'}], {onDelta: () => {}}), message);
      const connection = await testProviderConnection(baseConfig({baseUrl: server.base}));
      assert.equal(connection.ok, false);
      assert.match(connection.error, message);
    }
    const retrying = createProvider(baseConfig({baseUrl: server.base, retries: 1}));
    for (const [code, expected] of [[400, 1], [502, 2]]) {
      attempts = 0;
      reply = {type: 'text/event-stream', body: event({error: {message: 'failed', code}})};
      await assert.rejects(() => retrying.chat([{role: 'user', content: 'hi'}], {onDelta: () => {}}), /failed/);
      assert.equal(attempts, expected);
    }
    reply = {type: 'application/json', body: JSON.stringify({error: null, choices: [{message: {content: 'ok'}}]})};
    assert.equal((await provider.chat([{role: 'user', content: 'hi'}], {})).content, 'ok');
  } finally {
    await server.close();
  }
});

test('demo provider performs one read-only status tool call then summarizes', async () => {
  const provider = createProvider(baseConfig({provider: 'demo'}));
  const first = await provider.chat([{role: 'user', content: '看看状态'}], {});
  assert.equal(first.finishReason, 'tool_calls');
  assert.equal(first.toolCalls[0].name, 'project_status');
  assert.equal(first.content.length > 0, true);
  const second = await provider.chat([
    {role: 'user', content: '看看状态'},
    {role: 'assistant', content: first.content, tool_calls: []},
    {role: 'tool', tool_call_id: 'call_demo_status', content: JSON.stringify({revision: 7, name: 'Test', slots: {Shell: {}}})},
  ], {});
  assert.equal(second.finishReason, 'stop');
  assert.equal(second.toolCalls.length, 0);
  assert.match(second.content, /修订 r7/);
  assert.match(second.content, /只读/);
});

test('testProviderConnection reports success and failure without leaking the key', async () => {
  const server = await withServer((req, res) => {
    if (req.headers.authorization !== 'Bearer sk-good-key') {
      res.writeHead(401, {'content-type': 'application/json'});
      res.end('{"error":"denied"}');
      return;
    }
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify({choices: [{finish_reason: 'stop', message: {content: 'pong from test'}}]}));
  });
  try {
    const ok = await testProviderConnection(baseConfig({baseUrl: server.base, apiKey: 'sk-good-key'}));
    assert.equal(ok.ok, true);
    assert.equal(ok.reply, 'pong from test');
    assert.equal(typeof ok.latencyMs, 'number');
    assert.ok(!JSON.stringify(ok).includes('sk-good-key'));
    const denied = await testProviderConnection(baseConfig({baseUrl: server.base, apiKey: 'sk-bad-key'}));
    assert.equal(denied.ok, false);
    assert.match(denied.error, /401/);
    assert.ok(!JSON.stringify(denied).includes('sk-bad-key'));
    const demo = await testProviderConnection({provider: 'demo'});
    assert.equal(demo.ok, true);
  } finally {
    await server.close();
  }
});
