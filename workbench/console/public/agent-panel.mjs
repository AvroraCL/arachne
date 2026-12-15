// 内置智能体编辑器：对话、流式文本、工具卡片、任务时间线、审批与 Provider 设置。
// 通过每工程 SSE 接收任务事件，并作为浏览器执行器执行 ui_query / ui_run。
import {studio} from './studio-runtime.mjs';
import {createUIFlowHost, executeUIFlowRequest} from './ui-runner.mjs';

const EVENT_TYPES = [
  'task.created', 'task.stage', 'chat.message', 'assistant.delta',
  'tool.started', 'tool.finished', 'approval.requested', 'approval.resolved',
  'task.checkpoint', 'task.finished', 'task.failed', 'task.cancelled',
  'task.rolled_back', 'executor.request', 'executor.cancel', 'error',
];

const STATUS_TEXT = {
  idle: '空闲', planning: '规划中', executing: '执行中', observing: '观察中', verifying: '校验中',
  waiting_approval: '等待审批', paused: '已暂停', done: '已完成', failed: '失败', cancelled: '已取消',
};

const ACTIVE_STATUSES = new Set(['planning', 'executing', 'observing', 'verifying', 'waiting_approval', 'paused']);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function numberOr(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function truncate(text, length = 90) {
  const value = String(text ?? '');
  return value.length > length ? value.slice(0, length) + '…' : value;
}

export function createAgentEditor(ctx, bridge) {
  const {host, project} = ctx;
  host.classList.add('editor-agent');
  const panel = el('div', 'agent-panel');
  const toolbar = el('div', 'agent-toolbar');
  const statusBadge = el('span', 'agent-status');
  statusBadge.dataset.state = 'idle';
  statusBadge.textContent = '未连接';
  const taskSelect = el('select', 'agent-task-select');
  taskSelect.setAttribute('aria-label', '任务时间线');
  taskSelect.dataset.flow = 'agent.tasks';
  const newButton = el('button', 'agent-button', '新任务');
  newButton.type = 'button';
  const settingsButton = el('button', 'agent-button', '设置');
  settingsButton.type = 'button';
  toolbar.append(statusBadge, taskSelect, newButton, settingsButton);

  const actionBar = el('div', 'agent-actions');
  const pauseButton = el('button', 'agent-button', '暂停');
  pauseButton.type = 'button';
  const resumeButton = el('button', 'agent-button', '继续');
  resumeButton.type = 'button';
  const stopButton = el('button', 'agent-button', '停止');
  stopButton.type = 'button';
  const rollbackButton = el('button', 'agent-button', '回滚任务');
  rollbackButton.type = 'button';
  const revisionLabel = el('span', 'agent-meta');
  actionBar.append(pauseButton, resumeButton, stopButton, rollbackButton, revisionLabel);

  const transcript = el('div', 'agent-transcript');
  transcript.setAttribute('role', 'log');
  transcript.setAttribute('aria-live', 'polite');
  transcript.dataset.flow = 'agent.transcript';

  const approvalCard = el('div', 'agent-approval');
  approvalCard.hidden = true;
  const approvalTitle = el('strong', 'agent-approval-title', '需要审批');
  const approvalArgs = el('pre', 'agent-approval-args');
  const approvalButtons = el('div', 'agent-inline');
  const approveButton = el('button', 'agent-button agent-approve', '批准');
  approveButton.type = 'button';
  const rejectButton = el('button', 'agent-button agent-reject', '拒绝');
  rejectButton.type = 'button';
  approvalButtons.append(approveButton, rejectButton);
  approvalCard.append(approvalTitle, approvalArgs, approvalButtons);

  const composer = el('div', 'agent-composer');
  const input = el('textarea', 'agent-input');
  input.rows = 2;
  input.placeholder = '描述要在工程里修改的内容…（Enter 发送，Shift+Enter 换行）';
  input.setAttribute('aria-label', '给智能体的消息');
  input.dataset.flow = 'agent.input';
  const composerFooter = el('div', 'agent-composer-footer');
  const refsLabel = el('label', 'agent-check');
  const refsCheckbox = el('input');
  refsCheckbox.type = 'checkbox';
  refsCheckbox.checked = true;
  refsLabel.append(refsCheckbox, document.createTextNode(' 附带当前选择'));
  const localNotice = el('span', 'agent-meta');
  const sendButton = el('button', 'agent-button primary', '发送');
  sendButton.type = 'button';
  sendButton.dataset.flow = 'agent.send';
  composerFooter.append(refsLabel, localNotice, sendButton);
  composer.append(input, composerFooter);

  const notice = el('p', 'agent-notice');
  panel.append(toolbar, actionBar, transcript, approvalCard, composer, notice);
  host.append(panel);

  // Settings dialog is created once per editor instance.
  const dialog = el('dialog', 'agent-settings');
  dialog.setAttribute('aria-label', '智能体设置');
  const form = el('form');
  form.method = 'dialog';
  const dialogHeader = el('header');
  dialogHeader.append(el('strong', '', '智能体设置'), (() => {
    const close = el('button', 'agent-button', '关闭');
    close.type = 'button';
    close.onclick = () => dialog.close();
    return close;
  })());
  const dialogBody = el('div', 'agent-settings-body');
  const settingsStatus = el('p', 'agent-notice');

  function inputField(labelText, inputNode) {
    const label = el('label', 'agent-field');
    label.append(el('span', '', labelText), inputNode);
    return label;
  }
  const providerSelect = el('select');
  providerSelect.append(new Option('离线演示（只读）', 'demo'), new Option('OpenAI 兼容接口', 'openai-compatible'));
  const baseUrlInput = el('input');
  baseUrlInput.type = 'text';
  baseUrlInput.placeholder = 'http://127.0.0.1:8080/v1';
  const modelInput = el('input');
  modelInput.type = 'text';
  modelInput.placeholder = '模型名称';
  const apiKeyInput = el('input');
  apiKeyInput.type = 'password';
  apiKeyInput.autocomplete = 'off';
  const clearKeyLabel = el('label', 'agent-check');
  const clearKeyInput = el('input');
  clearKeyInput.type = 'checkbox';
  clearKeyLabel.append(clearKeyInput, document.createTextNode(' 清除已保存的 API key'));
  const temperatureInput = el('input');
  temperatureInput.type = 'number';
  temperatureInput.min = '0';
  temperatureInput.max = '2';
  temperatureInput.step = '0.1';
  const maxTokensInput = el('input');
  maxTokensInput.type = 'number';
  maxTokensInput.min = '0';
  maxTokensInput.step = '1';
  const maxStepsInput = el('input');
  maxStepsInput.type = 'number';
  maxStepsInput.min = '1';
  maxStepsInput.max = '256';
  maxStepsInput.step = '1';
  const timeoutInput = el('input');
  timeoutInput.type = 'number';
  timeoutInput.min = '1';
  timeoutInput.max = '600';
  timeoutInput.step = '1';
  const retriesInput = el('input');
  retriesInput.type = 'number';
  retriesInput.min = '0';
  retriesInput.max = '10';
  retriesInput.step = '1';
  const approvalSelect = el('select');
  approvalSelect.append(new Option('变更工具需审批（推荐）', 'mutations'), new Option('所有工具需审批', 'all'), new Option('无需审批', 'none'));
  const autoCheckpointLabel = el('label', 'agent-check');
  const autoCheckpointInput = el('input');
  autoCheckpointInput.type = 'checkbox';
  autoCheckpointLabel.append(autoCheckpointInput, document.createTextNode(' 任务开始时记录检查点'));
  const autoRollbackLabel = el('label', 'agent-check');
  const autoRollbackInput = el('input');
  autoRollbackInput.type = 'checkbox';
  autoRollbackLabel.append(autoRollbackInput, document.createTextNode(' 任务失败或取消时自动回滚'));
  dialogBody.append(
    inputField('提供者', providerSelect),
    inputField('接口地址（baseUrl）', baseUrlInput),
    inputField('模型', modelInput),
    inputField('API key', apiKeyInput),
    clearKeyLabel,
    inputField('temperature', temperatureInput),
    inputField('maxTokens（0 表示不发送）', maxTokensInput),
    inputField('最大步数', maxStepsInput),
    inputField('请求超时（秒）', timeoutInput),
    inputField('重试次数', retriesInput),
    inputField('审批模式', approvalSelect),
    autoCheckpointLabel,
    autoRollbackLabel,
    settingsStatus,
  );
  const dialogFooter = el('footer');
  const testButton = el('button', 'agent-button', '测试连接');
  testButton.type = 'button';
  const saveButton = el('button', 'agent-button primary', '保存');
  saveButton.type = 'button';
  const cancelButton = el('button', 'agent-button', '取消');
  cancelButton.type = 'button';
  cancelButton.onclick = () => dialog.close();
  dialogFooter.append(testButton, saveButton, cancelButton);
  form.append(dialogHeader, dialogBody, dialogFooter);
  dialog.append(form);
  panel.append(dialog);

  const executorBanner = el('div', 'agent-executor-banner');
  executorBanner.hidden = true;
  actionBar.after(executorBanner);

  let projectId = project.document?.id ?? null;
  const panelId = crypto.randomUUID();
  let activeRequest = null;
  let disposed = false;
  let source = null;
  let selectedTaskId = null;
  let lastSeq = 0;
  let loaded = false;
  let renderScheduled = false;
  let executorController = null;

  const seenSeq = new Set();
  const models = new Map();
  const tasksMeta = new Map();
  const taskOrder = [];

  function showNotice(text = '', tone = '') {
    notice.textContent = text;
    notice.dataset.tone = tone;
  }

  function getModel(taskId) {
    let model = models.get(taskId);
    if (!model) {
      model = {
        items: [],
        tools: new Map(),
        status: 'idle',
        stage: '',
        approval: null,
        checkpoint: null,
        tokens: null,
        step: 0,
        error: null,
      };
      models.set(taskId, model);
    }
    return model;
  }

  function setMeta(task) {
    if (!task?.id) return;
    tasksMeta.set(task.id, task);
    if (!taskOrder.includes(task.id)) taskOrder.push(task.id);
  }

  function currentTaskModel() {
    const taskId = selectedTaskId || taskOrder.at(-1) || null;
    return taskId ? getModel(taskId) : null;
  }

  function scheduleRender() {
    if (renderScheduled) return;
    renderScheduled = true;
    requestAnimationFrame(() => {
      renderScheduled = false;
      render();
    });
  }

  function applyEvent(event, {silent = false} = {}) {
    if (!event || typeof event.seq !== 'number' || seenSeq.has(event.seq)) return;
    seenSeq.add(event.seq);
    lastSeq = Math.max(lastSeq, event.seq);
    if (!silent) {
      if (event.type === 'executor.cancel') {
      if (event.payload.requestId === activeRequest) executorController?.abort(Error('任务已停止'));
      return;
    }
    if (event.type === 'executor.request') {
        void handleExecutorRequest(event);
        return;
      }
    }
    const taskId = event.taskId;
    if (!taskId) return;
    const payload = event.payload || {};
    if (event.type === 'task.created') {
      const meta = {id: taskId, goal: String(payload.goal || ''), status: 'planning', stage: 'planning', step: 0, createdAt: event.ts, updatedAt: event.ts, tokens: {promptTokens: 0, completionTokens: 0, totalTokens: 0}, checkpoint: null, error: null};
      setMeta(meta);
      getModel(taskId);
      if (!selectedTaskId) selectedTaskId = taskId;
    }
    const model = getModel(taskId);
    const meta = tasksMeta.get(taskId);
    switch (event.type) {
      case 'task.stage':
        if (payload.status) model.status = payload.status;
        if (payload.stage) model.stage = payload.stage;
        if (meta) {
          if (payload.status) meta.status = payload.status;
          if (payload.stage) meta.stage = payload.stage;
          meta.updatedAt = event.ts;
        }
        break;
      case 'chat.message': {
        const messageId = payload.messageId || null;
        let item = messageId ? model.items.find(entry => entry.kind === 'message' && entry.messageId === messageId) : null;
        if (item) {
          item.content = String(payload.content || '');
          item.streaming = false;
        } else {
          item = {kind: 'message', role: payload.role || 'assistant', content: String(payload.content || ''), steering: Boolean(payload.steering), messageId};
          model.items.push(item);
        }
        break;
      }
      case 'assistant.delta': {
        const messageId = payload.messageId || null;
        let item = messageId ? model.items.find(entry => entry.kind === 'message' && entry.messageId === messageId) : null;
        if (!item) {
          item = {kind: 'message', role: 'assistant', content: '', messageId, streaming: true};
          model.items.push(item);
        }
        item.content += String(payload.text || '');
        break;
      }
      case 'tool.started': {
        const call = {callId: payload.callId, tool: payload.tool, arguments: payload.arguments, status: 'running', startedAt: event.ts};
        model.tools.set(payload.callId, call);
        if (!model.items.some(entry => entry.kind === 'tool' && entry.callId === payload.callId)) {
          model.items.push({kind: 'tool', callId: payload.callId});
        }
        break;
      }
      case 'tool.finished': {
        let call = model.tools.get(payload.callId);
        if (!call) {
          call = {callId: payload.callId, tool: payload.tool || '', arguments: {}};
          model.tools.set(payload.callId, call);
          model.items.push({kind: 'tool', callId: payload.callId});
        }
        Object.assign(call, {
          tool: payload.tool || call.tool,
          status: 'done',
          ok: payload.ok !== false,
          content: payload.content || '',
          error: payload.error || '',
          durationMs: payload.durationMs ?? 0,
          rejected: Boolean(payload.rejected),
        });
        break;
      }
      case 'approval.requested':
        model.approval = payload;
        break;
      case 'approval.resolved':
        if (model.approval?.approvalId === payload.approvalId) model.approval = null;
        break;
      case 'task.checkpoint':
        model.checkpoint = payload;
        if (payload.revision !== undefined) model.items.push({kind: 'system', text: `任务检查点  r${payload.revision}`});
        break;
      case 'task.rolled_back':
        if (payload.ok) model.rolledBack = true;
        model.items.push({kind: 'system', text: payload.ok ? `已回滚 ${payload.undoneSteps ?? 0} 步` : `回滚失败：${payload.error || '未知错误'}`});
        break;
      case 'task.finished':
      case 'task.failed':
      case 'task.cancelled': {
        model.status = payload.status || model.status;
        model.error = payload.error || null;
        model.step = payload.step ?? model.step;
        model.tokens = payload.tokens || model.tokens;
        model.approval = null;
        for (const item of model.items) if (item.kind === 'message') item.streaming = false;
        if (meta) {
          meta.status = model.status;
          meta.error = model.error;
          meta.step = model.step;
          meta.tokens = model.tokens;
          meta.updatedAt = event.ts;
        }
        break;
      }
      case 'error':
        model.items.push({kind: 'system', text: '错误：' + (payload.message || '未知错误')});
        break;
      default:
        break;
    }
    if (!silent) scheduleRender();
  }

  function taskStatusText(taskId) {
    const model = taskId ? models.get(taskId) : null;
    const meta = taskId ? tasksMeta.get(taskId) : null;
    const status = model?.status || meta?.status || 'idle';
    return STATUS_TEXT[status] || status;
  }

  function renderTaskList() {
    const current = selectedTaskId;
    taskSelect.replaceChildren();
    if (!taskOrder.length) {
      taskSelect.append(new Option('暂无任务', ''));
      taskSelect.disabled = true;
      return;
    }
    taskSelect.disabled = false;
    for (const taskId of [...taskOrder].reverse()) {
      const meta = tasksMeta.get(taskId);
      const label = `${taskStatusText(taskId)}  ${truncate(meta?.goal || taskId, 26)}`;
      taskSelect.append(new Option(label, taskId));
    }
    if (current && taskOrder.includes(current)) taskSelect.value = current;
    else taskSelect.value = taskOrder.at(-1) || '';
  }

  function renderTranscript() {
    const taskId = selectedTaskId || taskOrder.at(-1) || null;
    const model = taskId ? models.get(taskId) : null;
    const nearBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 60;
    transcript.replaceChildren();
    if (!model) {
      transcript.append(el('p', 'agent-empty', '向智能体描述想在工程里完成的修改。修改会请求审批，并在任务开始前记录检查点。'));
      return;
    }
    for (const item of model.items) {
      if (item.kind === 'system') {
        transcript.append(el('div', 'agent-system', item.text));
        continue;
      }
      if (item.kind === 'tool') {
        const call = model.tools.get(item.callId);
        if (!call) continue;
        if (call.tool?.startsWith('plugin_')) {
          const labels = {plugin_find: '查找插件', plugin_info: '查看插件', plugin_execute: '运行插件', plugin_job: '核验任务'};
          const state = call.status === 'running' ? '处理中' : call.ok ? '完成' : '失败';
          const card = el('div', 'agent-tool-card', (labels[call.tool] ?? '插件') + '  ' + state);
          card.dataset.status = call.status === 'running' ? 'running' : call.ok ? 'ok' : 'error';
          transcript.append(card);
          continue;
        }
        const card = el('details', 'agent-tool-card');
        card.dataset.status = call.status === 'running' ? 'running' : call.ok ? 'ok' : 'error';
        card.open = call.status === 'running' || call.ok === false;
        const summary = el('summary');
        const title = call.status === 'running' ? `工具  ${call.tool}  运行中…` : `${call.ok ? '✓' : '✗'} 工具  ${call.tool}${call.durationMs ? '  ' + call.durationMs + ' ms' : ''}`;
        summary.textContent = title;
        card.append(summary);
        const argsPre = el('pre', 'agent-tool-args');
        argsPre.textContent = JSON.stringify(call.arguments ?? {}, null, 2);
        card.append(argsPre);
        if (call.status === 'done') {
          if (call.error) card.append(el('p', 'agent-tool-error', call.error));
          if (call.content) {
            const resultPre = el('pre', 'agent-tool-result');
            resultPre.textContent = truncate(call.content, 4000);
            card.append(resultPre);
          }
        }
        transcript.append(card);
        continue;
      }
      if (item.kind === 'message') {
        const bubble = el('div', `agent-message agent-message-${item.role === 'user' ? 'user' : 'assistant'}`);
        const who = el('span', 'agent-message-role', item.role === 'user' ? (item.steering ? '你（补充）' : '你') : '智能体');
        const body = el('div', 'agent-message-body', item.content + (item.streaming ? '▌' : ''));
        bubble.append(who, body);
        transcript.append(bubble);
      }
    }
    if (!model.items.length) {
      transcript.append(el('p', 'agent-empty', '任务已创建，等待模型响应…'));
    }
    if (nearBottom || model.status === 'executing' || model.status === 'planning') transcript.scrollTop = transcript.scrollHeight;
  }

  function renderApproval() {
    const model = currentTaskModel();
    const approval = model?.approval;
    if (!approval) {
      approvalCard.hidden = true;
      approvalCard.dataset.approvalId = '';
      return;
    }
    approvalCard.hidden = false;
    approvalCard.dataset.approvalId = approval.approvalId;
    const scope = approval.revision == null ? '只读' : '修改 r' + approval.revision;
    approvalTitle.textContent = '需要审批　' + approval.tool + '（' + scope + '）';
    approvalArgs.textContent = JSON.stringify(approval.arguments ?? {}, null, 2);
    approveButton.disabled = false;
    rejectButton.disabled = false;
  }

  function renderToolbar() {
    const taskId = selectedTaskId || taskOrder.at(-1) || null;
    const model = taskId ? models.get(taskId) : null;
    const status = model?.status || 'idle';
    statusBadge.dataset.state = status;
    statusBadge.textContent = STATUS_TEXT[status] || status;
    const active = ACTIVE_STATUSES.has(status);
    pauseButton.disabled = !active || status === 'paused' || status === 'waiting_approval';
    resumeButton.disabled = status !== 'paused';
    stopButton.disabled = !active;
    rollbackButton.disabled = !model?.checkpoint || active || !!model.rolledBack;
    const doc = project.document;
    const meta = taskId ? tasksMeta.get(taskId) : null;
    const step = model?.step || meta?.step || 0;
    revisionLabel.textContent = doc ? `工程 r${doc.revision}  步骤 ${step}` : `步骤 ${step}`;
    if (ctx.title) ctx.title.textContent = doc ? `r${doc.revision}　智能体` : '智能体';
  }

  function render() {
    renderTaskList();
    renderTranscript();
    renderApproval();
    renderToolbar();
  }

  function refsPayload() {
    const doc = project.document;
    if (!doc) return undefined;
    if (!refsCheckbox.checked) return undefined;
    return {
      workspace: ctx.workspaceName,
      slot: doc.source?.material ?? null,
      layerId: project.layerId ?? null,
      revision: doc.revision,
    };
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: {'Content-Type': 'application/json', ...(options.headers || {})},
    });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok) throw Error(data?.error || data?.message || `请求失败 (${response.status})`);
    return data;
  }

  async function loadState() {
    const id = projectId;
    if (!projectId) {
      source?.close?.();
      source = null;
      loaded = false;
      render();
      return;
    }
    try {
      const data = await api('/api/projects/' + encodeURIComponent(projectId) + '/agent/state');
      if (disposed || projectId !== id) return;
      loaded = true;
      if (data.config) localNotice.textContent = data.config.provider === 'demo' ? '离线演示（只读）' : (data.config.model ? '模型：' + data.config.model : '未配置模型');
      for (const event of data.events || []) applyEvent(event, {silent: true});
      for (const task of data.tasks || []) {
        setMeta({...task});
        const model = getModel(task.id);
        model.status = task.status || model.status;
        model.stage = task.stage || model.stage;
        model.step = task.step ?? model.step;
        model.tokens = task.tokens || model.tokens;
        model.checkpoint = task.checkpoint || model.checkpoint;
        model.error = task.error || model.error;
        if (!model.items.some(item => item.kind === 'message')) {
          for (const message of task.messages || []) {
            model.items.push({kind: 'message', role: message.role, content: message.content, steering: Boolean(message.steering), messageId: message.messageId});
          }
        }
      }
      for (const approval of data.approvals || []) {
        const model = getModel(approval.taskId);
        if (!model.approval) model.approval = approval;
      }
      if (data.task?.id) selectedTaskId = data.task.id;
      else if (!selectedTaskId && taskOrder.length) selectedTaskId = taskOrder.at(-1);
      connectEvents();
      render();
    } catch (error) {
      if (disposed || projectId !== id) return;
      showNotice('无法读取智能体状态：' + error.message, 'error');
      connectEvents();
      render();
    }
  }

  function closeEvents() {
    if (source) {
      source.close();
      source = null;
    }
  }

  function connectEvents() {
    closeEvents();
    if (!projectId) return;
    const target = new EventSource('/api/projects/' + encodeURIComponent(projectId) + '/agent/events?panelId=' + panelId + '&since=' + lastSeq);
    source = target;
    const receive = message => {
      if (source !== target) return;
      try {
        const event = JSON.parse(message.data);
        if (event && event.type) receiveEvent(event);
      } catch {
        // ignore malformed frames
      }
    };
    for (const type of EVENT_TYPES) target.addEventListener(type, receive);
    target.onmessage = receive;
    target.onopen = () => {
      if (source === target) statusBadge.title = '已连接本机智能体事件流';
    };
    target.onerror = () => {
      if (source !== target) return;
      executorController?.abort(Error('连接已断开'));
      statusBadge.title = '事件流已断开，正在重连…';
    };
  }

  function receiveEvent(event) {
    if (!event || typeof event.seq !== 'number' || seenSeq.has(event.seq)) return;
    if (event.type === 'executor.cancel') {
      if (event.payload.requestId === activeRequest) executorController?.abort(Error('任务已停止'));
      return;
    }
    if (event.type === 'executor.request') {
      seenSeq.add(event.seq);
      lastSeq = Math.max(lastSeq, event.seq);
      void handleExecutorRequest(event);
      return;
    }
    applyEvent(event);
  }

  function setExecutorBanner(text) {
    executorBanner.textContent = text;
    executorBanner.hidden = !text;
  }

  async function handleExecutorRequest(event) {
    const payload = event.payload || {};
    const requestId = payload.requestId;
    const tool = payload.tool;
    const args = payload.arguments && typeof payload.arguments === 'object' ? payload.arguments : {};
    const ownerProject = projectId;
    const reply = async result => {
      try {
        await fetch('/api/projects/' + encodeURIComponent(ownerProject) + '/agent/tool-result', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({requestId, panelId, result}),
        });
      } catch {
        // The service expires abandoned executor requests.
      }
    };
    if (!projectId || !requestId) return;
    if (project.document?.id !== projectId) {
      await reply({passed: false, error: '工程已切换'});
      return;
    }
    if (studio.agentAccess === 'off') {
      await reply({passed: false, error: '工作台已禁止智能体操作界面'});
      return;
    }
    if (studio.agentAccess === 'read' && tool !== 'ui_query') {
      await reply({passed: false, error: '工作台仅允许智能体查询界面'});
      return;
    }
    const uiContext = bridge?.agentUiContext?.();
    if (!uiContext) {
      await reply({passed: false, error: '界面执行上下文不可用'});
      return;
    }
    let host;
    try {
      host = createUIFlowHost(uiContext);
    } catch (error) {
      await reply({passed: false, error: error.message});
      return;
    }
    if (tool === 'ui_query') {
      setExecutorBanner('智能体正在查询界面控件…');
      try {
        const result = await executeUIFlowRequest({host, context: uiContext, req: {action: 'query', prefix: args.prefix || ''}});
        await reply(result);
      } catch (error) {
        await reply({passed: false, error: error.message});
      } finally {
        setExecutorBanner('');
      }
      return;
    }
    if (tool === 'ui_run') {
      if (executorController) {
        await reply({passed: false, error: '另一个界面操作正在执行'});
        return;
      }
      const controller = new AbortController();
      activeRequest = requestId;
      executorController = controller;
      const onKey = keyEvent => {
        if (keyEvent.key !== 'Escape') return;
        keyEvent.preventDefault();
        keyEvent.stopImmediatePropagation();
        controller.abort(Error('用户已中止回放'));
      };
      window.addEventListener('keydown', onKey, true);
      setExecutorBanner('智能体正在操作界面  Esc 中止');
      try {
        const result = await executeUIFlowRequest({
          host,
          context: uiContext,
          req: {action: 'run', script: args.script, teach: Boolean(args.teach), speed: args.speed ?? 1, revision: args.revision},
          signal: controller.signal,
          onProgress: (step, total, stepInfo) => {
            if (!step) setExecutorBanner('智能体正在操作界面  Esc 中止');
            else setExecutorBanner(`智能体正在操作界面  Esc 中止  第 ${step}/${total} 步${stepInfo?.caption ? '：' + stepInfo.caption : ''}`);
          },
        });
        await reply(result);
      } catch (error) {
        await reply({passed: false, error: error.message || String(error)});
      } finally {
        window.removeEventListener('keydown', onKey, true);
        activeRequest = null;
        executorController = null;
        setExecutorBanner('');
      }
    }
  }

  async function send() {
    const message = input.value.trim();
    if (!message) return;
    if (!projectId) {
      showNotice('请先打开工程', 'error');
      return;
    }
    sendButton.disabled = true;
    showNotice('');
    try {
      const result = await api('/api/projects/' + encodeURIComponent(projectId) + '/agent/chat', {
        method: 'POST',
        body: JSON.stringify({message, panelId, refs: refsPayload()}),
      });
      input.value = '';
      if (result?.taskId) {
        selectedTaskId = result.taskId;
        if (!tasksMeta.has(result.taskId)) setMeta({id: result.taskId, goal: message, status: 'planning'});
      }
      render();
    } catch (error) {
      showNotice(error.message, 'error');
    } finally {
      sendButton.disabled = false;
      input.focus();
    }
  }

  async function taskAction(action) {
    if (!projectId) return;
    try {
      showNotice('');
      if (action === 'cancel') executorController?.abort(Error('任务已停止'));
      const params = action === 'rollback' ? {taskId: selectedTaskId || taskOrder.at(-1)} : {};
      await api('/api/projects/' + encodeURIComponent(projectId) + '/agent/task/' + action, {method: 'POST', body: JSON.stringify(params)});
    } catch (error) {
      showNotice(error.message, 'error');
    }
  }

  async function decideApproval(approve) {
    const approvalId = approvalCard.dataset.approvalId;
    if (!approvalId || !projectId) return;
    approveButton.disabled = true;
    rejectButton.disabled = true;
    try {
      await api('/api/projects/' + encodeURIComponent(projectId) + '/agent/' + (approve ? 'approve' : 'reject'), {
        method: 'POST',
        body: JSON.stringify({approvalId, ...(approve ? {} : {reason: '用户在智能体面板拒绝'})}),
      });
      approvalCard.hidden = true;
    } catch (error) {
      showNotice(error.message, 'error');
      approveButton.disabled = false;
      rejectButton.disabled = false;
    }
  }

  function collectSettings() {
    const payload = {
      provider: providerSelect.value,
      baseUrl: baseUrlInput.value.trim(),
      model: modelInput.value.trim(),
      temperature: numberOr(temperatureInput.value, 0.2),
      maxTokens: Math.round(numberOr(maxTokensInput.value, 0)),
      maxSteps: Math.round(numberOr(maxStepsInput.value, 24)),
      timeoutS: numberOr(timeoutInput.value, 120),
      retries: Math.round(numberOr(retriesInput.value, 2)),
      approvalMode: approvalSelect.value,
      approvalTimeoutS: 300,
      autoCheckpoint: autoCheckpointInput.checked,
      autoRollback: autoRollbackInput.checked,
    };
    const apiKey = apiKeyInput.value.trim();
    if (apiKey) payload.apiKey = apiKey;
    if (clearKeyInput.checked) payload.clearApiKey = true;
    return payload;
  }

  async function openSettings() {
    settingsStatus.textContent = '正在读取配置…';
    dialog.showModal();
    try {
      const config = await api('/api/agent/config');
      providerSelect.value = config.provider || 'demo';
      baseUrlInput.value = config.baseUrl || '';
      modelInput.value = config.model || '';
      apiKeyInput.value = '';
      apiKeyInput.placeholder = config.apiKeySet ? `已设置：${config.apiKeyMask}（留空保持不变）` : '未设置';
      clearKeyInput.checked = false;
      temperatureInput.value = String(config.temperature ?? 0.2);
      maxTokensInput.value = String(config.maxTokens ?? 0);
      maxStepsInput.value = String(config.maxSteps ?? 24);
      timeoutInput.value = String(config.timeoutS ?? 120);
      retriesInput.value = String(config.retries ?? 2);
      approvalSelect.value = config.approvalMode || 'mutations';
      autoCheckpointInput.checked = config.autoCheckpoint !== false;
      autoRollbackInput.checked = config.autoRollback === true;
      settingsStatus.textContent = '';
    } catch (error) {
      settingsStatus.textContent = '读取配置失败：' + error.message;
    }
  }

  async function testSettings() {
    settingsStatus.textContent = '正在测试连接…';
    try {
      const result = await api('/api/agent/config/test', {method: 'POST', body: JSON.stringify(collectSettings())});
      settingsStatus.textContent = result.ok
        ? `✓ 连接成功（${result.latencyMs} ms）${result.model ? '  ' + result.model : ''}${result.reply ? '：' + result.reply : ''}`
        : '✗ ' + (result.error || '连接失败');
    } catch (error) {
      settingsStatus.textContent = '✗ ' + error.message;
    }
  }

  async function saveSettings() {
    settingsStatus.textContent = '正在保存…';
    try {
      const config = await api('/api/agent/config', {method: 'PUT', body: JSON.stringify(collectSettings())});
      apiKeyInput.value = '';
      apiKeyInput.placeholder = config.apiKeySet ? `已设置：${config.apiKeyMask}（留空保持不变）` : '未设置';
      clearKeyInput.checked = false;
      localNotice.textContent = config.provider === 'demo' ? '离线演示（只读）' : (config.model ? '模型：' + config.model : '未配置模型');
      settingsStatus.textContent = '已保存';
      setTimeout(() => {
        if (dialog.open) dialog.close();
      }, 350);
    } catch (error) {
      settingsStatus.textContent = '保存失败：' + error.message;
    }
  }

  // Event wiring.
  taskSelect.onchange = () => {
    selectedTaskId = taskSelect.value || null;
    render();
  };
  newButton.onclick = () => {
    selectedTaskId = null;
    input.focus();
    render();
  };
  settingsButton.onclick = () => void openSettings();
  pauseButton.onclick = () => void taskAction('pause');
  resumeButton.onclick = () => void taskAction('resume');
  stopButton.onclick = () => void taskAction('cancel');
  rollbackButton.onclick = () => void taskAction('rollback');
  sendButton.onclick = () => void send();
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void send();
    }
  });
  approveButton.onclick = () => void decideApproval(true);
  rejectButton.onclick = () => void decideApproval(false);
  testButton.onclick = () => void testSettings();
  saveButton.onclick = () => void saveSettings();

  const unsubscribe = project.subscribe(() => {
    const nextId = project.document?.id ?? null;
    if (nextId !== projectId) {
      projectId = nextId;
      closeEvents();
      if (executorController) executorController.abort(Error('工程已切换'));
      models.clear();
      tasksMeta.clear();
      taskOrder.length = 0;
      seenSeq.clear();
      lastSeq = 0;
      selectedTaskId = null;
      loaded = false;
      void loadState();
    } else {
      renderToolbar();
    }
  });

  // Initial load is scheduled after the editor tree is mounted.
  void loadState();

  return {
    kind: 'agent',
    sync() {
      renderToolbar();
    },
    getState() {
      return {selectedTaskId};
    },
    dispose() {
      disposed = true;
      unsubscribe?.();
      closeEvents();
      if (executorController) executorController.abort(Error('编辑器已关闭'));
      panel.remove();
    },
  };
}
