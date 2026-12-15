import {test} from 'node:test';
import assert from 'node:assert/strict';
import {classifyCli, createAgentTools} from '../agent-tools.mjs';

function fakeWorkbench() {
  const calls = [];
  let revision = 5;
  return {
    calls,
    get revision() {
      return revision;
    },
    async getProject() {
      return {
        id: 'p1',
        name: 'Demo',
        revision,
        workflowType: 'pbr_paint',
        updated: '2026-12-15T00:00:00Z',
        source: {format: 'glb', material: 'Shell'},
        paint: {
          layers: [{id: 'a'}, {id: 'b'}],
          base: {color: '#112233', metallic: 0.1, roughness: 0.5},
          textureSets: {Signal: {layers: [], base: {color: '#ffffff', metallic: 0, roughness: 0.8}}},
          imageDocuments: {ink: {name: 'Ink', width: 1024, height: 1024, layers: [{id: 'l1'}]}},
        },
      };
    },
    async getRevision() {
      return revision;
    },
    async getHistory() {
      return {revision, undoCount: revision - 1, redoCount: 0, undo: [], redo: []};
    },
    async undo(id, expected, steps) {
      calls.push({method: 'undo', id, expected, steps});
      const previous = revision;
      revision += 1;
      return {previousRevision: previous, revision};
    },
    async materialCommand(id, request) {
      calls.push({method: 'materialCommand', id, request});
      if (request.action === 'inspect') return {project: id, revision, slots: [{name: request.slot || 'Shell', layers: []}]};
      revision += 1;
      return {project: id, revision, changed: true, changes: [{field: 'values.color', before: '#000000', after: request.color}], verification: {maskUnchanged: true}};
    },
    async commands(id, rev, operations) {
      calls.push({method: 'commands', id, revision: rev, operations});
      revision += 1;
      return {revision, createdLayers: [{id: 'new-layer'}]};
    },
    async partEdit(id, request) {
      calls.push({method: 'partEdit', id, request});
      revision += 1;
      return {project: id, revision, changed: true, nodes: request.names || []};
    },
    async text(id, body) {
      calls.push({method: 'text', id, body});
      revision += 1;
      return {revision, layerId: 'text-layer'};
    },
    async listJobs() {
      return [{id: 'job-1', type: 'paint-preview', status: 'done', progress: 1, extra: 'x'}];
    },
    async getJob(id, jobId) {
      return {id: jobId, type: 'paint-preview', status: 'running', progress: 0.5};
    },
    async preview(id, rev, requestId) {
      calls.push({method: 'preview', id, revision: rev, requestId});
      return {id: 'job-2', type: 'paint-preview', status: 'queued', revision: rev};
    },
  };
}

function fakeBridge() {
  const requests = [];
  let reply = {passed: true};
  return {
    requests,
    setReply(value) {
      reply = value;
    },
    async request(projectId, bus, options) {
      requests.push({projectId, bus, ...options});
      return reply;
    },
  };
}

function toolsWith(workbench = fakeWorkbench(), bridge = fakeBridge()) {
  return {workbench, bridge, tools: createAgentTools({workbench, bridge, cliPath: '', dataDir: 'C:/data'})};
}

test('tool risk classification and CLI allowlist', () => {
  const {tools} = toolsWith();
  assert.equal(tools.risk('project_status'), 'read');
  assert.equal(tools.risk('material_inspect'), 'read');
  assert.equal(tools.risk('project_history'), 'read');
  assert.equal(tools.risk('jobs_status'), 'read');
  assert.equal(tools.risk('render_preview'), 'read');
  assert.equal(tools.risk('ui_query'), 'read');
  assert.equal(tools.risk('material_set'), 'mutate');
  assert.equal(tools.risk('paint_commands', {operations: [{}]}), 'mutate');
  assert.equal(tools.risk('ui_run', {script: {}}), 'mutate');
  assert.equal(tools.risk('cli_run', {argv: ['project', 'history']}), 'read');
  assert.equal(tools.risk('cli_run', {argv: ['material', 'inspect', '--slot', 'Shell']}), 'read');
  assert.equal(tools.risk('cli_run', {argv: ['material', 'set', '--slot', 'Shell']}), 'mutate');
  assert.equal(tools.risk('cli_run', {argv: ['project', 'undo']}), 'mutate');
  assert.throws(() => classifyCli(['project', 'open', 'x.arcd']), /不允许该子命令/);
  assert.throws(() => classifyCli(['material', 'inspect', '--data-dir', 'C:/other']), /不允许覆盖该参数/);
  assert.throws(() => classifyCli(['material', 'inspect', '--project=p2']), /不允许覆盖该参数/);
  assert.throws(() => classifyCli([]), /argv 数组/);
  assert.throws(() => classifyCli(['material', 'inspect', '--output', 'x.png']), /不允许覆盖该参数/);
});

