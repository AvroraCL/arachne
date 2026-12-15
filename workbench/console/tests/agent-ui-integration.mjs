// End-to-end browser check for the built-in agent: fake OpenAI-compatible server,
// isolated workbench data, agent editor mount, approval card, timeline, rollback.
import assert from 'node:assert/strict';
import {spawn, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestRun} from './test-run-directory.mjs';

const exec = promisify(execFile);
await using tmp = await createTestRun('agent-ui-');

async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return port;
}

// Deterministic OpenAI-compatible fake server: read status -> mutating tool -> final answer.
function createFakeOpenAI() {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      res.writeHead(404, {'content-type': 'application/json'});
      res.end('{"error":"not found"}');
      return;
    }
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = JSON.parse(text || '{}');
    requests.push(body);
    if (body.messages?.some(message => message.role === 'user' && message.content === 'ping')) {
      res.writeHead(200, {'content-type': 'application/json'});
      res.end(JSON.stringify({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: 'pong'}}]}));
      return;
    }
    const toolMessages = (body.messages || []).filter(message => message.role === 'tool');
    let message;
    let finishReason = 'tool_calls';
    if (body.messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('生成本月交付清单'))) {
      const calls = [
        ['plugin_find', {query:'交付清单'}],
        ['plugin_execute', {command:'example.project-summary.summary',input:{params:{title:'交付测试'}},key:'monthly'}]
      ];
      if (toolMessages.length < calls.length) {
        const [name, args] = calls[toolMessages.length];
        message = {role:'assistant',content:'',tool_calls:[{id:'call_'+name,type:'function',function:{name,arguments:JSON.stringify(args)}}]};
      } else {
        message = {role:'assistant',content:'交付清单已核验。'};
        finishReason = 'stop';
      }
    } else if (!toolMessages.length) {
      message = {
        role: 'assistant',
        content: '',
        tool_calls: [{id: 'call_status', type: 'function', function: {name: 'project_status', arguments: '{}'}}],
      };
    } else if (toolMessages.length === 1) {
      message = {
        role: 'assistant',
        content: '',
        tool_calls: [{id: 'call_color', type: 'function', function: {name: 'material_set', arguments: JSON.stringify({slot: 'Porcelain', layer: '暖白 · 陶瓷面漆', color: '#824c32'})}}],
      };
    } else if (toolMessages.length === 2) {
      message = {role: 'assistant', content: '已把瓷胎颜色改为赭色。'};
      finishReason = 'stop';
    } else {
      message = {role: 'assistant', content: '完成。'};
      finishReason = 'stop';
    }
    res.writeHead(200, {'content-type': 'application/json'});
    res.end(JSON.stringify({choices: [{finish_reason: finishReason, message}], usage: {prompt_tokens: 5, completion_tokens: 3, total_tokens: 8}}));
  });
  return {server, requests};
}

const openai = createFakeOpenAI();
const openaiPort = await freePort();
await new Promise(resolve => openai.server.listen(openaiPort, '127.0.0.1', resolve));

const port = await freePort();
const base = 'http://127.0.0.1:' + port;
const server = spawn(process.execPath, ['server.mjs', '--port', String(port)], {
  stdio: ['pipe', 'inherit', 'inherit'],
  env: {...process.env, ARACHNE_SERVICE_STDIN: '1', ARACHNE_ALLOW_EXTERNAL_DATA: '1', ARACHNE_DATA_DIR: tmp.path},
});
const done = once(server, 'close');
const bin = path.resolve(process.platform === 'win32' ? 'arachne.exe' : 'arachne');
const cli = async (...args) => JSON.parse((await exec(bin, [...args, '--data-dir', tmp.path, '--json'], {encoding: 'utf8', timeout: 180000, windowsHide: true})).stdout);

