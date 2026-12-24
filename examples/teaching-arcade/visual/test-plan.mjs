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
test('all native array rows and command variants remain available beyond the bounded overview',async()=>{
 const {readNativeOperations,partDetails}=await import('./semantic-command.mjs');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arcade-semantic-input-'));
 try{
  const parts=[
   {name:'Switch',shape:'cylinder',size:[.026,.016,.026],position:[-.14,.772334,.381],rotation:[12,0,0],bevel:.001,material:{name:'Coral',color:'#f56d4f',metallic:.08,roughness:.42}},
   {name:'Bore',shape:'ring',size:[.02,.004,.02],radius:.006,material:{name:'Steel',color:'#aaaaaa',metallic:1,roughness:0}}
  ];
  await fs.writeFile(path.join(dir,'parts.json'),JSON.stringify(parts));
  await fs.writeFile(path.join(dir,'request.json'),JSON.stringify({revision:2,operation:{type:'bevel',node:1,primitive:0,edge:[0,1],mm:1,segments:3}}));
  const operations=await readNativeOperations([
   {argv:['--json','part','add','--file','scene.json','--from','parts.json']},
   {argv:['part','transform','--archive','old.zip','--output','new.zip','--name','Switch','--name','Bore','--translate=-0.1,0,0','--relative-to','Panel']},
   {argv:['part','resize','--name','Bore','--radius=.005','--bevel=.001']},
   {argv:['part','material','--name','Bore','--name','Switch','--make-unique','--metallic','0','--roughness','0']},
   {argv:['mesh','--request','request.json']},
   {argv:['part','add','--name','Block','--shape','cube']}
  ],dir);
  assert.deepEqual(operations[0].parts,parts);
  assert.deepEqual(operations[0].targets,['Switch','Bore']);
  assert.deepEqual(operations[1].targets,['Switch','Bore']);assert.deepEqual(operations[1].parameters.translate,[-.1,0,0]);
  assert.equal(operations[1].parameters['relative-to'],'Panel');
  assert.equal(operations[2].parameters.radius,.005);assert.equal(operations[2].parameters.bevel,.001);
  assert.equal(operations[3].parameters.metallic,0);assert.equal(operations[3].parameters.roughness,0);
  assert.equal(operations[3].parameters['make-unique'],true);
  assert.deepEqual(operations[4].request.operation.edge,[0,1]);assert.equal(operations[4].request.revision,2);
  assert.deepEqual(operations[5].parts,[{name:'Block',shape:'cube'}]);
  await fs.writeFile(path.join(dir,'history.json'),JSON.stringify({revision:2,history:true}));
  const [history]=await readNativeOperations([{argv:['mesh','--request','history.json']}],dir);
  assert(history.readOnly);assert.deepEqual(history.request,{revision:2,history:true});
  assert(partDetails(parts[1]).some(s=>s.includes('粗糙度 0')));
  await assert.rejects(readNativeOperations([{argv:['part','add','--from','missing.json']}],dir),/ENOENT/);
  await assert.rejects(readNativeOperations([{argv:['part','add','--from','../parts.json']}],dir),/outside evidence directory/);
  await fs.writeFile(path.join(dir,'malformed.json'),'[{"name":"MissingShape"}]');
  await assert.rejects(readNativeOperations([{argv:['part','add','--from','malformed.json']}],dir),/invalid native batch/);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
test('original native trajectory preserves every named part including 41-piece logo and its attributes',{skip:!manifest},async()=>{
 const p=await plan(manifest);
 const all=p.stages.flatMap(s=>s.cue.parts);
 assert.equal(all.length,72);assert.equal(new Set(all.map(x=>x.name)).size,72);
 assert.equal(p.stages[15].cue.parts.length,41);
 const expected=JSON.parse(await fs.readFile(path.join(path.dirname(manifest),'marquee-logo.parts.json'),'utf8'));
 assert.deepEqual(p.stages[15].cue.parts,expected);
 assert.equal(p.stages[15].cue.objectDetails.length,41);
});
test('accepted add receipts cannot hide edited source parameters inconsistent with saved project',{skip:!manifest},async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arcade-plan-source-edit-'));
 try{
  const source=path.dirname(path.resolve(manifest)),v=JSON.parse(await fs.readFile(manifest,'utf8'));
  const argv=v.stages[1].commands[0].argv,batchFile=argv[argv.indexOf('--from')+1];
  assert(v.stages[1].designFile);
  for(const n of await fs.readdir(source))if(n!==batchFile&&n!=='trajectory.json')await fs.symlink(path.join(source,n),path.join(dir,n));
  const parts=JSON.parse(await fs.readFile(path.join(source,batchFile),'utf8'));
  parts[0].material.color='#00ff00';
  await fs.writeFile(path.join(dir,batchFile),JSON.stringify(parts));
  const manifestCopy=path.join(dir,'trajectory.json');
  await fs.writeFile(manifestCopy,JSON.stringify(v));
  await assert.rejects(()=>plan(manifestCopy),/source parameter differs from saved design: LowerShell.material/);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