test('project_status summarizes the project without dumping the full document', async () => {
  const {tools} = toolsWith();
  const result = await tools.execute('project_status', {}, {projectId: 'p1'});
  assert.equal(result.ok, true);
  assert.equal(result.data.name, 'Demo');
  assert.equal(result.data.revision, 5);
  assert.equal(result.data.layers, 2);
  assert.equal(result.data.slots.Shell.layers, 2);
  assert.equal(result.data.slots.Signal.layers, 0);
  assert.deepEqual(result.data.imageDocuments, [{id: 'ink', name: 'Ink', width: 1024, height: 1024, layers: 1}]);
  assert.ok(!result.content.includes('"paint"'));
});

test('material_inspect, project_history and jobs_status are read-only calls', async () => {
  const {workbench, tools} = toolsWith();
  const inspect = await tools.execute('material_inspect', {slot: 'Shell', layer: 'Paint'}, {projectId: 'p1'});
  assert.equal(inspect.ok, true);
  assert.deepEqual(workbench.calls.at(-1), {method: 'materialCommand', id: 'p1', request: {action: 'inspect', slot: 'Shell', layer: 'Paint'}});
  const history = await tools.execute('project_history', {}, {projectId: 'p1'});
  assert.equal(history.data.undoCount, 4);
  const jobs = await tools.execute('jobs_status', {}, {projectId: 'p1'});
  assert.deepEqual(jobs.data, [{id: 'job-1', type: 'paint-preview', status: 'done', progress: 1, error: undefined}]);
  const job = await tools.execute('jobs_status', {jobId: 'job-9'}, {projectId: 'p1'});
  assert.equal(job.data.id, 'job-9');
});

test('material_set injects the current revision and returns the receipt', async () => {
  const {workbench, tools} = toolsWith();
  const result = await tools.execute('material_set', {slot: 'Shell', layerId: 'layer-1', color: '#824c32', roughness: 0.3}, {projectId: 'p1'});
  assert.equal(result.ok, true);
  assert.equal(result.data.revision, 6);
  assert.equal(result.data.verification.maskUnchanged, true);
  const call = workbench.calls.at(-1);
  assert.equal(call.method, 'materialCommand');
  assert.equal(call.request.action, 'set');
  assert.equal(call.request.ifRevision, 5);
  assert.equal(call.request.color, '#824c32');
  assert.equal(call.request.roughness, 0.3);
  const invalid = await tools.execute('material_set', {slot: 'Shell'}, {projectId: 'p1'});
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /至少提供/);
  const badColor = await tools.execute('material_set', {color: 'red'}, {projectId: 'p1'});
  assert.equal(badColor.ok, false);
  assert.match(badColor.error, /#RRGGBB/);
});

test('paint_commands validates and passes operations with revision', async () => {
  const {workbench, tools} = toolsWith();
  const operations = [{op: 'base', patch: {color: '#637e89'}}];
  const result = await tools.execute('paint_commands', {operations}, {projectId: 'p1'});
  assert.equal(result.ok, true);
  assert.equal(result.data.revision, 6);
  const call = workbench.calls.at(-1);
  assert.deepEqual(call, {method: 'commands', id: 'p1', revision: 5, operations});
  const bad = await tools.execute('paint_commands', {operations: []}, {projectId: 'p1'});
  assert.equal(bad.ok, false);
  const badRevision = await tools.execute('paint_commands', {operations, revision: 'x'}, {projectId: 'p1'});
  assert.equal(badRevision.ok, false);
});

