// Opt-in benchmark. Use the bundled model and its original geometry buffers
// with replicated object nodes. Timings include startup, serialization and IO.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {unpack,writer} from '../mesh-glb.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-part-selection-');
const sample=await openM01Fixture(tmp.path);
const model=unpack(await fs.readFile(sample.source.reviewSource));
const run=promisify(execFile),tool=paintToolsExecutable();

for(const copies of [0,32,64]){
  const glb=structuredClone(model.doc);
  if(copies){
    const users=glb.nodes.filter(n=>n.mesh!=null);
    glb.nodes=Array.from({length:copies*users.length},(_,index)=>{
      const source=users[index%users.length];
      return {...source,children:undefined,name:'M'+String(index+1).padStart(5,'0')+'_'+source.name};
    });
    glb.scenes=[{nodes:glb.nodes.map((_,i)=>i)}];
    glb.scene=0;
  }
  const expected=glb.nodes.map((node,id)=>({node,id})).filter(({node})=>node.mesh!=null).reverse();
  const names=expected.map(({node})=>node.name);
  const input=path.join(tmp.path,'input-'+copies+'.glb');
  await fs.writeFile(input,writer(glb,model.bin).finish());
  const request=JSON.stringify({action:'translate',names,delta:[.006,0,.001]});
  const milliseconds=[];
  let checksum;
  for(let i=0;i<3;i++){
    const output=path.join(tmp.path,'result-'+copies+'-'+i+'.glb');
    const start=performance.now();
    const task=run(tool,['edit-project-parts',input,output],{maxBuffer:16*1024*1024});
    task.child.stdin.end(request);
    const {stdout}=await task;
    milliseconds.push(Math.round(performance.now()-start));
    const receipt=JSON.parse(stdout);
    assert.deepEqual(receipt.selected,names);
    assert.deepEqual(receipt.nodeIds,expected.map(({id})=>id));
    assert.deepEqual(receipt.worldDelta,[.006,0,.001]);
    const hash=createHash('sha256').update(stdout).update(await fs.readFile(output)).digest('hex');
    if(checksum)assert.equal(checksum,hash);
    checksum=hash;
  }
  console.log({nodes:names.length,milliseconds,medianMs:milliseconds.toSorted((a,b)=>a-b)[1],checksum});
}
