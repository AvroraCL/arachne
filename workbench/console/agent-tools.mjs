// 内置智能体工具：复用 Arachne 既有的 CLI 回执、制作命令、部件编辑与 UI 脚本能力。
// 所有变更工具都会显式传入当前修订号；修订冲突原样回传模型，不自动重试覆盖用户编辑。
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';

const PROJECT_ID = /^[\w-]{1,100}$/;
const MAX_TOOL_CONTENT = 48_000;

const COLOR = /^#[0-9a-fA-F]{6}$/;

function fail(message) {
  throw Object.assign(Error(message), {status: 400});
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clampText(text) {
  return text.length > MAX_TOOL_CONTENT ? text.slice(0, MAX_TOOL_CONTENT) + '\n…（内容已截断）' : text;
}

function json(value) {
  return clampText(JSON.stringify(value, null, 2));
}

function asObject(value, name) {
  if (!isPlainObject(value)) fail(`${name} 必须是对象`);
  return value;
}

function optionalString(value, name, max = 512) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > max) fail(`${name} 必须是字符串`);
  const text = value.trim();
  return text || undefined;
}

function requireString(value, name, max = 512) {
  const text = optionalString(value, name, max);
  if (!text) fail(`缺少 ${name}`);
  return text;
}

function optionalNumber(value, name, min, max) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) fail(`${name} 超出有效范围`);
  return value;
}

function requireNumber(value, name, min, max) {
  const number = optionalNumber(value, name, min, max);
  if (number === undefined) fail(`缺少 ${name}`);
  return number;
}

function stringList(value, name, {max = 128, min = 1} = {}) {
  if (!Array.isArray(value) || value.length < min || value.length > max) fail(`${name} 必须是 ${min}–${max} 项数组`);
  return value.map(item => {
    if (typeof item !== 'string' || !item.trim() || item.length > 256) fail(`${name} 包含无效名称`);
    return item.trim();
  });
}

function materialPatch(args, requireChange = true) {
  const out = {};
  if (args.color !== undefined) {
    if (typeof args.color !== 'string' || !COLOR.test(args.color)) fail('color 必须是 #RRGGBB');
    out.color = args.color;
  }
  const metallic = optionalNumber(args.metallic, 'metallic', 0, 1);
  if (metallic !== undefined) out.metallic = metallic;
  const roughness = optionalNumber(args.roughness, 'roughness', 0, 1);
  if (roughness !== undefined) out.roughness = roughness;
  if (requireChange && !Object.keys(out).length) fail('至少提供 color、metallic 或 roughness 之一');
  return out;
}

function summarizeProject(doc) {
  const paint = doc?.paint || {};
  const slots = {};
  if (isPlainObject(paint)) {
    const primary = doc?.source?.material || 'main';
    const summarizeStack = stack => ({
      layers: Array.isArray(stack?.layers) ? stack.layers.length : 0,
      base: stack?.base ? {color: stack.base.color, metallic: stack.base.metallic, roughness: stack.base.roughness} : undefined,
      materialGraph: Boolean(stack?.materialGraph),
    });
    if (doc?.workflowType === 'pbr_paint') {
      slots[primary] = summarizeStack(paint);
      for (const [name, stack] of Object.entries(paint.textureSets || {})) slots[name] = summarizeStack(stack);
    }
  }
  const imageDocuments = Object.entries(paint.imageDocuments || {}).map(([id, document]) => ({
    id,
    name: document?.name,
    width: document?.width,
    height: document?.height,
    layers: Array.isArray(document?.layers) ? document.layers.length : 0,
  }));
  return {
    id: doc?.id,
    name: doc?.name,
    revision: doc?.revision,
    workflowType: doc?.workflowType,
    updated: doc?.updated,
    source: doc?.source ? {format: doc.source.format, material: doc.source.material} : undefined,
    layers: Array.isArray(paint.layers) ? paint.layers.length : 0,
    slots,
    imageDocuments,
  };
}

