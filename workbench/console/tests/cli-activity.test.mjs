import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cliActivity} from '../cli-activity.mjs';

test('follow only newly committed edits, never previews, inspection or no-ops',()=>{
  const change={revision:7,operation:{node:0}};
  for(const flag of ['preview','history'])
    assert.equal(cliActivity('mesh',{...change,[flag]:true},{revision:8}),undefined);
  assert.equal(cliActivity('part',{action:'list'},{revision:7}),undefined);
  assert.equal(cliActivity('asset',{revision:7},{document:{revision:7}}),undefined);
  assert.equal(cliActivity('text',{revision:7},{document:{revision:6}}),undefined);
  assert.equal(cliActivity('commands',change,{}),undefined);
});

test('mesh targets come from the returned selection, including node zero',()=>{
  const target=cliActivity('mesh',{revision:2,operation:{node:4,type:'duplicateObjects'}},
    {revision:3,meshSelection:{node:0,nodes:[0,8]}});
  assert.deepEqual(target,{area:'modeling',revision:3,label:'复制物体',nodes:[0,8],count:2});
  assert.deepEqual(cliActivity('part',{revision:2,action:'rotate'},{revision:3,nodeIds:[9,1]}).nodes,[9,1]);
});

test('studio follows the updated layer even when scene edits follow it',()=>{
  const event=cliActivity('commands',{revision:5,operations:[
    {op:'textureSet',name:'Dial',edit:{op:'addMasked'},replace:{name:'Pointer'}},{op:'renderLighting'}
  ]},{studio:true,revision:6,createdLayers:[],updatedLayers:[{id:'same',name:'Pointer'}]},'Shell');
  assert.deepEqual(event,{revision:6,area:'material',slot:'Dial',label:'更新图层',layerId:'same',layer:'Pointer'});
});

test('draw batches follow their final layer without shipping strokes or text to the UI',()=>{
  const event=cliActivity('commands',{revision:5,operations:[
    {op:'fittedText',text:'contents'},{op:'textureSet',name:'Signal',edit:{op:'addMasked',stroke:[123]}}
  ]},{revision:6,createdLayers:[{id:'a'},{id:'b',name:'Stripe',pixels:[255]}]},'Porcelain');
  assert.deepEqual(event,{revision:6,area:'material',slot:'Signal',label:'绘制 2 层',layerId:'b',layer:'Stripe'});
  const text=cliActivity('text',{revision:7,documentId:'ink',text:{content:'contents'}},
    {document:{revision:8},layerId:'type'});
  assert.deepEqual(text,{area:'drawing',label:'编辑文字',documentId:'ink',layerId:'type',revision:8});
  assert.equal(cliActivity('undo',{revision:8,steps:2},{revision:9}).area,'history');
});

test('CLI cut list only broadcasts the new revision and workspace',()=>{
  assert.deepEqual(cliActivity('composition',{revision:3},{revision:4,composition:{shots:[{name:'private'}]}}),
    {revision:4,area:'animation',label:'编排三维镜头'});
});
