// 内置智能体服务：Provider 配置、每工程 SSE 事件、任务循环、审批、检查点回滚、
// 工具执行与浏览器执行器桥。所有修改都复用工作台既有的修订检查与撤销历史。
import {randomUUID} from 'node:crypto';
import {createAgentConfigStore} from './agent-config.mjs';
import {createAgentEvents, formatSse} from './agent-events.mjs';
import {createProvider} from './agent-providers.mjs';
import {createWorkbenchClient} from './agent-workbench.mjs';
import {createAgentBridge} from './agent-bridge.mjs';
import {createAgentTools} from './agent-tools.mjs';
import {arachneCliPath} from './paint-tools.mjs';
import {APP_VERSION} from './public/app-version.mjs';

const PROJECT_ID = /^[\w-]{1,100}$/;
const KEEPALIVE_MS = 15_000;
const MAX_MESSAGE_LENGTH = 16_000;
const MAX_TOOL_EVENT_CONTENT = 8_000;
const SINGLE_WRITE_TOOLS = new Set(['material_set', 'paint_commands', 'image_stroke', 'text_set', 'part_edit']);

const SYSTEM_PROMPT = `你是阿拉克涅（Arachne）工作台内置的创作智能体，帮助用户完成 3D 涂装、材质与工程编辑。
工作规则：
- 先用只读工具（project_status、material_inspect、project_history、jobs_status）了解工程，再决定修改。
- 所有修改都是真实写入工程的操作，必须经由审批；用户拒绝后尊重其决定，可以把错误作为信息继续对话或停止。
- 工具调用使用 JSON 参数。每次修改只能基于当前工程修订号；若工具返回 conflict/修订冲突，请重新查询工程后调整，不要假设修改已生效。
- 优先使用结构化工具（material_set、paint_commands、image_stroke、text_set、part_edit）或 ui_run 操作真实界面；cli_run 仅用于白名单内的 arachne CLI 子命令。
- 界面操作（ui_run）会在用户当前工作台页面上实时执行，可能打开/切换编辑器并绘制笔触，请先说明将要做什么。
- 回复保持简洁、使用用户的语言。完成后总结实际改动与新的修订号，不要声称未被执行或未验证的结果。`;

function projectError(message, status = 400) {
  return Object.assign(Error(message), {status});
}