const READ_CLI = [
  ['material', ['inspect', 'slots', 'layers', 'preview']],
  ['project', ['history', 'list']],
  ['part', ['list']],
  ['render', ['status', 'objects']],
  ['ui', ['guide', 'status']],
  ['check', []],
  ['layout', []],
  ['view', []],
  ['guide', []],
];
const MUTATE_CLI = [
  ['material', ['set', 'layer', 'fill']],
  ['project', ['undo', 'redo', 'checkpoint']],
];
const FORBIDDEN_CLI_FLAG = /^--(data-dir|project|json|brief|default-output|output|from|request|text-json|placement-json|regions|archive|file|if-revision)(=|$)/;

export function classifyCli(argv) {
  if (!Array.isArray(argv) || !argv.length || argv.length > 64) fail('cli_run 需要 1–64 个参数的 argv 数组');
  const args = argv.map(item => {
    if (typeof item !== 'string' || !item || item.length > 4096 || item.includes('\0')) fail('cli_run 参数无效');
    if (FORBIDDEN_CLI_FLAG.test(item)) fail('cli_run 不允许覆盖该参数：' + item.split('=')[0]);
    return item;
  });
  const match = table => table.some(([command, subcommands]) => args[0] === command && (!subcommands.length || subcommands.includes(args[1])));
  if (match(READ_CLI)) return {risk: 'read', argv: args};
  if (match(MUTATE_CLI)) return {risk: 'mutate', argv: args};
  fail('cli_run 不允许该子命令；可用：material inspect/slots/layers/preview/set/layer/fill、project history/list/undo/redo/checkpoint、part list、render status/objects、check、layout、view、guide、ui guide/status');
}

function runCliProcess(spawnImpl, executable, args, {cwd, env, timeoutMs = 90_000, signal}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(executable, args, {cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      if (error) reject(error);
      else resolve(result);
    };
    const onAbort = () => {
      child.kill?.();
      finish(signal.reason || Error('CLI 执行已取消'));
    };
    const timer = setTimeout(() => {
      child.kill?.();
      finish(Error('CLI 执行超时'));
    }, timeoutMs);
    timer.unref?.();
    signal?.addEventListener?.('abort', onAbort, {once: true});
    const collect = (target, chunk) => {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) {
        child.kill?.();
        finish(Error('CLI 输出超出大小限制'));
        return target;
      }
      return target + chunk.toString('utf8');
    };
    child.stdout?.on('data', chunk => {
      stdout = collect(stdout, chunk);
    });
    child.stderr?.on('data', chunk => {
      stderr = collect(stderr, chunk);
    });
    child.on('error', error => finish(Error('无法启动 arachne CLI：' + error.message)));
    child.on('close', (code, signalName) => finish(null, {code, signal: signalName, stdout, stderr}));
  });
}

