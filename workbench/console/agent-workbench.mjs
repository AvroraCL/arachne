// 智能体工具访问工作台既有 HTTP API 的同进程回环客户端。
// 发送 x-arachne-client: arachne-cli 头以复用修订检查、回执与「跟随智能体」通知。
import fs from 'node:fs';
import path from 'node:path';

const CLI_HEADERS = {'x-arachne-client': 'arachne-cli'};

function errorFrom(status, payload, text) {
  const error = Error(
    payload?.message || payload?.error || (typeof payload === 'string' ? payload : text?.slice(0, 300)) || `工作台请求失败 (${status})`,
  );
  error.status = status;
  error.code = payload?.code;
  error.details = payload?.details ?? (payload?.currentRevision !== undefined ? {currentRevision: payload.currentRevision} : undefined);
  error.payload = payload;
  return error;
}

export function createWorkbenchClient({
  baseUrl,
  dataDir,
  version = '',
  buildId = null,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!baseUrl) throw Error('缺少工作台地址');
  if (!dataDir) throw Error('缺少工作台数据目录');
  const root = baseUrl.replace(/\/+$/, '');
  let resolvedData;
  try {
    resolvedData = fs.realpathSync(dataDir);
  } catch {
    resolvedData = path.resolve(dataDir);
  }

  async function request(method, pathname, {body, headers = {}, timeoutS = 60} = {}) {
    const init = {
      method,
      headers: {...CLI_HEADERS, ...(body !== undefined ? {'Content-Type': 'application/json'} : {}), ...headers},
      signal: AbortSignal.timeout(Math.max(1, timeoutS) * 1000),
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    let response;
    try {
      response = await fetchImpl(root + pathname, init);
    } catch (error) {
      throw Object.assign(Error(`无法连接本机工作台：${error.message}`), {status: 0});
    }
    const text = await response.text();
    let payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    }
    if (!response.ok) throw errorFrom(response.status, payload, text);
    return payload;
  }

  const get = (pathname, options) => request('GET', pathname, options);
  const post = (pathname, body, options) => request('POST', pathname, {...options, body});

  return {
    getProject(id) {
      return get(`/api/projects/${encodeURIComponent(id)}`);
    },
    async getRevision(id) {
      const result = await get(`/api/projects/${encodeURIComponent(id)}?fields=revision`);
      if (!Number.isSafeInteger(result?.revision)) throw Error('工作台未返回工程修订号');
      return result.revision;
    },
    getHistory(id) {
      return get(`/api/projects/${encodeURIComponent(id)}/paint/history`);
    },
    undo(id, revision, steps = 1) {
      return post(`/api/projects/${encodeURIComponent(id)}/paint/undo?receipt=1`, {revision, steps});
    },
    materialCommand(id, command) {
      return post('/api/cli/material', {
        project: id,
        data: resolvedData,
        version,
        buildId,
        request: command,
      }, {timeoutS: 120});
    },
    commands(id, revision, operations) {
      return post(`/api/projects/${encodeURIComponent(id)}/paint/commands?receipt=1`, {revision, operations});
    },
    partEdit(id, requestBody) {
      return post(`/api/projects/${encodeURIComponent(id)}/part-edit`, requestBody, {timeoutS: 120});
    },
    text(id, body) {
      return post(`/api/projects/${encodeURIComponent(id)}/paint/text?receipt=1`, body);
    },
    listJobs(id) {
      return get(`/api/projects/${encodeURIComponent(id)}/jobs`);
    },
    getJob(id, jobId) {
      return get(`/api/projects/${encodeURIComponent(id)}/jobs/${encodeURIComponent(jobId)}`);
    },
    readJobLog(id, jobId) {
      return get(`/api/projects/${encodeURIComponent(id)}/jobs/${encodeURIComponent(jobId)}/log`);
    },
    preview(id, revision, requestId) {
      return post(`/api/projects/${encodeURIComponent(id)}/paint/preview`, {revision, requestId});
    },
  };
}
