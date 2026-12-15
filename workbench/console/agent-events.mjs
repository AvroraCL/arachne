// 内置智能体的每工程事件总线：单调 seq、环形历史、JSONL 持久化与
// Last-Event-ID 补发。事件只包含工程修订号与工具摘要，绝不写入密钥或本机路径。
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';

const PROJECT_ID = /^[\w-]{1,100}$/;
const DEFAULT_HISTORY = 512;
const MAX_LOG_BYTES = 16 * 1024 * 1024;

export function createEvent(type, {taskId = null, project = null, payload = {}, seq = 0} = {}) {
  return {
    v: 1,
    id: 'evt-' + randomUUID().replaceAll('-', '').slice(0, 16),
    seq,
    ts: Date.now(),
    type,
    taskId,
    project,
    payload,
  };
}

export function formatSse(event) {
  return `id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function createProjectEventBus({project = '', logPath = null, historySize = DEFAULT_HISTORY} = {}) {
  const recent = [];
  let seq = 0;
  let logBytes = 0;
  const subscribers = new Set();

  function remember(event) {
    recent.push(event);
    while (recent.length > historySize) recent.shift();
  }

  function load() {
    if (!logPath) return;
    let text;
    try {
      text = fs.readFileSync(logPath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    logBytes = Buffer.byteLength(text);
    const lines = text.split('\n');
    let skipped = 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line);
        if (!event || typeof event.type !== 'string' || !Number.isSafeInteger(event.seq)) {
          skipped++;
          continue;
        }
        seq = Math.max(seq, event.seq);
        if (event.type.startsWith('executor.')) continue; // Never re-run legacy requests.
        remember(event);
      } catch {
        skipped++;
      }
    }
    if (skipped > 0) trimLog();
  }

  function trimLog() {
    if (!logPath) return;
    const content = recent.map(event => JSON.stringify(event)).join('\n') + (recent.length ? '\n' : '');
    try {
      fs.mkdirSync(path.dirname(logPath), {recursive: true});
      fs.writeFileSync(logPath, content);
      logBytes = Buffer.byteLength(content);
    } catch {
      // Best effort: persistence must never break live events.
    }
  }

  function append(event) {
    if (!logPath) return;
    const line = JSON.stringify(event) + '\n';
    try {
      fs.mkdirSync(path.dirname(logPath), {recursive: true});
      fs.appendFileSync(logPath, line);
      logBytes += Buffer.byteLength(line);
      if (logBytes > MAX_LOG_BYTES) trimLog();
    } catch {
      // Best effort persistence.
    }
  }

  function publish(type, {taskId = null, payload = {}} = {}) {
    const event = createEvent(type, {taskId, project, payload});
    event.seq = ++seq;
    remember(event);
    append(event);
    for (const entry of [...subscribers]) {
      if (entry.onEvent) {
        try {
          entry.onEvent(event);
        } catch {
          // A broken listener must not block other subscribers.
        }
      } else {
        if (entry.queue.length >= 1024) entry.queue.shift();
        entry.queue.push(event);
      }
    }
    return event;
  }

  // A UI instruction belongs to one live connection. It is neither an
  // activity log entry nor a replayable event, even after an SSE reconnect.
  function executor(panelId) {
    const entry = [...subscribers].reverse().find(item => !panelId || item.panelId === panelId);
    if (!entry) return null;
    return {
      signal: entry.connection.signal,
      send(type, taskId, payload) {
        entry.connection.signal.throwIfAborted();
        const event = createEvent(type, {taskId, project, payload, seq: ++seq});
        if (entry.onEvent) entry.onEvent(event);
        else entry.queue.push(event);
      },
    };
  }

  function subscribe(onEvent = null, panelId = null) {
    const entry = {panelId, connection: new AbortController(), queue: [], onEvent: typeof onEvent === 'function' ? onEvent : null};
    subscribers.add(entry);
    return {
      queue: entry.queue,
      drain() {
        return entry.queue.splice(0, entry.queue.length);
      },
      unsubscribe() {
        subscribers.delete(entry);
        entry.connection.abort(Error('智能体面板已断开'));
      },
    };
  }

  /** Events after lastSeq. null/undefined means "only new events". */
  function since(lastSeq) {
    if (lastSeq === null || lastSeq === undefined) return [];
    if (lastSeq <= 0) return recent.slice();
    return recent.filter(event => event.seq > lastSeq);
  }

  function recentEvents(limit = 256) {
    if (!limit || limit <= 0) return recent.slice();
    return recent.slice(-limit);
  }

  return {
    project,
    load,
    publish,
    subscribe,
    executor,
    since,
    recent: recentEvents,
    get lastSeq() {
      return seq;
    },
    get subscriberCount() {
      return subscribers.size;
    },
    close() {
      for (const entry of subscribers) entry.connection.abort(Error('服务已关闭'));
      subscribers.clear();
    },
  };
}

export function createAgentEvents({dataDir, historySize = DEFAULT_HISTORY} = {}) {
  if (!dataDir) throw Error('缺少智能体事件目录');
  const buses = new Map();
  const root = path.join(dataDir, 'agent', 'projects');

  function bus(projectId) {
    if (!PROJECT_ID.test(projectId)) throw Error('工程 ID 无效');
    let current = buses.get(projectId);
    if (current) return current;
    current = createProjectEventBus({
      project: projectId,
      logPath: path.join(root, projectId + '.jsonl'),
      historySize,
    });
    current.load();
    buses.set(projectId, current);
    return current;
  }

  function close() {
    for (const current of buses.values()) current.close();
    buses.clear();
  }

  return {bus, close};
}
