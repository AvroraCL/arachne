// Usage: node --test test-plan.mjs   (ARCADE_TRAJECTORY required).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {plan} from './plan.mjs';
const manifest=process.env.ARCADE_TRAJECTORY;
if(!manifest)throw Error('set ARCADE_TRAJECTORY to the native trajectory.json');
async function tamper(mut,pattern){
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arcade-plan-negative-'));
  try{
    const source=path.dirname(path.resolve(manifest));
    for(const n of await fs.readdir(source))
      if(n!=='trajectory.json')await fs.symlink(path.join(source,n),path.join(dir,n));
    const v=JSON.parse(await fs.readFile(manifest,'utf8'));mut(v);
    const p=path.join(dir,'trajectory.json');await fs.writeFile(p,JSON.stringify(v));
    await assert.rejects(()=>plan(p),pattern);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
test('exact native sequence and presentation IDs',async()=>{
  const p=await plan(manifest);assert(p.stages.length>=2);
  assert(p.frames.every((f,i)=>f.index===i));assert.equal(p.frames.filter(f=>f.kind==='hero').length,p.end);
  assert.equal(p.stages[0].partCount,0);
});
test('wrong geometry SHA fails',()=>tamper(v=>{v.stages[1].sha256='bad'},/sha256 mismatch/));
test('fake receipt fails',()=>tamper(v=>{v.stages[1].commands[0].receipt.error='failed'},/failed native receipt/));
test('bad active identity fails',()=>tamper(v=>{v.stages[1].active=['Not-A-Real-Part']},/active name missing/));
test('false duplicate teaching fails',()=>tamper(v=>{v.stages[2].kind='duplicate';v.stages[2].source=[v.stages[2].active[0]]},/may not be labelled duplicate/));