export function createAgentTools({workbench, bridge, cliPath = '', dataDir = '', env = process.env, spawnImpl = spawn, pluginTools = null} = {}) {
  if (!workbench) throw Error('缺少工作台客户端');
  if (!bridge) throw Error('缺少浏览器执行器桥');

  const definitions = [
    ...(pluginTools?.definitions ?? []),
    {
      name: 'project_status',
      description: '读取当前工程摘要：名称、修订号、workflowType、主材质槽与各纹理集层数、图像文档列表。只读。',
      parameters: {type: 'object', properties: {}},
    },
    {
      name: 'material_inspect',
      description: '查询材质槽与图层信息（对应 arachne material inspect），可限定 slot、layer 或 object。只读。',
      parameters: {
        type: 'object',
        properties: {
          slot: {type: 'string', description: '材质槽名称，省略则返回全部'},
          layer: {type: 'string', description: '图层名称或 ID 过滤'},
          object: {type: 'string', description: '物体名称过滤'},
        },
      },
    },
    {
      name: 'project_history',
      description: '读取工程撤销/重做历史记录与当前修订号。只读。',
      parameters: {type: 'object', properties: {}},
    },
    {
      name: 'jobs_status',
      description: '查询后台作业（预览/渲染/导出）列表或单个作业状态。只读。',
      parameters: {
        type: 'object',
        properties: {jobId: {type: 'string', description: '作业 ID；省略则列出全部作业'}},
      },
    },
    {
      name: 'render_preview',
      description: '按当前工程修订提交一次材质/涂装预览作业（paint-preview），返回作业信息；随后用 jobs_status 查询进度与产物。',
      parameters: {
        type: 'object',
        properties: {revision: {type: 'number', description: '指定修订号，省略使用当前修订'}},
      },
    },
    {
      name: 'material_set',
      description: '修改指定材质槽/图层的颜色、金属度或粗糙度（对应 arachne material set，返回改动与验收回执；必须用 layer 或 layerId 指定图层）。会写入工程，通常需要用户审批。',
      parameters: {
        type: 'object',
        properties: {
          slot: {type: 'string'},
          layer: {type: 'string'},
          layerId: {type: 'string'},
          color: {type: 'string', description: 'sRGB #RRGGBB'},
          metallic: {type: 'number'},
          roughness: {type: 'number'},
        },
      },
    },
    {
      name: 'paint_commands',
      description: '以既有制作命令数组（operations）原子修改工程，例如新增填充层、编辑图层、绘制笔触、修改文字。返回新修订号与创建图层，通常需要审批。',
      parameters: {
        type: 'object',
        properties: {
          operations: {type: 'array', items: {type: 'object'}, description: '1–128 条既有工程制作命令'},
          revision: {type: 'number', description: '省略使用当前修订；不匹配会返回冲突'},
        },
        required: ['operations'],
      },
    },
    {
      name: 'image_stroke',
      description: '在指定二维图像文档图层上批量绘制笔触（复用 image stroke 命令协议）。radius 为 4096 基准的相对半径（0–0.125），stamps 为 0–1 归一化点集。通常需要审批。',
      parameters: {
        type: 'object',
        properties: {
          documentId: {type: 'string'},
          layerId: {type: 'string'},
          strokes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                stamps: {type: 'array', items: {type: 'array'}},
                color: {type: 'string'},
                radius: {type: 'number'},
                hardness: {type: 'number'},
                opacity: {type: 'number'},
                flow: {type: 'number'},
                spacing: {type: 'number'},
                erase: {type: 'boolean'},
              },
              required: ['stamps', 'color', 'radius'],
            },
          },
          revision: {type: 'number'},
        },
        required: ['documentId', 'layerId', 'strokes'],
      },
    },
    {
      name: 'text_set',
      description: '创建或更新可编辑文字图层（复用 paint/text 接口）。text 为样式对象（content/font/fontSize/weight/align/color 等），placement 为 {x,y} 或 {x,y,fit}。通常需要审批。',
      parameters: {
        type: 'object',
        properties: {
          text: {type: 'object'},
          placement: {type: 'object'},
          layerId: {type: 'string'},
          documentId: {type: 'string'},
          textureSet: {type: 'string'},
          revision: {type: 'number'},
        },
        required: ['text'],
      },
    },
    {
      name: 'part_edit',
      description: '编辑已登记 GLB 工程的部件（list/translate/rotate/material），复用 part-edit 接口与来源回执。会写入工程，通常需要审批。',
      parameters: {
        type: 'object',
        properties: {
          action: {type: 'string', enum: ['list', 'translate', 'rotate', 'material']},
          names: {type: 'array', items: {type: 'string'}},
          delta: {type: 'array', items: {type: 'number'}},
          pivot: {type: 'string'},
          axis: {type: 'string'},
          degrees: {type: 'number'},
          reference: {type: 'string'},
          color: {type: 'string'},
          metallic: {type: 'number'},
          roughness: {type: 'number'},
        },
        required: ['action'],
      },
    },
    {
      name: 'cli_run',
      description: '运行白名单内的 arachne Rust CLI 命令（自动附加 --data-dir、--project、--json；禁止覆盖这些参数与文件输入参数），返回 JSON 回执或结构化错误。变更子命令（material set/layer/fill、project undo/redo/checkpoint）需审批并自动携带当前修订号。',
      parameters: {
        type: 'object',
        properties: {argv: {type: 'array', items: {type: 'string'}, description: '例如 ["project","history"] 或 ["material","inspect","--slot","Shell"]'}},
        required: ['argv'],
      },
    },
    {
      name: 'ui_query',
      description: '查询当前工作台已连接的语义控件列表（复用 UI 脚本的 data-flow 控件目录）。只读，需要已打开智能体面板。',
      parameters: {
        type: 'object',
        properties: {prefix: {type: 'string', description: '控件 ID 前缀过滤，如 material. 或 workspace.'}},
      },
    },
    {
      name: 'ui_run',
      description: '在当前工作台真实界面上执行 v1 UI 脚本（既有 validateFlow/playFlow：click/set/view/assert/wait/checkpoint/stroke/drag 等语义步骤，实时可见）。通常需要审批。',
      parameters: {
        type: 'object',
        properties: {
          script: {type: 'object', description: 'version:1 的 UI 脚本对象，含 steps 数组'},
          teach: {type: 'boolean'},
          speed: {type: 'number'},
          revision: {type: 'number'},
        },
        required: ['script'],
      },
    },
  ];

  function risk(name, args = {}) {
    if (pluginTools && Object.hasOwn(pluginTools.handlers, name)) return pluginTools.risk(name, args);
    if (['project_status', 'material_inspect', 'project_history', 'jobs_status', 'render_preview', 'ui_query'].includes(name)) return 'read';
    if (name === 'cli_run') return classifyCli(args.argv).risk;
    return 'mutate';
  }

  async function callWorkbench(fn) {
    try {
      return await fn();
    } catch (error) {
      if (error?.status !== undefined) throw error;
      throw error;
    }
  }

  const writeRevision = (args, context) => context.expectedRevision ??
    (args.revision === undefined ? workbench.getRevision(context.projectId) :
      requireNumber(args.revision, 'revision', 0, Number.MAX_SAFE_INTEGER));

  const handlers = {
    ...pluginTools?.handlers,
    async project_status(_args, context) {
      const doc = await workbench.getProject(context.projectId);
      return {data: summarizeProject(doc)};
    },

    async material_inspect(args, context) {
      const request = {action: 'inspect'};
      if (args.slot !== undefined) request.slot = requireString(args.slot, 'slot', 256);
      if (args.layer !== undefined) request.layer = requireString(args.layer, 'layer', 256);
      if (args.object !== undefined) request.object = requireString(args.object, 'object', 256);
      const result = await workbench.materialCommand(context.projectId, request);
      return {data: result};
    },

    async project_history(_args, context) {
      const result = await workbench.getHistory(context.projectId);
      return {data: result};
    },

    async jobs_status(args, context) {
      if (args.jobId !== undefined) {
        const jobId = requireString(args.jobId, 'jobId', 128);
        const job = await workbench.getJob(context.projectId, jobId);
        return {data: job};
      }
      const jobs = await workbench.listJobs(context.projectId);
      const list = Array.isArray(jobs) ? jobs : Array.isArray(jobs?.jobs) ? jobs.jobs : jobs;
      if (Array.isArray(list)) {
        return {data: list.map(job => ({id: job.id, type: job.type, status: job.status, progress: job.progress, error: job.error}))};
      }
      return {data: list};
    },

    async render_preview(args, context) {
      const revision = await writeRevision(args, context);
      const requestId = 'agent-preview-' + randomUUID().replaceAll('-', '').slice(0, 16);
      const job = await workbench.preview(context.projectId, revision, requestId);
      return {data: job};
    },

    async material_set(args, context) {
      const patch = materialPatch(args, true);
      const request = {action: 'set', ...patch};
      if (args.slot !== undefined) request.slot = requireString(args.slot, 'slot', 256);
      if (args.layer !== undefined) request.layer = requireString(args.layer, 'layer', 256);
      if (args.layerId !== undefined) request.layerId = requireString(args.layerId, 'layerId', 256);
      const revision = context.expectedRevision ?? await workbench.getRevision(context.projectId);
      request.ifRevision = revision;
      const result = await workbench.materialCommand(context.projectId, request);
      return {data: result};
    },

    async paint_commands(args, context) {
      if (!Array.isArray(args.operations) || !args.operations.length || args.operations.length > 128) fail('operations 需要 1–128 条命令');
      if (args.operations.some(operation => !isPlainObject(operation))) fail('operations 的每一项必须是对象');
      const revision = await writeRevision(args, context);
      const result = await workbench.commands(context.projectId, revision, args.operations);
      return {data: result};
    },

    async image_stroke(args, context) {
      const documentId = requireString(args.documentId, 'documentId', 256);
      const layerId = requireString(args.layerId, 'layerId', 256);
      if (!Array.isArray(args.strokes) || !args.strokes.length || args.strokes.length > 64) fail('strokes 需要 1–64 条笔触');
      const operations = args.strokes.map((stroke, index) => {
        if (!isPlainObject(stroke)) fail(`第 ${index + 1} 条笔触必须是对象`);
        if (!Array.isArray(stroke.stamps) || !stroke.stamps.length || stroke.stamps.length > 2048) fail(`第 ${index + 1} 条笔触需要 1–2048 个点`);
        for (const stamp of stroke.stamps) {
          if (!Array.isArray(stamp) || stamp.length < 2 || stamp.length > 3 || stamp.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)) {
            fail(`第 ${index + 1} 条笔触的点应为 [x,y] 或 [x,y,p]（0–1）`);
          }
        }
        if (typeof stroke.color !== 'string' || !COLOR.test(stroke.color)) fail(`第 ${index + 1} 条笔触需要 #RRGGBB 颜色`);
        const radius = requireNumber(stroke.radius, 'radius', 1 / 4096, 0.125);
        return {
          op: 'image',
          documentId,
          layerId,
          action: 'stroke',
          target: 'pixels',
          stroke: {
            uv: true,
            stamps: stroke.stamps,
            radius,
            color: stroke.color,
            hardness: optionalNumber(stroke.hardness, 'hardness', 0, 1) ?? 0.8,
            opacity: optionalNumber(stroke.opacity, 'opacity', 0, 1) ?? 1,
            flow: optionalNumber(stroke.flow, 'flow', 0.01, 1) ?? 1,
            spacing: optionalNumber(stroke.spacing, 'spacing', 0.05, 2) ?? 0.18,
            ...(stroke.erase === true ? {erase: true} : {}),
          },
        };
      });
      const revision = await writeRevision(args, context);
      const result = await workbench.commands(context.projectId, revision, operations);
      return {data: result};
    },

    async text_set(args, context) {
      const text = asObject(args.text, 'text');
      if (!Object.keys(text).length) fail('text 不能为空');
      const body = {text};
      if (args.placement !== undefined) body.placement = asObject(args.placement, 'placement');
      if (args.layerId !== undefined) body.layerId = requireString(args.layerId, 'layerId', 256);
      if (args.documentId !== undefined) body.documentId = requireString(args.documentId, 'documentId', 256);
      if (args.textureSet !== undefined) body.textureSet = requireString(args.textureSet, 'textureSet', 256);
      body.revision = await writeRevision(args, context);
      body.patchStyle = true;
      const result = await workbench.text(context.projectId, body);
      return {data: result};
    },

    async part_edit(args, context) {
      const action = requireString(args.action, 'action', 32);
      let request;
      if (action === 'list') {
        request = {action: 'list'};
      } else if (action === 'translate') {
        const names = stringList(args.names, 'names', {max: 64});
        if (!Array.isArray(args.delta) || args.delta.length !== 3 || args.delta.some(value => typeof value !== 'number' || !Number.isFinite(value))) {
          fail('delta 需要 3 个数字');
        }
        request = {action, names, delta: args.delta};
        if (args.reference !== undefined) request.reference = requireString(args.reference, 'reference', 256);
      } else if (action === 'rotate') {
        const names = stringList(args.names, 'names', {max: 64});
        request = {
          action,
          names,
          pivot: requireString(args.pivot, 'pivot', 256),
          axis: requireString(args.axis, 'axis', 32),
          degrees: requireNumber(args.degrees, 'degrees', -36000, 36000),
        };
      } else if (action === 'material') {
        const names = stringList(args.names, 'names', {max: 64});
        request = {action, names, ...materialPatch(args, false)};
        if (request.color === undefined && request.metallic === undefined && request.roughness === undefined) {
          fail('至少提供 color、metallic 或 roughness 之一');
        }
      } else {
        fail('part_edit 仅支持 list、translate、rotate、material');
      }
      if (action !== 'list' && context.expectedRevision !== undefined) request.ifRevision = context.expectedRevision;
      const result = await workbench.partEdit(context.projectId, request);
      return {data: result};
    },

    async cli_run(args, context) {
      const classified = classifyCli(args.argv);
      if (!cliPath) fail('未找到 arachne CLI 可执行文件；请设置 ARACHNE_CLI 或构建原生工具');
      if (!fs.existsSync(cliPath)) fail('未找到 arachne CLI 可执行文件：请先构建原生工具或设置 ARACHNE_CLI');
      let argv = [...classified.argv];
      if (classified.risk === 'mutate') {
        const revision = context.expectedRevision ?? await workbench.getRevision(context.projectId);
        argv.push('--if-revision', String(revision));
      }
      const full = ['--data-dir', dataDir, '--project', context.projectId, '--json', ...argv];
      const run = await runCliProcess(spawnImpl, cliPath, full, {cwd: dataDir, env, signal: context.signal});
      let parsed = null;
      try {
        parsed = run.stdout.trim() ? JSON.parse(run.stdout) : null;
      } catch {
        parsed = null;
      }
      if (run.code !== 0) {
        const detail = parsed?.message || parsed?.error || parsed?.details || run.stderr.trim().slice(0, 2000) || `退出码 ${run.code}`;
        const error = Error(`arachne CLI 失败 (exit ${run.code})：${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
        error.code = parsed?.code;
        error.details = parsed?.details;
        error.data = parsed;
        throw error;
      }
      return {data: parsed ?? {stdout: run.stdout.slice(0, 4000), stderr: run.stderr.slice(0, 4000)}};
    },

    async ui_query(args, context) {
      const prefix = args.prefix === undefined ? '' : requireString(args.prefix, 'prefix', 128);
      const result = await bridge.request(context.projectId, context.bus, {
        tool: 'ui_query',
        arguments: {prefix},
        taskId: context.taskId,
        panelId: context.panelId,
        signal: context.signal,
        timeoutMs: 15_000,
      });
      if (result?.passed === false) {
        return {ok: false, data: result, error: result.error || '查询界面控件失败'};
      }
      return {data: result};
    },

    async ui_run(args, context) {
      const script = asObject(args.script, 'script');
      const teach = args.teach === true;
      const speed = optionalNumber(args.speed, 'speed', 0.1, 8) ?? 1;
      const revision = context.expectedRevision ?? (args.revision === undefined ? undefined : requireNumber(args.revision, 'revision', 0, Number.MAX_SAFE_INTEGER));
      const result = await bridge.request(context.projectId, context.bus, {
        tool: 'ui_run',
        arguments: {script, teach, speed, revision},
        taskId: context.taskId,
        panelId: context.panelId,
        signal: context.signal,
        timeoutMs: 600_000,
      });
      if (result?.passed === false) {
        return {ok: false, data: result, error: result.error || 'UI 脚本执行失败'};
      }
      return {data: result};
    },
  };

  async function execute(name, args = {}, context = {}) {
    let result;
    try {
      if (!PROJECT_ID.test(context?.projectId || '')) fail('工程 ID 无效');
      if (!Object.hasOwn(handlers, name)) fail('未知工具：' + name);
      const input = args === undefined || args === null ? {} : args;
      if (!isPlainObject(input)) fail('工具参数必须是对象');
      result = await handlers[name](input, context);
    } catch (error) {
      const payload = error?.payload;
      const detail = error?.code && error?.message ? `${error.code}: ${error.message}` : error?.message || String(error);
      const out = {
        ok: false,
        error: detail,
        content: '',
      };
      if (error?.details) out.data = {details: error.details};
      if (payload && typeof payload === 'object' && !out.data) out.data = {details: payload};
      out.content = json(out);
      return out;
    }
    const ok = result.ok !== false;
    const data = result.data ?? result;
    const out = {ok, data, content: ''};
    if (!ok && result.error) out.error = result.error;
    out.content = json(ok ? data : {ok: false, error: out.error || '工具执行失败', data});
    return out;
  }

  return {definitions, risk, execute, classifyCli};
}
