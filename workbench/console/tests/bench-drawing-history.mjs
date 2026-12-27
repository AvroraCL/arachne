// Run with node tests/bench-drawing-history.mjs [project.arcd] [stroke count] [--burst].
// --burst tests a continuous series of deferred brush edits and explicit save.
// Set ARACHNE_PAINT_KERNEL to compare native builds on the same input.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {points,packedBrushes} from './drawing-history-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

const [archiveArg,countArg]=process.argv.slice(2).filter(arg=>arg!=='--burst');
const archive=path.resolve(archiveArg||path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd'));
const count=Number(countArg??96);
assert.ok(Number.isInteger(count)&&count>=1&&count<=126,'choose 1–126 strokes');
await using tmp=await createTestRun('bench-drawing-history-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,travel,projectDir,flushProject,editVersions,recoverEditVersion}=await import('../store.mjs');
const {restorePaint,runPaintCommands}=await import('../paint.mjs');
const {stopLivePaint}=await import('../paint-live.mjs');
const {stop}=await import('../jobs.mjs');

const documentId='history8k',layerId='ink';
const op=(action,fields)=>({op:'image',documentId,action,...fields});
const ink=doc=>doc.paint.imageDocuments[documentId].layers.find(l=>l.id===layerId);
const run=(doc,operations)=>runPaintCommands(doc,{revision:doc.revision,operations});
const signature=doc=>createHash('sha256').update(JSON.stringify(ink(doc).strokes)).digest('hex');
const durations={edit:[],undo:[],redo:[]};
function median(times){
  const sorted=times.toSorted((a,b)=>a-b),mid=sorted.length/2;
  return Math.round((sorted[mid-1]+sorted[mid])*5)/10;
}
async function brushBurst(id,initial){
  let doc=initial;
  const elapsed=[],total=12,begin=performance.now();
  for(let i=0;i<total;i++){
    const now=performance.now();
    const stroke={uv:true,opacity:.81,flow:.36,spacing:.18,hardness:.78,radius:25/8192,
      color:'#3377ef',erase:false,stamps:[[.44,.36+i/100]]};
    doc=await runPaintCommands(read(id),{revision:doc.revision,strokeRequestId:crypto.randomUUID(),
      operations:[op('stroke',{layerId,target:'pixels',stroke})]},{deferred:true});
    elapsed.push(performance.now()-now);
  }
  const end=performance.now();
  flushProject(id);
  const saved=performance.now(),nodePeakKiB=process.resourceUsage().maxRSS;
  const latest=signature(doc);
  assert.equal(signature(recoverEditVersion(id,editVersions(id)[0])),latest);
  for(let i=1;i<=total;i++){
    doc=travel(id,doc.revision,'undo');
    assert.equal(ink(doc).strokes.length,count+total-i);
  }
  assert.equal(signature(doc),signature(initial));
  doc=travel(id,doc.revision,'redo',total);
  assert.equal(signature(doc),latest);
  console.log(JSON.stringify({archive:path.basename(archive),strokes:count,pointsPerStroke:points,
    deferred:total,nodePeakKiB,medianMs:median(elapsed),slowestMs:Math.round(Math.max(...elapsed)),
    drainMs:Math.round(saved-end),totalMs:Math.round(saved-begin),strokeHash:latest}));
}

async function benchmark(){
  const {id}=await restorePaint(archive,tmp.path);
  let doc=await run(read(id),packedBrushes(count));
  const expected=signature(doc);
  assert.ok(ink(doc).strokes.some(s=>s.strokeBlock),'exercise packed brush data');
  if(process.argv.includes('--burst'))return brushBurst(id,doc);
  const values=[1,.75,.835,.8,.4795,.18,.7,.46,.1605];
  for(const value of values.slice(1)){
    const now=performance.now();
    doc=await run(doc,[op('updateLayer',{layerId,patch:{opacity:value}})]);
    durations.edit.push(performance.now()-now);
    assert.equal(ink(doc).opacity,value);
  }
  for(const dir of ['undo','redo']){
    for(const value of dir==='redo'?values.slice(1):values.slice(0,-1).reverse()){
      const now=performance.now();
      doc=travel(id,doc.revision,dir);
      durations[dir].push(performance.now()-now);
      assert.equal(ink(doc).opacity,value);
    }
    assert.equal(signature(doc),expected,dir+' must preserve every stroke');
  }
  const folder=path.join(projectDir(id),'history-snapshots');
  const sizes=await Promise.all((await fs.readdir(folder)).map(name=>fs.stat(path.join(folder,name))));
  console.log(JSON.stringify({archive:path.basename(archive),strokes:count,pointsPerStroke:points,
    nodePeakKiB:process.resourceUsage().maxRSS,bytes:Buffer.byteLength(JSON.stringify(doc)),
    snapshotBytes:sizes.reduce((sum,file)=>sum+file.size,0),
    medianMs:Object.fromEntries(Object.entries(durations).map(([k,v])=>[k,median(v)])),strokeHash:expected}));
}
try{await benchmark();}finally{stopLivePaint();await stop();}
