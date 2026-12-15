import {test} from 'node:test';
import assert from 'node:assert/strict';
import {area,changeEditor,editorNames,leaves,parseWorkspaceLayoutFile,split,validateLayout,workspaceLayoutFile,workspaceNames} from '../public/workspace-state.mjs';

function agentTree() {
  return split('x', area('viewport', 'main-area'), split('y', area('agent', 'agent-area'), area('console', 'console-area', {text: '[]'})));
}

test('agent editor is part of the editor catalogue and validates in layouts', () => {
  assert.equal(editorNames.agent, '智能体');
  const tree = agentTree();
  assert.equal(validateLayout(tree), tree);
  const changed = changeEditor(tree, 'agent-area', 'console');
  assert.equal(changed.second.first.editor, 'console');
  const back = changeEditor(changed, 'agent-area', 'agent');
  assert.equal(back.second.first.editor, 'agent');
  assert.equal(back.second.first.states.agent !== undefined || back.second.first.states.console !== undefined, true);
  assert.throws(() => changeEditor(tree, 'agent-area', 'not-an-editor'), /未知编辑器/);
});

test('portable workspace files round-trip the agent editor', () => {
  const tree = agentTree();
  const layouts = Object.fromEntries(Object.keys(workspaceNames).map(name => [name, name === 'modeling' ? tree : area('viewport', 'm-' + name)]));
  const file = workspaceLayoutFile(layouts);
  assert.equal(file.format, 'arachne-workspaces');
  assert.equal(file.version, 1);
  const modelling = file.layouts.modeling;
  assert.ok(leaves(modelling).some(pane => pane.editor === 'agent' && pane.id === 'agent-area'));
  assert.ok(leaves(modelling).some(pane => pane.editor === 'console' && pane.id === 'console-area'));
  assert.equal(leaves(modelling).find(pane => pane.id === 'agent-area').states.agent, undefined, 'portable layouts strip editor state');
  const imported = parseWorkspaceLayoutFile(file);
  assert.ok(leaves(imported.modeling).some(pane => pane.editor === 'agent' && pane.id === 'agent-area'));
});