let browser;
try {
  for (let index = 0; index < 160; index++) {
    if (await fetch(base + '/api/health').then(response => response.ok, () => false)) break;
    assert.ok(index < 159 && server.exitCode === null, '工作台启动失败');
    await delay(125);
  }
  const {project} = await cli('project', 'open', path.resolve('../../examples/m01/M-01.arcd'));

  const {chromium} = await import('playwright-core');
  browser = await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']});
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
  await page.goto(base + '/paint.html?project=' + project);
  await page.waitForSelector('.editor-area[data-editor]');
  const readDoc = () => fetch(base + '/api/projects/' + project).then(r => r.json());
  const original = await readDoc();
  const coat = doc => doc.paint.layers.find(l => l.name === '暖白 · 陶瓷面漆').values.color;
  const agentConfig = base + '/api/agent/config';
  const stateUrl = base + '/api/projects/' + project + '/agent/state';
  const toggleAgent = async enabled => {
    await page.locator('#open-settings').click();
    await page.locator('#settings-tab-plugins').click();
    const row = page.locator('#extension-center [data-plugin="agent"]');
    await row.locator('button[aria-pressed="' + !enabled + '"]').click();
    await row.locator('button[aria-pressed="' + enabled + '"]').waitFor();
    await page.locator('#save-settings').click();
    await page.locator('#settings-dialog').waitFor({state: 'hidden'});
    assert.equal(await page.locator('#open-agent').evaluate(n => n.hidden), !enabled);
  };
  assert.equal((await fetch(agentConfig)).status, 403);
  assert.equal((await fetch(stateUrl)).status, 403);
  assert.ok(await page.locator('#open-agent').evaluate(n => n.hidden));
  assert.equal(await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(r => /\/(agent-panel\.mjs|agent\.css)$/.test(r.name)).length), 0);
  await toggleAgent(true);
  // Configure the fake provider through the real HTTP API first (also verifies masking).
  const configResponse = await fetch(base + '/api/agent/config', {
    method: 'PUT',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      provider: 'openai-compatible',
      baseUrl: `http://127.0.0.1:${openaiPort}/v1`,
      model: 'fake-agent-model',
      apiKey: 'sk-ui-test-123456',
      approvalMode: 'mutations',
      autoCheckpoint: true,
    }),
  });
  assert.equal(configResponse.ok, true);
  const config = await configResponse.json();
  assert.equal(config.apiKeySet, true);
  assert.ok(!JSON.stringify(config).includes('sk-ui-test-123456'));

  // Open the agent editor from the Window menu and make it the active area.
  await page.locator('#open-agent').evaluate(node => node.click());
  await page.waitForSelector('.editor-area[data-editor="agent"] .agent-panel');

  const panel = page.locator('.editor-area[data-editor="agent"]');
  // Settings dialog: API key remains masked and Test Connection works.
  await panel.getByRole('button', {name: '设置', exact: true}).click();
  await page.waitForSelector('.agent-settings[open]');
  await page.waitForFunction(() => document.querySelector('.agent-settings input[type="password"]')?.placeholder.includes('sk-…'));
  await panel.locator('.agent-settings').getByRole('button', {name: '测试连接'}).click();
  await page.waitForFunction(() => document.querySelector('.agent-settings .agent-notice')?.textContent.includes('连接成功'));
  await panel.locator('.agent-settings').getByRole('button', {name: '取消'}).click();

  // Ask the agent: status -> material_set (approval) -> final answer.
  const input = panel.locator('textarea.agent-input');
  await input.fill('把瓷胎改成赭色');
  await panel.getByRole('button', {name: '发送', exact: true}).click();
  await panel.locator('.agent-approval:not([hidden])').waitFor({timeout: 15000});
  assert.match(await panel.locator('.agent-approval-title').textContent(), /material_set/);
  assert.ok((await panel.locator('.agent-tool-card').count()) >= 1);
  await panel.getByRole('button', {name: '批准', exact: true}).click();
  await page.waitForFunction(() => document.querySelector('.agent-transcript')?.textContent.includes('已把瓷胎颜色改为赭色'), null, {timeout: 15000});
  await page.waitForFunction(() => document.querySelector('.agent-status')?.dataset.state === 'done', null, {timeout: 15000});

  const projectState = await fetch(base + '/api/projects/' + project).then(response => response.json());
  assert.equal(projectState.revision, original.revision + 1);
  assert.equal(coat(projectState).toLowerCase(), '#824c32');
  const tasksState = await fetch(base + '/api/projects/' + project + '/agent/state').then(response => response.json());
  assert.equal(tasksState.tasks.length, 1);
  assert.equal(tasksState.tasks[0].status, 'done');
  assert.equal((await panel.locator('.agent-task-select option').count()) >= 1, true);

  // Restart the extension before rollback to exercise the persisted write receipt.
  await toggleAgent(false);
  await panel.locator('.agent-panel').waitFor({state: 'detached'});
  assert.equal((await fetch(agentConfig)).status, 403);
  assert.equal((await fetch(stateUrl)).status, 403);
  await toggleAgent(true);
  await panel.locator('.agent-panel').waitFor();
  assert.ok((await (await fetch(agentConfig)).json()).apiKeySet);
  await panel.getByRole('button', {name: '回滚任务', exact: true}).click();
  await page.waitForFunction(() => document.querySelector('.agent-transcript')?.textContent.includes('已回滚 1 步'), null, {timeout: 15000});
  const restored = await readDoc();
  assert.equal(coat(restored), coat(original));
  assert.equal(restored.revision, projectState.revision + 1);
  const pkg=path.join(tmp.path,'summary.zip');
  await cli('plugin','pack',path.resolve('../../examples/plugins/project-summary'),'--output',pkg);
  const example=(await cli('plugin','install',pkg,'--manual')).plugin;
  await cli('plugin','enable',example.id,'--if-hash',example.hash);
  const current=page.locator('.editor-area[data-editor="agent"] .agent-panel');
  await current.locator('textarea.agent-input').fill('生成本月交付清单');
  await current.getByRole('button',{name:'发送',exact:true}).click();
  await current.locator('.agent-approval:not([hidden])').waitFor({timeout:15000});
  assert.match(await current.locator('.agent-approval-title').textContent(),/plugin_execute|运行插件/);
  const call=openai.requests.at(-1);
  assert.ok(call.tools.some(t=>t.function.name==='plugin_find'));
  assert.match(call.messages[0].content,/每个插件最多 3 句话/);
  assert.match(call.messages[0].content,/example\.project-summary/);
  assert.equal((await cli('job','list')).jobs.length,0);
  await current.getByRole('button',{name:'批准',exact:true}).click();
  await current.getByText('交付清单已核验。',{exact:true}).waitFor({timeout:45000});
  const reply=JSON.parse(openai.requests.at(-1).messages.filter(m=>m.role==='tool').at(-1).content);
  assert.equal(reply.terminal,true);
  assert.equal(reply.verified,true);
  assert.equal(reply.project_changed,false);
  const verified=await cli('job','verify',reply.job_id);
  assert.equal(verified.project,project);
  assert.equal(verified.revision,restored.revision);
  assert.equal(verified.artifacts[0].sha256,reply.artifacts[0].sha256);
  assert.equal((await readDoc()).revision,restored.revision);
  assert.doesNotMatch(await current.locator('.agent-transcript').innerText(),/project_changed|plugin_updates|原工程未修改/);
  console.log('PASS built-in agent discovery, manual plugin notice, approval, Worker result and verification');
  assert.equal(errors.length, 0, 'page errors: ' + errors.join(' | '));
  console.log('agent-ui integration ok');
} finally {
  await browser?.close().catch(() => {});
  if (server.exitCode === null) {
    server.kill();
    await Promise.race([done, delay(3000)]);
  }
  await new Promise(resolve => openai.server.close(resolve));
}
