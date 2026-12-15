// 共享的 UI 脚本执行宿主：供外部 CLI 协作会话（ui-session）与内置智能体
// 浏览器执行器复用同一套语义控件目录、校验与回放逻辑。
import {controls} from './ui-controls.mjs';
import {playFlow, validateFlow} from './ui-flow.mjs';

let flowOwner = null;

/** Only one UI script may drive the live workbench at a time. */
export function claimUIFlow(owner) {
  if (flowOwner) throw Error('另一个界面操作正在执行，请稍候再试');
  flowOwner = owner;
  return () => {
    if (flowOwner === owner) flowOwner = null;
  };
}

export function uiFlowOwner() {
  return flowOwner;
}

export function createUIFlowHost(context, driver) {
  return controls(context, driver);
}

/** Execute one v1 UI script request against the live workbench page. */
export async function executeUIFlowRequest({host, context, req, signal, onProgress}) {
  const state = host.snapshot();
  if (req?.action === 'query') {
    return {passed: true, ...state, controls: host.query(req.prefix ?? '')};
  }
  if (req?.action === 'record' || req?.action === 'stop') {
    return {passed: false, error: '内置智能体不支持操作录制，请使用外部 CLI 的 ui record'};
  }
  if (req?.action !== 'run' && req?.action !== 'resume') {
    return {passed: false, error: '未知请求'};
  }
  if (context.editing?.()) throw Error('请先完成当前编辑');
  if (document.hidden || document.querySelector('dialog[open]')) throw Error('请将工作台切至前台并关闭对话框');
  if (!(req.speed >= 0.1 && req.speed <= 8)) throw Error('无效的回放速度');
  const script = validateFlow(req.script);
  if (req.revision != null && req.revision !== state.revision) throw Error('工程修订不符');
  const release = claimUIFlow('agent-ui');
  try {
    const result = await playFlow(script, host, {
      signal,
      start: 0,
      progress: (index, step) => {
        try {
          onProgress?.(index + 1, script.steps.length, step);
        } catch {
          // Progress display must never interrupt playback.
        }
      },
    });
    return result;
  } finally {
    release();
    try {
      onProgress?.(0, script.steps.length, null);
    } catch {
      // ignore
    }
  }
}
