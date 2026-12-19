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

test('grid fill closes a deleted face, vertex bevel keeps a closed fan',async()=>{
  const b=cube(),gap=await edit(b,{type:'deleteElements',mode:'face',parts:[{primitive:0,selected:[0,1]}]});
  const mesh=read(gap.bytes),edge=boundary([...mesh.faces.values()]).flatMap(s=>s.map(c=>mesh.renderIds.indexOf(c.id)));
  const filled=await edit(gap.bytes,{type:'gridFill',edge,count:1});
  assert.equal(boundary([...read(filled.bytes).faces.values()]).length,0);
  const cut=read((await edit(b,{type:'vertexBevel',vertices:[0],mm:25})).bytes);
  assert.equal(cut.faces.size,7);
  assert.equal(boundary([...cut.faces.values()]).length,0);
});
test('individual walls differ from normal extrusion and are editable',async()=>{
  const b=cube(),op={type:'extrude',method:'individual',triangles:[0,1,4,5],mm:20};
  const individual=await edit(b,op);
  assert.equal(read(individual.bytes).faces.size,14);
  const full=await edit(individual.bytes,{...op,method:'normals'},0);
  assert.equal(read(full.bytes).faces.size,12);
  assert.equal(meshHistory(full.bytes)[0].method,'normals');
  const closed=await edit(b,{...op,method:'normals',triangles:Array.from({length:12},(_,i)=>i)});
  assert.equal(read(closed.bytes).faces.size,6);
});
