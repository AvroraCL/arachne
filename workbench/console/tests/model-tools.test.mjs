import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {modelTools} from '../public/uv-selection-geometry.mjs';
import {inspectObject} from '../mesh-inspection.mjs';
import {evaluateMesh,meshHistory} from '../hard-surface.mjs';
import {unpack,loadPart,boundary} from '../mesh-glb.mjs';

const cube=()=>execFileSync(paintToolsExecutable(),['primitive-glb','cube','测试']);
const edit=(bytes,op,index)=>evaluateMesh(bytes,{operation:{node:0,primitive:0,...op},index});
const read=b=>loadPart(unpack(b),0);
test('Rust diagnostics combine split corners but count unused accessor rows',()=>{
  const info=inspectObject(cube(),0);
  assert.equal(info.boundary+info.nonManifold+info.isolated+info.winding+info.duplicate+info.degenerate,0);
  const r=modelTools({mode:'inspect',points:[[0,0,0],[1,0,0],[0,1,0],[0,0,0],[4,5,6],[0,0,1]],
    triangles:[[0,1,2],[3,1,2],[1,3,5],[0,0,1]]});
  assert.deepEqual([r.duplicate,r.nonManifold,r.isolated,r.degenerate],[1,1,1,1]);
});
