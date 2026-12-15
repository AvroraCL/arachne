// 浏览器执行器桥：服务端把需要真实界面执行的工具请求通过工程事件流下发，
// 浏览器面板执行后用 POST tool-result 回传同一 requestId。借鉴 ui-channel 模式，
// 只接受已订阅该工程事件流的页面，不做跨工程投递。
import {randomUUID} from 'node:crypto';

const PROJECT_ID = /^[\w-]{1,100}$/;

export function createAgentBridge({timeoutMs = 180_000} = {}) {
  const pending = new Map();

  function request(projectId, bus, {tool, arguments: args = {}, taskId = null, panelId = null, signal, timeoutMs: customTimeout} = {}) {
    if (!PROJECT_ID.test(projectId)) return Promise.reject(Object.assign(Error('工程 ID 无效'), {status: 400}));
    const target = bus?.executor(panelId);
    if (!target) {
      return Promise.reject(Error('智能体面板未连接：请打开当前工程的「智能体」编辑器后再尝试界面操作'));
    }
    const requestId = 'exec-' + randomUUID().replaceAll('-', '').slice(0, 16);
    return new Promise((resolve, reject) => {
      const limit = Math.max(1000, Number(customTimeout) || timeoutMs);
      const finish = (error, result) => {
        if (!pending.has(requestId)) return;
        pending.delete(requestId);
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
        target.signal.removeEventListener('abort', disconnected);
        if (error && !target.signal.aborted) {
          try { target.send('executor.cancel', taskId, {requestId}); } catch { /* already disconnected */ }
        }
        if (error) reject(error);
        else resolve(result);
      };
      const disconnected = () => finish(target.signal.reason);
      const onAbort = () => finish(signal?.reason || Error('操作已取消'));
      const timer = setTimeout(() => finish(Error('浏览器执行超时：页面可能已切换或忙碌')), limit);
      timer.unref?.();
      if (signal?.aborted) {
        finish(signal.reason || Error('操作已取消'));
        return;
      }
      signal?.addEventListener?.('abort', onAbort, {once: true});
      target.signal.addEventListener('abort', disconnected, {once: true});
      pending.set(requestId, {projectId, panelId, finish});
      try {
        target.send('executor.request', taskId, {requestId, tool, arguments: args});
      } catch (error) {
        finish(error);
      }
    });
  }

  function resolve(projectId, input) {
    if (!PROJECT_ID.test(projectId)) throw Object.assign(Error('工程 ID 无效'), {status: 400});
    const requestId = input?.requestId;
    if (typeof requestId !== 'string' || !requestId) throw Object.assign(Error('缺少 requestId'), {status: 400});
    const item = pending.get(requestId);
    if (!item || item.projectId !== projectId || (item.panelId && item.panelId !== input.panelId)) throw Object.assign(Error('执行请求已失效'), {status: 409});
    const result = input?.result && typeof input.result === 'object' ? input.result : {passed: false, error: '浏览器未返回有效结果'};
    item.finish(null, result);
    return {ok: true, requestId};
  }

  function rejectProject(projectId, error) {
    for (const [requestId, item] of [...pending]) {
      if (item.projectId === projectId) item.finish(error);
    }
  }

  function rejectAll(error) {
    for (const item of [...pending.values()]) item.finish(error);
  }

  function pendingFor(projectId) {
    return [...pending.entries()].filter(([, item]) => item.projectId === projectId).map(([requestId]) => requestId);
  }

  return {request, resolve, rejectProject, rejectAll, pendingFor};
}
