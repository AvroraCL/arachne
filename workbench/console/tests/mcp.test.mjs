import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {APP_VERSION} from '../public/app-version.mjs';
import {nodeTypes,brushNodeTypes} from '../public/material-graph.mjs';
import {renderLimits,renderPngSpaces} from '../public/render-limits.mjs';
import {exrSpaces} from '../public/render-exr-color.mjs';

test('native MCP keeps stdio negotiation, tool schemas and read-only permissions',()=>{
  const request=(id,method,params)=>JSON.stringify({jsonrpc:'2.0',id,method,params});
  const result=spawnSync(paintToolsExecutable(),['mcp'],{
    input:[
      request(1,'tools/list'),
      request(2,'initialize',{protocolVersion:'2025-06-18'}),
      request(undefined,'notifications/initialized'),
      request(3,'tools/list'),
      request(4,'tools/call',{name:'paint_create',arguments:{modelTemplate:'plane'}}),
      request(5,'tools/call',{name:'paint_material_nodes'}),
      request(6,'tools/call',{name:'paint_get',arguments:{projectId:'../outside'}}),
      '{malformed'
    ].join('\n')+'\n',
    env:{...process.env,ARACHNE_PORT:'8766'},encoding:'utf8',windowsHide:true,
  });
  assert.equal(result.status,0,result.stderr);
  const replies=result.stdout.trimEnd().split('\n').map(JSON.parse);
  assert.deepEqual(replies.map(({id})=>id),[1,2,3,4,5,6,null]);
  assert.equal(replies[0].error.code,-32002);
  assert.deepEqual(replies[1].result,{protocolVersion:'2025-06-18',capabilities:{tools:{}},
    serverInfo:{name:'arachne-web-paint',version:APP_VERSION}});
  const tools=replies[2].result.tools;
  assert.ok(tools.every(tool=>!Object.hasOwn(tool,'write')));
  const inventory=tools.find(tool=>tool.name==='paint_texture_sets');
  assert.deepEqual(inventory.inputSchema.required,['projectId']);
  const operation=tools.find(tool=>tool.name==='paint_edit').inputSchema.properties.operations.items;
  assert.ok(operation.properties.op.enum.includes('textureSet'));
  assert.ok(operation.properties.edit.properties.op.enum.includes('update'));
  const render=tools.find(({name})=>name==='paint_render').inputSchema.properties.settings.properties;
  assert.deepEqual(render.pngSpace.enum,Object.keys(renderPngSpaces));
  assert.deepEqual(render.exrSpace.enum,Object.keys(exrSpaces));
  assert.equal(render.samples.maximum,renderLimits.maxSamples);
  const batch=tools.find(({name})=>name==='paint_render_batch').inputSchema.properties.settings.properties;
  const preset=tools.find(({name})=>name==='paint_edit').inputSchema.properties.operations.items.properties.preset;
  assert.equal(preset.properties.version.const,2);
  for(const field of ['denoise','adaptive','noiseThreshold','lightPaths','renderPasses']){
    assert.equal(Object.hasOwn(render,field)||Object.hasOwn(batch,field)||Object.hasOwn(preset.properties,field),false);
  }
  assert.equal(replies[3].result.isError,true);
  assert.match(replies[3].result.content[0].text,/只读/);
  assert.deepEqual(JSON.parse(replies[4].result.content[0].text),{version:1,material:'f_16xl',nodeTypes,brushNodeTypes});
  assert.match(replies[5].result.content[0].text,/无效的工程或任务 ID/);
  assert.equal(replies[6].error.code,-32700);
});