function queryLastEventId(req, url) {
  const header = req.headers['last-event-id'];
  const raw = header ?? url.searchParams.get('since');
  if (raw === null || raw === undefined || raw === '') return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function cloneJson(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

function publicTask(task) {
  return {
    id: task.id,
    projectId: task.projectId,
    goal: task.goal,
    status: task.status,
    stage: task.stage,
    step: task.step,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    tokens: {...task.tokens},
    checkpoint: task.checkpoint ? {...task.checkpoint} : null,
    approvalId: task.approvalId,
    error: task.error,
    mutationSteps: task.mutationSteps,
    lastRevision: task.lastRevision,
    refs: task.refs ? cloneJson(task.refs) : null,
    messages: task.transcript.map(entry => ({...entry})),
  };
}

function newTaskRecord(projectId, goal, refs) {
  const now = Date.now();
  return {
    id: 'task-' + randomUUID().replaceAll('-', '').slice(0, 12),
    projectId,
    goal,
    refs: refs ?? null,
    status: 'planning',
    stage: 'planning',
    step: 0,
    createdAt: now,
    updatedAt: now,
    tokens: {promptTokens: 0, completionTokens: 0, totalTokens: 0},
    checkpoint: null,
    approvalId: null,
    error: null,
    mutationSteps: 0,
    lastRevision: null,
    messages: [],
    transcript: [],
  };
}

export function createAgentService({
  dataDir,
  env = process.env,
  fetchImpl = globalThis.fetch,
  baseUrl = '',
  workbench = null,
  tools = null,
  pluginTools = null,
  bridge = null,
  providerFactory = null,
  cliPath = null,
  spawnImpl = undefined,
  appVersion = APP_VERSION,
  buildId = null,
} = {}) {
  if (!dataDir) throw Error('缺少智能体数据目录');
  const lifetime = new AbortController();
  const streams = new Set();
  const fetchBase = fetchImpl;
  fetchImpl = (url, init = {}) => fetchBase(url, {...init,
    signal: init.signal ? AbortSignal.any([init.signal, lifetime.signal]) : lifetime.signal});
  const configStore = createAgentConfigStore({dataDir, env, fetchImpl});
  const events = createAgentEvents({dataDir});
  const client = workbench || (baseUrl ? createWorkbenchClient({baseUrl, dataDir, version: appVersion, buildId, fetchImpl}) : null);
  const executor = bridge || createAgentBridge();
  const registry = tools || (client ? createAgentTools({
    workbench: client,
    bridge: executor,
    pluginTools,
    cliPath: cliPath ?? arachneCliPath(),
    dataDir,
    env,
    ...(spawnImpl ? {spawnImpl} : {}),
  }) : null);
  const makeProvider = providerFactory || (config => createProvider(config, {fetchImpl}));
  const projects = new Map();

  function projectState(projectId) {
    if (!PROJECT_ID.test(projectId)) throw projectError('工程 ID 无效', 400);
    let state = projects.get(projectId);
    if (!state) {
      state = {
        projectId,
        loaded: false,
        tasks: new Map(),
        order: [],
        active: null,
        approvals: new Map(),
      };
      projects.set(projectId, state);
    }
    if (!state.loaded) {
      state.loaded = true;
      replayEvents(state);
    }
    return state;
  }

  // Only a single-step, revision-guarded write receipt can extend the
  // checkpoint. Never infer ownership from the global revision counter.
  function recordWrite(task, write) {
    if (!write || !Number.isSafeInteger(write.before) || write.before !== task.lastRevision ||
        write.after !== write.before + 1) return;
    task.lastRevision = write.after;
    task.mutationSteps++;
  }

  function replayEvents(state) {
    const bus = events.bus(state.projectId);
    for (const event of bus.since(0)) {
      const taskId = event.taskId;
      if (!taskId) continue;
      let task = state.tasks.get(taskId);
      if (event.type === 'task.created') {
        if (task) continue;
        task = newTaskRecord(state.projectId, String(event.payload?.goal || ''), event.payload?.refs ?? null);
        task.id = taskId;
        task.createdAt = event.ts;
        task.updatedAt = event.ts;
        task.status = 'planning';
        task.stage = 'planning';
        state.tasks.set(taskId, task);
        state.order.push(taskId);
        continue;
      }
      if (!task) continue;
      const payload = event.payload || {};
      if (event.type === 'chat.message') {
        const entry = {role: payload.role || 'assistant', content: String(payload.content || ''), ...(payload.steering ? {steering: true} : {}), ...(payload.messageId ? {messageId: payload.messageId} : {})};
        task.transcript.push(entry);
        task.messages.push({role: entry.role, content: entry.content});
      } else if (event.type === 'task.stage') {
        if (payload.status) task.status = payload.status;
        if (payload.stage) task.stage = payload.stage;
      } else if (event.type === 'task.checkpoint') {
        task.checkpoint = {revision: payload.revision ?? null, createdAt: event.ts};
        task.lastRevision = task.checkpoint.revision;
      } else if (event.type === 'tool.finished' && payload.ok) {
        recordWrite(task, payload.write);
      } else if (event.type === 'approval.requested') {
        task.approvalId = payload.approvalId || task.approvalId;
      } else if (event.type === 'approval.resolved') {
        if (task.approvalId === payload.approvalId) task.approvalId = null;
      } else if (event.type === 'task.finished' || event.type === 'task.failed' || event.type === 'task.cancelled') {
        task.status = payload.status || task.status;
        task.step = payload.step ?? task.step;
        task.error = payload.error ?? task.error;
        if (payload.tokens) task.tokens = {...task.tokens, ...payload.tokens};
      } else if (event.type === 'task.rolled_back') {
        if (payload.ok) task.rolledBack = true;
      }
    }
  }

  function publish(projectId, type, taskId, payload = {}) {
    if (!lifetime.signal.aborted) return events.bus(projectId).publish(type, {taskId, payload});
  }

  function setStatus(state, task, status, stage = task.stage) {
    task.status = status;
    if (stage) task.stage = stage;
    task.updatedAt = Date.now();
    publish(state.projectId, 'task.stage', task.id, {status, stage: task.stage});
  }

  function emitTranscript(state, task, payload) {
    if (payload.role === 'user' || payload.role === 'assistant') {
      task.transcript.push({
        role: payload.role,
        content: payload.content,
        ...(payload.steering ? {steering: true} : {}),
        ...(payload.messageId ? {messageId: payload.messageId} : {}),
      });
    }
    task.updatedAt = Date.now();
    publish(state.projectId, 'chat.message', task.id, payload);
  }

  function approvalNeeded(mode, risk) {
    if (mode === 'none') return false;
    if (mode === 'all') return true;
    return risk === 'mutate';
  }

  function waitWhilePaused(state, active, signal) {
    if (!active.paused) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        state.resumeWaiter = null;
        reject(signal.reason || projectError('任务已取消'));
      };
      const resume = () => {
        signal.removeEventListener('abort', onAbort);
        state.resumeWaiter = null;
        resolve();
      };
      state.resumeWaiter = resume;
      signal.addEventListener('abort', onAbort, {once: true});
    });
  }

  function waitForApproval(state, task, call, risk, config, signal) {
    return new Promise(resolve => {
      const approvalId = 'appr-' + randomUUID().replaceAll('-', '').slice(0, 12);
      let settled = false;
      const finish = (approved, reason = '') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        state.approvals.delete(approvalId);
        if (task.approvalId === approvalId) task.approvalId = null;
        publish(state.projectId, 'approval.resolved', task.id, {approvalId, callId: call.id, tool: call.name, approved: Boolean(approved), reason});
        resolve({approved: Boolean(approved), reason});
      };
      const onAbort = () => finish(false, '任务已取消');
      const timer = setTimeout(() => finish(false, '审批超时'), Math.max(1, config.approvalTimeoutS) * 1000);
      timer.unref?.();
      signal.addEventListener('abort', onAbort, {once: true});
      const pending = {
        approvalId,
        taskId: task.id,
        projectId: state.projectId,
        callId: call.id,
        tool: call.name,
        arguments: call.arguments,
        revision: call.revision,
        risk,
        createdAt: Date.now(),
        decide: finish,
      };
      state.approvals.set(approvalId, pending);
      task.approvalId = approvalId;
      setStatus(state, task, 'waiting_approval', 'approval');
      publish(state.projectId, 'approval.requested', task.id, {
        approvalId,
        callId: call.id,
        tool: call.name,
        arguments: call.arguments,
        revision: call.revision,
        risk,
        createdAt: pending.createdAt,
      });
    });
  }

  function toolMessageContent(result) {
    if (typeof result?.content === 'string' && result.content) return result.content;
    return JSON.stringify({ok: result?.ok !== false, error: result?.error ?? null, data: result?.data ?? null});
  }

  function capContent(text) {
    const value = typeof text === 'string' ? text : JSON.stringify(text ?? null);
    return value.length > MAX_TOOL_EVENT_CONTENT ? value.slice(0, MAX_TOOL_EVENT_CONTENT) + '…（已截断）' : value;
  }

  function buildUserContent(goal, refs, steering = false) {
    const parts = [goal];
    if (refs && typeof refs === 'object') {
      parts.push('', '当前工作台上下文（refs）：' + JSON.stringify(refs));
    }
    if (steering) parts.unshift('用户补充指令：');
    return parts.join('\n');
  }

  async function chat(projectId, input = {}) {
    projectState(projectId);
    let message = input?.message;
    if (typeof message !== 'string') throw projectError('消息不能为空', 400);
    message = message.trim();
    if (!message) throw projectError('消息不能为空', 400);
    if (message.length > MAX_MESSAGE_LENGTH) throw projectError('消息过长（上限 16000 字符）', 400);
    const refs = input?.refs && typeof input.refs === 'object' ? cloneJson(input.refs) : null;
    if (!client || !registry) throw projectError('智能体工作台客户端未初始化', 500);
    await client.getRevision(projectId);
    lifetime.signal.throwIfAborted();

    const state = projectState(projectId);
    if (state.active) {
      const active = state.active;
      active.steering.push({content: message, refs});
      emitTranscript(state, active.task, {role: 'user', content: message, steering: true});
      return {ok: true, taskId: active.task.id, steering: true};
    }
    const task = newTaskRecord(projectId, message, refs);
    task.panelId = typeof input.panelId === 'string' ? input.panelId : null;
    state.tasks.set(task.id, task);
    state.order.push(task.id);
    if (state.order.length > 200) {
      const drop = state.order.shift();
      state.tasks.delete(drop);
    }
    publish(projectId, 'task.created', task.id, {goal: message, refs});
    emitTranscript(state, task, {role: 'user', content: message});
    const control = startTask(state, task);
    return {ok: true, taskId: task.id, task: publicTask(task), ...(control ? {} : {})};
  }

  function startTask(state, task) {
    const controller = new AbortController();
    const active = {
      task,
      controller,
      steering: [],
      paused: false,
      resumeWaiter: null,
      cancelled: false,
    };
    state.active = active;
    void runTask(state, active).catch(error => {
      // runTask handles its own failures; this is the last-resort guard.
      if (state.active === active) state.active = null;
      try {
        publish(state.projectId, 'error', task.id, {message: String(error?.message || error)});
      } catch {
        // ignore
      }
    });
    return true;
  }

  async function runTask(state, active) {
    const {task, controller} = active;
    const signal = controller.signal;
    const projectId = state.projectId;
    const config = configStore.load();
    let finished = false;
    const finish = (status, error = null) => {
      if (finished) return;
      finished = true;
      if (state.active === active) state.active = null;
      state.steering = [];
      task.error = error;
      task.status = status;
      task.updatedAt = Date.now();
      const type = status === 'done' ? 'task.finished' : status === 'cancelled' ? 'task.cancelled' : 'task.failed';
      publish(projectId, type, task.id, {status, step: task.step, tokens: {...task.tokens}, ...(error ? {error} : {})});
      executor.rejectProject(projectId, Error('任务已结束'));
    };
    try {
      // Record the starting revision as the task checkpoint.
      try {
        const revision = await client.getRevision(projectId);
        signal.throwIfAborted();
        if (config.autoCheckpoint) {
          task.checkpoint = {revision, createdAt: Date.now()};
          task.lastRevision = revision;
          publish(projectId, 'task.checkpoint', task.id, {revision});
        }
      } catch (error) {
        throw projectError(`无法读取工程修订号：${error.message}`, error.status || 400);
      }
      const messages = task.messages;
      const pluginHint = await pluginTools?.instructions().catch(() => '');
      messages.push({role: 'system', content: SYSTEM_PROMPT + (pluginHint ? '\n' + pluginHint : '')});
      messages.push({role: 'user', content: buildUserContent(task.goal, task.refs)});

      let provider;
      try {
        provider = makeProvider(config);
      } catch (error) {
        throw projectError(error.message || '无法创建模型提供者', 400);
      }
      const toolsSpec = registry.definitions.map(tool => ({name: tool.name, description: tool.description, parameters: tool.parameters}));

      while (task.step < config.maxSteps) {
        if (signal.aborted) throw signal.reason || projectError('任务已取消');
        await waitWhilePaused(state, active, signal);
        if (signal.aborted) throw signal.reason || projectError('任务已取消');
        // Inject steering messages at the step boundary.
        if (active.steering.length) {
          for (const item of active.steering.splice(0, active.steering.length)) {
            messages.push({role: 'user', content: buildUserContent(item.content, item.refs, true)});
          }
        }
        task.updatedAt = Date.now();
        setStatus(state, task, 'executing', 'model');
        const messageId = 'msg-' + randomUUID().replaceAll('-', '').slice(0, 12);
        const deltas = [];
        let reply;
        try {
          reply = await provider.chat(messages, {
            tools: toolsSpec,
            signal,
            onDelta: config.provider === 'openai-compatible' ? text => {
              deltas.push(text);
              publish(projectId, 'assistant.delta', task.id, {text, messageId});
            } : undefined,
          });
        } catch (error) {
          if (signal.aborted) throw signal.reason || projectError('任务已取消');
          throw error;
        }
        const content = typeof reply?.content === 'string' ? reply.content : deltas.join('');
        if (reply?.usage) {
          task.tokens.promptTokens += Number(reply.usage.promptTokens) || 0;
          task.tokens.completionTokens += Number(reply.usage.completionTokens) || 0;
          task.tokens.totalTokens += Number(reply.usage.totalTokens) || 0;
        }
        const toolCalls = (Array.isArray(reply?.toolCalls) ? reply.toolCalls : []).map(call => ({
          ...call,
          id: call.id || 'call_' + randomUUID().replaceAll('-', '').slice(0, 12),
        }));
        if (content) {
          emitTranscript(state, task, {role: 'assistant', content, messageId});
        }
        const assistantMessage = {role: 'assistant', content};
        if (toolCalls.length) {
          assistantMessage.tool_calls = toolCalls.map(call => ({
            id: call.id,
            type: 'function',
            function: {name: call.name, arguments: call.error ? '{}' : JSON.stringify(call.arguments ?? {})},
          }));
        }
        messages.push(assistantMessage);
        task.step++;

        if (!toolCalls.length) {
          setStatus(state, task, 'verifying', 'verify');
          setStatus(state, task, 'done', 'done');
          finish('done');
          return;
        }
        for (const call of toolCalls) {
          if (signal.aborted) throw signal.reason || projectError('任务已取消');
          await waitWhilePaused(state, active, signal);
          if (signal.aborted) throw signal.reason || projectError('任务已取消');
          const toolName = String(call.name || '');
          const args = call.arguments && typeof call.arguments === 'object' ? call.arguments : {};
          const callId = call.id || 'call_' + randomUUID().slice(0, 8);
          let result;
          if (call.error) {
            publish(projectId, 'tool.started', task.id, {callId, tool: toolName, arguments: args});
            result = {ok: false, error: call.error, content: JSON.stringify({ok: false, error: call.error})};
            publish(projectId, 'tool.finished', task.id, {
              callId, tool: toolName, ok: false, durationMs: 0, content: result.content, error: call.error,
            });
          } else {
            let risk = 'mutate';
            try {
              risk = registry.risk(toolName, args);
            } catch (error) {
              risk = 'mutate';
              publish(projectId, 'tool.started', task.id, {callId, tool: toolName, arguments: args});
              result = {ok: false, error: error.message || String(error), content: JSON.stringify({ok: false, error: error.message || String(error)})};
              publish(projectId, 'tool.finished', task.id, {
                callId, tool: toolName, ok: false, durationMs: 0, content: result.content, error: result.error,
              });
              messages.push({role: 'tool', tool_call_id: callId, name: toolName, content: toolMessageContent(result)});
              continue;
            }
            const needsApproval = approvalNeeded(config.approvalMode, risk);
            const expected = risk === 'mutate' ? await client.getRevision(projectId) : undefined;
            signal.throwIfAborted();
            if (needsApproval) {
              const decision = await waitForApproval(state, task, {...call, id: callId, name: toolName, arguments: args, revision: expected}, risk, config, signal);
              if (signal.aborted) throw signal.reason || projectError('任务已取消');
              if (!decision.approved) {
                result = {
                  ok: false,
                  error: `用户拒绝了工具调用${decision.reason ? '：' + decision.reason : ''}`,
                  content: JSON.stringify({ok: false, error: `用户拒绝了工具调用${decision.reason ? '：' + decision.reason : ''}`}),
                };
                publish(projectId, 'tool.started', task.id, {callId, tool: toolName, arguments: args});
                publish(projectId, 'tool.finished', task.id, {
                  callId, tool: toolName, ok: false, durationMs: 0, content: result.content, error: result.error, rejected: true,
                });
                messages.push({role: 'tool', tool_call_id: callId, name: toolName, content: toolMessageContent(result)});
                setStatus(state, task, 'executing', 'tools');
                continue;
              }
              setStatus(state, task, 'executing', 'tools');
            }
            publish(projectId, 'tool.started', task.id, {callId, tool: toolName, arguments: args});
            const started = Date.now();
            try {
              if (expected !== undefined && (args.revision !== undefined && args.revision !== expected ||
                  needsApproval && await client.getRevision(projectId) !== expected)) {
                throw projectError('工程已修改，本次操作已失效，请重新确认', 409);
              }
              signal.throwIfAborted();
              result = await registry.execute(toolName, args, {
                projectId,
                taskId: task.id,
                expectedRevision: expected,
                panelId: task.panelId,
                signal,
                bus: events.bus(projectId),
              });
            } catch (error) {
              result = {ok: false, error: error.message || String(error), content: JSON.stringify({ok: false, error: error.message || String(error)})};
            }
            const durationMs = Date.now() - started;
            // UI scripts and CLI history operations can span multiple edits
            // or move the history cursor. Their output is not an edit receipt.
            const receipt = result?.data;
            const write = result?.ok && expected !== undefined && receipt?.revision === expected + 1 &&
              receipt.changed !== false && SINGLE_WRITE_TOOLS.has(toolName) && !(toolName === 'part_edit' && args.action === 'list')
              ? {before: expected, after: receipt.revision} : null;
            recordWrite(task, write);
            publish(projectId, 'tool.finished', task.id, {
              ...(write ? {write} : {}),
              callId,
              tool: toolName,
              ok: result?.ok !== false,
              durationMs,
              content: capContent(result?.content),
              ...(result?.error ? {error: result.error} : {}),
            });
          }
          messages.push({role: 'tool', tool_call_id: callId, name: toolName, content: toolMessageContent(result)});
        }
        setStatus(state, task, 'observing', 'tools_done');
      }
      throw projectError(`已达到最大步数 ${config.maxSteps}，任务停止`);
    } catch (error) {
      const cancelled = active.cancelled || (signal.aborted && !task.error);
      const message = String(error?.message || error);
      if (cancelled) {
        finish('cancelled', '任务已取消');
      } else {
        publish(projectId, 'error', task.id, {message});
        finish('failed', message);
      }
      if (!lifetime.signal.aborted && config.autoRollback && task.checkpoint && task.mutationSteps > 0) {
        try {
          await rollbackTask(projectId, task.id, {allowActive: true});
        } catch (rollbackError) {
          publish(projectId, 'task.rolled_back', task.id, {ok: false, error: rollbackError.message || String(rollbackError)});
        }
      }
    }
  }

  function pause(projectId) {
    const state = projectState(projectId);
    const active = state.active;
    if (!active) throw projectError('当前没有运行中的任务', 409);
    active.paused = true;
    setStatus(state, active.task, 'paused', active.task.stage);
    return {ok: true, task: publicTask(active.task)};
  }

  function resume(projectId) {
    const state = projectState(projectId);
    const active = state.active;
    if (!active) throw projectError('当前没有运行中的任务', 409);
    active.paused = false;
    const waiter = state.resumeWaiter;
    state.resumeWaiter = null;
    if (active.task.status === 'paused') setStatus(state, active.task, 'executing', active.task.stage);
    waiter?.();
    return {ok: true, task: publicTask(active.task)};
  }

  function cancel(projectId) {
    const state = projectState(projectId);
    const active = state.active;
    if (!active) {
      const latest = [...state.tasks.values()].at(-1);
      return {ok: true, task: latest ? publicTask(latest) : null};
    }
    active.cancelled = true;
    const waiter = state.resumeWaiter;
    state.resumeWaiter = null;
    waiter?.();
    active.controller.abort(projectError('任务已取消'));
    for (const approval of [...state.approvals.values()]) approval.decide(false, '任务已取消');
    executor.rejectProject(projectId, Error('任务已取消'));
    return {ok: true, task: publicTask(active.task)};
  }

  async function rollbackTask(projectId, taskId = null, {allowActive = false} = {}) {
    const state = projectState(projectId);
    if (state.active && !allowActive) throw projectError('任务仍在运行，请先停止任务再回滚', 409);
    const task = taskId !== null
      ? state.tasks.get(taskId)
      : [...state.tasks.values()].reverse().find(item => item.checkpoint);
    if (!task) throw projectError('找不到可回滚的任务检查点', 404);
    if (!task.checkpoint) throw projectError('该任务没有记录检查点', 400);
    const history = await client.getHistory(projectId);
    const current = Number.isSafeInteger(history?.revision) ? history.revision : await client.getRevision(projectId);
    const start = task.checkpoint.revision;
    if (!Number.isSafeInteger(start)) throw projectError('任务检查点缺少修订号', 400);
    if (current === start) {
      const payload = {ok: true, taskId: task.id, undoneSteps: 0, previousRevision: current, revision: current, checkpointRevision: start};
      publish(projectId, 'task.rolled_back', task.id, payload);
      return payload;
    }
    const delta = current - start;
    if (delta <= 0) throw projectError('当前工程修订早于任务检查点，无法回滚', 409);
    if (delta !== task.mutationSteps || current !== task.lastRevision) {
      throw projectError('存在其他修改或缺少写入回执，无法安全回滚到任务检查点', 409);
    }
    const undoCount = Number.isSafeInteger(history?.undoCount) ? history.undoCount : null;
    if (undoCount !== null && delta > undoCount) {
      throw projectError('撤销历史不足以回滚到任务检查点（可能已被截断）', 409);
    }
    const result = await client.undo(projectId, current, delta);
    const payload = {
      ok: true,
      taskId: task.id,
      undoneSteps: delta,
      previousRevision: current,
      revision: result?.revision ?? null,
      checkpointRevision: start,
    };
    publish(projectId, 'task.rolled_back', task.id, payload);
    return payload;
  }

  function approve(projectId, approvalId) {
    const state = projectState(projectId);
    const pending = state.approvals.get(String(approvalId || ''));
    if (!pending) throw projectError('审批请求不存在或已失效', 404);
    pending.decide(true, '');
    return {ok: true, approvalId: pending.approvalId};
  }

  function reject(projectId, approvalId, reason = '用户拒绝') {
    const state = projectState(projectId);
    const pending = state.approvals.get(String(approvalId || ''));
    if (!pending) throw projectError('审批请求不存在或已失效', 404);
    pending.decide(false, String(reason || '用户拒绝').slice(0, 200));
    return {ok: true, approvalId: pending.approvalId};
  }

  function approvals(projectId) {
    const state = projectState(projectId);
    return [...state.approvals.values()].map(item => ({
      approvalId: item.approvalId,
      taskId: item.taskId,
      callId: item.callId,
      tool: item.tool,
      arguments: item.arguments,
      revision: item.revision,
      risk: item.risk,
      createdAt: item.createdAt,
    }));
  }

  function tasks(projectId) {
    const state = projectState(projectId);
    return state.order.map(id => state.tasks.get(id)).filter(Boolean).map(publicTask);
  }

  function currentTask(projectId) {
    const state = projectState(projectId);
    if (state.active) return publicTask(state.active.task);
    const latest = state.order.length ? state.tasks.get(state.order.at(-1)) : null;
    return latest ? publicTask(latest) : null;
  }

  function statePayload(projectId) {
    const bus = events.bus(projectId);
    return {
      task: currentTask(projectId),
      tasks: tasks(projectId),
      approvals: approvals(projectId),
      events: bus.recent(256),
      config: configStore.publicView(),
    };
  }

  function serveEvents(req, res, projectId, url) {
    const bus = events.bus(projectId);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    const lastId = queryLastEventId(req, url);
    if (lastId !== null) {
      for (const event of bus.since(lastId)) res.write(formatSse(event));
    }
    const subscription = bus.subscribe(event => {
      if (!res.destroyed && !res.writableEnded) res.write(formatSse(event));
    }, url.searchParams.get('panelId'));
    streams.add(res);
    const keepalive = setInterval(() => {
      if (!res.destroyed && !res.writableEnded) res.write(': keepalive\n\n');
    }, KEEPALIVE_MS);
    keepalive.unref?.();
    const cleanup = () => {
      streams.delete(res);
      clearInterval(keepalive);
      subscription.unsubscribe();
    };
    res.once('close', cleanup);
    res.once('error', cleanup);
  }

  async function handleGlobal(req, res, url, body, send) {
    if (url.pathname === '/api/agent/config') {
      if (req.method === 'GET') {
        send(res, 200, configStore.publicView());
        return;
      }
      if (req.method === 'PUT' || req.method === 'POST') {
        send(res, 200, configStore.save(await body(req, 32768)));
        return;
      }
      send(res, 405, {error: '方法不支持'});
      return;
    }
    if (url.pathname === '/api/agent/config/test') {
      if (req.method !== 'POST') {
        send(res, 405, {error: '方法不支持'});
        return;
      }
      const input = await body(req, 32768);
      send(res, 200, await configStore.test(input));
      return;
    }
    send(res, 404, {error: '接口不存在'});
  }

  async function handleProject(req, res, projectId, sub, url, body, send) {
    if (!PROJECT_ID.test(projectId)) throw projectError('工程 ID 无效', 400);
    const operation = sub[0];
    if (operation === 'events' && req.method === 'GET') {
      serveEvents(req, res, projectId, url);
      return;
    }
    if (operation === 'chat' && req.method === 'POST') {
      const result = await chat(projectId, await body(req, 256 * 1024));
      send(res, 200, result);
      return;
    }
    if (operation === 'state' && req.method === 'GET') {
      send(res, 200, statePayload(projectId));
      return;
    }
    if (operation === 'tasks' && req.method === 'GET') {
      send(res, 200, {tasks: tasks(projectId)});
      return;
    }
    if (operation === 'approvals' && req.method === 'GET') {
      send(res, 200, {approvals: approvals(projectId)});
      return;
    }
    if (operation === 'approve' && req.method === 'POST') {
      const input = await body(req, 64 * 1024);
      send(res, 200, approve(projectId, input?.approvalId));
      return;
    }
    if (operation === 'reject' && req.method === 'POST') {
      const input = await body(req, 64 * 1024);
      send(res, 200, reject(projectId, input?.approvalId, input?.reason));
      return;
    }
    if (operation === 'tool-result' && req.method === 'POST') {
      const input = await body(req, 4 * 1024 * 1024);
      send(res, 200, executor.resolve(projectId, input));
      return;
    }
    const action = operation === 'task' ? sub[1] : operation;
    if (['pause', 'resume', 'cancel', 'rollback'].includes(action)) {
      if (req.method !== 'POST') {
        send(res, 405, {error: '方法不支持'});
        return;
      }
      const input = await body(req, 64 * 1024);
      if (action === 'pause') {
        send(res, 200, pause(projectId));
        return;
      }
      if (action === 'resume') {
        send(res, 200, resume(projectId));
        return;
      }
      if (action === 'cancel') {
        send(res, 200, cancel(projectId));
        return;
      }
      send(res, 200, await rollbackTask(projectId, input?.taskId ?? null));
      return;
    }
    send(res, 404, {error: '接口不存在'});
  }

  function shutdown() {
    if (lifetime.signal.aborted) return;
    for (const state of projects.values()) {
      const active = state.active;
      if (active) {
        active.cancelled = true;
        publish(state.projectId, 'task.cancelled', active.task.id, {status: 'cancelled', error: '智能体已停用'});
        const waiter = state.resumeWaiter;
        state.resumeWaiter = null;
        waiter?.();
        active.controller.abort(projectError('工作台已关闭'));
        for (const approval of [...state.approvals.values()]) approval.decide(false, '工作台已关闭');
      }
    }
    lifetime.abort(Error('智能体已停用'));
    executor.rejectAll(Error('工作台已关闭'));
    for (const res of streams) res.end();
    events.close();
  }

  return {
    handleGlobal,
    handleProject,
    shutdown,
    configStore,
    events,
    // Exposed for tests and headless callers.
    chat,
    pause,
    resume,
    cancel,
    rollbackTask,
    approve,
    reject,
    approvals,
    tasks,
    statePayload,
  };
}
