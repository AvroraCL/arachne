import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {designOperations} from '../extension-design.mjs';
import {extensionPython} from '../plugins/runtime.mjs';

function plan(steps,frames=[]){
  const parts=[0,1,2].map(node=>({id:String(node),node,name:'p'+node}));
  const nodes=parts.map(p=>({mesh:p.node,name:p.name,extras:{arachnePart:{id:p.id}}}));
  return designOperations({parts,issues:[]},{steps,frames},{nodes});
}
test('CAD keeps ordered booleans, excludes disabled operations and ignores paint/UV edits',()=>{
  const op={type:'difference',node:0,cutter:1};
  const d=plan([op,{type:'dynamic',node:2,disabled:true}],[{changes:[{node:1,uv:[[0,1]]}]}]);
  assert.deepEqual(d.operations,[op]);
  assert.deepEqual(d.tools,[1]);
  assert.deepEqual(d.issues,[]);
});
test('CAD rejects invalid cutters, affected targets and sculpted parts by name',()=>{
  const d=plan([{type:'dynamic',node:1},{type:'difference',node:0,cutter:1}]);
  assert.deepEqual(d.parts.map(p=>p.name),['p2']);
  assert.deepEqual(d.issues.map(p=>p.name),['p1','p0']);
  assert.equal(d.operations.length,0);
});
test('AEP companion Python must match the installed package digest',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'aep-runtime-'));
  try{
    const id='a'.repeat(64),bin=path.join(dir,'.arachne','aep-python',id,'bin','python');
    await fs.mkdir(path.dirname(bin),{recursive:true});
    await fs.writeFile(bin,'test');
    assert.equal(extensionPython(id,dir,'darwin'),bin);
    assert.equal(extensionPython('b'.repeat(64),dir,'darwin'),undefined);
    assert.equal(extensionPython('../'+id,dir,'darwin'),undefined);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('CAD follows invalidated cutters through a chain of earlier dependencies',()=>{
  const d=plan([{type:'difference',node:0,cutter:1},{type:'union',node:1,cutter:2},{type:'dynamic',node:2}]);
  assert.equal(d.parts.length,0);
  assert.equal(d.issues.length,3);
});
test('saved workbench primitives keep scale and Z-up insertion position',()=>{
  const steps=[{type:'addPrimitive',node:0,shape:'cylinder',position:[1,2,3],scale:.25}];
  const d=designOperations({parts:[],issues:[]},{steps,frames:[]},{nodes:[{mesh:0,name:'Piston'}]});
  assert.deepEqual(d.parts[0].size,[.4,.5,.4]);
  assert.deepEqual(d.parts[0].placement.map(r=>r[3]),[1,3,-2,1]);
  assert.deepEqual(d.issues,[]);
});
