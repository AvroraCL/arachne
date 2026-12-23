// Native mini course visual plan, one receipt -> one truthful before/after cut.
// Refuses partial, unstopped, inconsistent, altered or unsupported evidence.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const read=p=>fs.readFile(p,'utf8').then(JSON.parse);
const sha=b=>createHash('sha256').update(b).digest('hex');
const resolve=(base,name)=>{assert(typeof name==='string'&&!path.isAbsolute(name));const p=path.resolve(base,name);assert(p.startsWith(base+path.sep),'unsafe data path');return p};
export function keyCaps(raw){
  assert(Array.isArray(raw)&&raw.length>=4&&raw.at(-1)==='Enter');
  const [op,axis,...digits]=raw;assert(['s','g','r','Shift+d'].includes(op)&&['x','y','z'].includes(axis));
  const v=digits.slice(0,-1).join('');assert(/^-?\d+(\.\d+)?$/.test(v)&&Number.isFinite(Number(v)));
  return [op==='Shift+d'?'Shift+D':op.toUpperCase(),axis.toUpperCase(),v,'Enter'];
}
async function nativeAsset(dir,r,index){
  const file=resolve(dir,r.file),b=await fs.readFile(file);assert.equal(b.toString('ascii',0,4),'glTF');assert.equal(b.readUInt32LE(4),2);assert.equal(b.readUInt32LE(8),b.length);assert.equal(b.readUInt32LE(16),0x4e4f534a);assert.equal(sha(b),r.sha256,'snapshot hash mismatch');
  const doc=JSON.parse(b.subarray(20,20+b.readUInt32LE(12)).toString('utf8')),nodes=doc.nodes.map(n=>n.mesh!==undefined?n.name:null),names=nodes.filter(n=>n!==null);
  assert(names.length&&names.every(n=>typeof n==='string'&&n.length)&&new Set(names).size===names.length,'editable names cannot be bound uniquely');
  return {index,file,sha256:r.sha256,nodes,names,partCount:names.length};
}
export async function buildMiniCourse(proofFile,{fps=10,expectedCount=39,scriptFile=null}={}){
  assert(Number.isInteger(fps)&&fps>=8&&fps<=20);assert(Number.isInteger(expectedCount)&&expectedCount>=1);
  const dir=path.dirname(path.resolve(proofFile)),p=await read(proofFile),script=await read(scriptFile??path.join(dir,'course-keys.json'));
  assert(p.stopped?.passed===true,'native course must stop successfully');
  assert(Array.isArray(p.receipts)&&p.receipts.length===expectedCount&&script.steps.length===expectedCount,'incomplete native course');
  assert.equal(p.after-p.before,expectedCount);assert.equal(p.title,script.title);
  assert(Array.isArray(p.stopped.warnings),'missing recorder diagnostics');
  const record=await read(path.join(dir,'recorded.json'));assert.equal(record.version,1);assert.equal(record.steps.length,p.recordedSteps);
  const assets=[await nativeAsset(dir,p.initial,0)],actions=[];
  let currentGroup=0,prevActive=null;
  for(let i=0;i<p.receipts.length;i++){
    const r=p.receipts[i],s=script.steps[i],before=assets.at(-1);
    assert.deepEqual(r.keys,s.keys);assert.equal(r.title,s.title);assert.equal(r.select,s.select??null);assert.equal(r.before,p.before+i);assert.equal(r.after,r.before+1);
    const after=await nativeAsset(dir,r,i+1);assets.push(after);
    assert.equal(after.partCount,r.objectCount);assert.equal(r.sourceId,s.select??prevActive,'source selection mismatch');
    assert(Number.isInteger(r.sourceId)&&before.nodes[r.sourceId],'unbound source');assert(Number.isInteger(r.activeId)&&after.nodes[r.activeId],'unbound result');
    const duplicate=r.keys[0]==='Shift+d';
    if(duplicate){
      assert.equal(after.partCount,before.partCount+1);assert.equal(after.nodes[r.sourceId],before.nodes[r.sourceId]);assert(!before.names.includes(after.nodes[r.activeId]),'duplicate name already present');
      // Infer chapter boundaries from active duplicate provenance, not hard-coded labels.
      if(r.sourceId===0||i===0)currentGroup++;
    }else{
      assert.equal(after.partCount,before.partCount);assert.equal(r.activeId,r.sourceId);assert.equal(after.nodes[r.activeId],before.nodes[r.sourceId]);
    }
    prevActive=r.activeId;
    actions.push({index:i,title:r.title,keys:keyCaps(r.keys),before:r.before,after:r.after,sourceId:r.sourceId,activeId:r.activeId,sourceName:before.nodes[r.sourceId],activeName:after.nodes[r.activeId],selection:s.select??null,duplicate,beforeAsset:before,afterAsset:after,group:currentGroup});
  }
  const output=await fs.readFile(path.join(dir,'final.glb'));assert.equal(sha(output),assets.at(-1).sha256,'final export differs from last native checkpoint');
  const archive=await fs.readFile(path.join(dir,'final.arcd'));assert(archive.length>0,'missing editable final project');
  const frames=[],bookmarks=[],groups=[];
  const add=(count,fn)=>{assert(Number.isInteger(count)&&count>0);for(let i=0;i<count;i++)frames.push({index:frames.length,...fn(i,count)})};
  // A separate fast-paced advertisement is appropriate; this clip affords
  // exact per-action pauses via chapter timestamps / media controls.
  add(Math.round(2.1*fps),(i,n)=>({kind:'hero-intro',asset:assets.at(-1),angle:.22+i/n*.65,progress:0}));
  for(const a of actions){
    if(groups.at(-1)?.id!==a.group)groups.push({id:a.group,title:a.title,first:a.index,last:a.index});
    else groups.at(-1).last=a.index;
    bookmarks.push({action:a.index+1,title:a.title,seconds:frames.length/fps,keys:a.keys,source:a.sourceName,result:a.activeName});
    const source=a.sourceName,base={kind:'work',action:a.index,group:a.group,progress:a.index};
    // Hold start pose while exposing actual four key groups. No assertion of
    // continuous geometry or per-physical-key timestamp is made.
    const prep={...base,phase:'keys',asset:a.beforeAsset,active:a.duplicate?[]:[source],source:a.duplicate?[source]:[]};
    for(let k=0;k<4;k++)add(k===2?4:2,()=>({...prep,keyIndex:k}));
    const committed={...base,phase:'pause',asset:a.afterAsset,active:[a.activeName],source:a.duplicate?[source]:[],keyIndex:3,progress:a.index+1};
    // Each commit occupies >=0.9 seconds at default fps. Longer duplicate
    // stages and complex numbers receive a little extra time.
    const hold=a.duplicate?12:Math.max(9,Math.ceil(a.keys[2].length/2)+7);
    add(hold,()=>committed);
  }
  add(Math.round(2.3*fps),(i,n)=>({kind:'hero-end',asset:assets.at(-1),angle:.87+i/n*.8,progress:actions.length}));
  assert(frames.length<=1800,'fixed native encoder frame budget exceeded');
  const automated=record.steps.filter(s=>s.writes===1||s.op==='objects').length;
  return {title:p.title,fps,assets,actions,groups,frames,bookmarks,duration:frames.length/fps,recorder:{steps:record.steps.length,writes:automated,warnings:p.stopped.warnings,stop:p.stopped},archiveSha256:sha(archive),sourceProofSha256:sha(await fs.readFile(proofFile))};
}