test('image_stroke, text_set and part_edit build structured requests', async () => {
  const {workbench, tools} = toolsWith();
  const stroke = await tools.execute('image_stroke', {
    documentId: 'ink',
    layerId: 'l1',
    strokes: [{stamps: [[0.1, 0.2], [0.3, 0.4, 0.5]], color: '#ff0000', radius: 0.01, hardness: 0.5}],
  }, {projectId: 'p1'});
  assert.equal(stroke.ok, true);
  const op = workbench.calls.findLast(call => call.method === 'commands').operations[0];
  assert.equal(op.op, 'image');
  assert.equal(op.documentId, 'ink');
  assert.equal(op.layerId, 'l1');
  assert.equal(op.action, 'stroke');
  assert.equal(op.stroke.color, '#ff0000');
  assert.equal(op.stroke.hardness, 0.5);
  assert.equal(op.stroke.opacity, 1);
  const badStroke = await tools.execute('image_stroke', {documentId: 'ink', layerId: 'l1', strokes: [{stamps: [[0.1, 0.2]], color: '#fff', radius: 0.01}]}, {projectId: 'p1'});
  assert.equal(badStroke.ok, false);

  const text = await tools.execute('text_set', {text: {content: 'A12', color: '#ffffff'}, placement: {x: 0.5, y: 0.5}}, {projectId: 'p1'});
  assert.equal(text.ok, true);
  assert.equal(text.data.layerId, 'text-layer');
  const textCall = workbench.calls.at(-1);
  assert.equal(textCall.method, 'text');
  assert.equal(textCall.body.patchStyle, true);
  assert.equal(textCall.body.revision, 6);

  const part = await tools.execute('part_edit', {action: 'translate', names: ['Door'], delta: [1, 0, 0]}, {projectId: 'p1'});
  assert.equal(part.ok, true);
  const partCall = workbench.calls.at(-1);
  assert.equal(partCall.method, 'partEdit');
  assert.deepEqual(partCall.request, {action: 'translate', names: ['Door'], delta: [1, 0, 0]});
  const badPart = await tools.execute('part_edit', {action: 'delete'}, {projectId: 'p1'});
  assert.equal(badPart.ok, false);
});

test('render_preview submits a preview job for the current revision', async () => {
  const {workbench, tools} = toolsWith();
  const result = await tools.execute('render_preview', {}, {projectId: 'p1'});
  assert.equal(result.ok, true);
  assert.equal(result.data.id, 'job-2');
  const call = workbench.calls.at(-1);
  assert.equal(call.method, 'preview');
  assert.equal(call.revision, 5);
  assert.match(call.requestId, /^agent-preview-/);
});

test('ui_query and ui_run go through the browser bridge and propagate failure', async () => {
  const {bridge, tools} = toolsWith();
  const query = await tools.execute('ui_query', {prefix: 'material.'}, {projectId: 'p1', taskId: 'task-1', bus: {}, signal: undefined});
  assert.equal(query.ok, true);
  assert.equal(bridge.requests.at(-1).tool, 'ui_query');
  assert.deepEqual(bridge.requests.at(-1).arguments, {prefix: 'material.'});
  assert.equal(bridge.requests.at(-1).timeoutMs, 15000);

  const run = await tools.execute('ui_run', {script: {version: 1, steps: []}, teach: true, speed: 2}, {projectId: 'p1', taskId: 'task-1', bus: {}});
  assert.equal(run.ok, true);
  assert.equal(bridge.requests.at(-1).tool, 'ui_run');
  assert.equal(bridge.requests.at(-1).arguments.teach, true);
  assert.equal(bridge.requests.at(-1).arguments.speed, 2);

  bridge.setReply({passed: false, error: '断言不符 · paint.layers'});
  const failed = await tools.execute('ui_run', {script: {version: 1, steps: []}}, {projectId: 'p1', bus: {}});
  assert.equal(failed.ok, false);
  assert.match(failed.error, /断言不符/);
  assert.match(failed.content, /断言不符/);
});

test('tool handlers return structured errors for bad project ids and unknown tools', async () => {
  const {tools} = toolsWith();
  const result = await tools.execute('project_status', {}, {projectId: '../bad'});
  assert.equal(result.ok, false);
  assert.match(result.error, /工程 ID 无效/);
  const unknown = await tools.execute('does_not_exist', {}, {projectId: 'p1'});
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /未知工具/);
});
