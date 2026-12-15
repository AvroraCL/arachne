import test from 'node:test';
import assert from 'node:assert/strict';
import {compatibleNodes,requiresStableNodes} from '../plugins/agent/model-guard.mjs';

test('model write-back preserves existing node indices, names, parent links, and type',()=>{
  const nodes=[{name:'box',children:[1]},{name:'lid',mesh:0}];
  assert.ok(compatibleNodes(nodes,[...nodes,{name:'new mesh',mesh:2}]));
  assert.ok(!compatibleNodes(nodes,nodes.toReversed()));
  assert.ok(!compatibleNodes(nodes,[nodes[0]]));
  assert.ok(!compatibleNodes(nodes,[{name:'box'},nodes[1]]));
  assert.ok(!compatibleNodes(nodes,[nodes[0],{name:'lid',camera:0}]));
  assert.ok(!compatibleNodes(nodes,[...nodes,{name:'new',children:[0]}]));
  assert.ok(!compatibleNodes([{name:'box'},{name:'box'}],[{name:'box'},{name:'box'}]));
  assert.ok(!requiresStableNodes({paint:{}}));
  assert.ok(requiresStableNodes({paint:{objectShading:{0:'smooth'}}}));
  assert.ok(requiresStableNodes({paint:{sceneCollections:{transformLocks:{'abc:0':1}}}}));
});
