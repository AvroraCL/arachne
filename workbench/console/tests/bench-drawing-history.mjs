// Run with node tests/bench-drawing-history.mjs [project.arcd] [stroke count] [--burst[=12] | --preview | --preview-mask | --saved-strips].
// --burst tests a continuous series of deferred brush edits and explicit save.
// --preview replays the same densely inked source inside moving windows.
// --preview-mask repeats window, isolated mask and thumbnail requests on the same paths.
// --saved-strips compares square and exact confirmations of the same spread of dabs.
// Set ARACHNE_PAINT_KERNEL to compare native builds on the same input.
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {points,packedBrushes} from './drawing-history-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

const args=process.argv.slice(2);
const burst=args.find(arg=>arg==='--burst'||arg.startsWith('--burst='));
const mask=args.includes('--preview-mask');
const [archiveArg,countArg]=args.filter(arg=>arg!==burst&&arg!=='--preview'&&arg!=='--preview-mask'&&arg!=='--saved-strips');
const archive=path.resolve(archiveArg||path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd'));
const count=Number(countArg??96);
assert.ok(Number.isInteger(count)&&count>=1&&count<=126,'choose 1–126 strokes');
await using tmp=await createTestRun('bench-drawing-history-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,travel,projectDir,flushProject,editVersions,recoverEditVersion}=await import('../store.mjs');
const {restorePaint,runPaintCommands,imageDocumentInput}=await import('../paint.mjs');
const {stopLivePaint,livePaint,textureCacheStats}=await import('../paint-live.mjs');
const {stop}=await import('../jobs.mjs');

const documentId='history8k',layerId='ink';
const op=(action,fields)=>({op:'image',documentId,action,...fields});
const ink=doc=>doc.paint.imageDocuments[documentId].layers.find(l=>l.id===layerId);
const run=(doc,operations)=>runPaintCommands(doc,{revision:doc.revision,operations});
const signature=doc=>createHash('sha256').update(JSON.stringify(ink(doc).strokes)).digest('hex');
const durations={edit:[],undo:[],redo:[]};
function median(times){
  const sorted=times.toSorted((a,b)=>a-b),mid=Math.floor(sorted.length/2);
  if(sorted.length%2)return Math.round(sorted[mid]*10)/10;
  return Math.round((sorted[mid-1]+sorted[mid])*5)/10;
}
async function brushBurst(id,initial){
  let doc=initial;
  const elapsed=[],total=Number(burst.split('=')[1]??12),begin=performance.now();
  assert.ok(Number.isInteger(total)&&total>0&&total<=50,'choose 1–50 deferred strokes');
  for(let i=0;i<total;i++){
    const now=performance.now();
    const stroke={uv:true,opacity:.81,flow:.36,spacing:.18,hardness:.78,radius:25/8192,
      color:'#3377ef',erase:false,stamps:[[.44,.36+i/100]]};
    doc=await runPaintCommands(read(id),{revision:doc.revision,strokeRequestId:crypto.randomUUID(),
      operations:[op('stroke',{layerId,target:'pixels',stroke})]},{deferred:true});
    elapsed.push(performance.now()-now);
    // Each real workbench request gets a separate turn. Let background
    // storage replies arrive while the user continues to paint.
    await new Promise(resolve=>setImmediate(resolve));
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

async function preview(id,doc){
  const detail=mask?'inspectMask':'brush';
  const hashes=createHash('sha256'),elapsed={window:[],[detail]:[],thumbnail:[]};
  const request=options=>livePaint(imageDocumentInput(doc,{revision:doc.revision,documentId,resolution:256,...options}));
  const outputs=[];
  for(let i=0;i<6;i++){
    const window=[760+64*i,1997,256];
    for(const [kind,options] of Object.entries({
      window:{window,windowOnly:true,documentView:true},
      [detail]:mask?{window,windowOnly:true,inspectMask:layerId}:{brushTile:{layerId,window}},
      thumbnail:{resolution:64,documentView:true,isolatedImageLayer:layerId}
    })){
      const start=performance.now();
      const bytes=await request(options);
      elapsed[kind].push(performance.now()-start);
      assert.ok(bytes.length>1&&bytes.some((x,j)=>j>0&&x!==0),kind+' must contain visible brush samples');
      hashes.update(bytes);
      if(i===0)outputs.push([options,bytes]);
    }
  }
  const ram=(await textureCacheStats()).ram;
  assert.ok(ram<=32*1024**2,'the drawing worker must stay within its tile budget');
  const [thumb,before]=outputs.at(-1);
  const stroke={uv:true,opacity:1,flow:1,spacing:.18,hardness:1,radius:256/8192,
    color:'#3377ef',erase:false,stamps:[[.22,.51]]};
  const change=op('stroke',{layerId,target:'pixels',stroke});
  doc=await run(doc,[mask?asMask(change):change]);
  const changed=await request(thumb);
  assert.notDeepEqual(changed,before,'a new brush mark must not use stale samples');
  doc=travel(id,doc.revision,'undo');
  assert.deepEqual(await request(thumb),before);
  doc=travel(id,doc.revision,'redo');
  assert.deepEqual(await request(thumb),changed);
  doc=travel(id,doc.revision,'undo');
  assert.equal((await textureCacheStats(true)).ram,0);
  for(const [options,original] of outputs)assert.deepEqual(await request(options),original);
  console.log(JSON.stringify({archive:path.basename(archive),strokes:count,pointsPerStroke:points,ram,
    medianMs:Object.fromEntries(Object.entries(elapsed).map(([k,v])=>[k,median(v)])),
    pixelHash:hashes.digest('hex')}));
}

async function savedStrips(doc){
  const {liveStrokeWindow}=await import('../public/uv-selection-geometry.mjs');
  const dots=Array.from({length:5},(_,i)=>op('stroke',{layerId,target:'pixels',
    stroke:{uv:true,opacity:.9,flow:.7,spacing:.18,hardness:.9,radius:32/8192,
      color:'#3377ef',erase:false,stamps:[[.2+i*.1,.55]]}}));
  const saved=await run(doc,dots);
  const previews=[false,true].map(strip=>{
    const window=liveStrokeWindow(dots,[[0,4096],[0,4096]],0,0,strip);
    return {window,times:[],bytes:0};
  });
  const [square,strip]=previews;
  assert.equal(strip.window.length,4);
  for(let i=0;i<7;i++){
    for(const p of (i%2?[strip,square]:previews)){
      const start=performance.now();
      const bytes=await livePaint(imageDocumentInput(saved,{revision:saved.revision,documentId,
        resolution:256,window:p.window,windowOnly:true,documentView:true}));
      if(i)p.times.push(performance.now()-start);
      assert.equal(bytes[0],87);
      p.pixels=bytes.subarray(1);
      p.bytes=p.pixels.length;
    }
    const [x,y,side]=square.window,[left,top,w,h]=strip.window;
    assert.ok(strip.bytes<square.bytes&&strip.bytes===w*h*4&&strip.pixels.some(Boolean));
    for(let row=0;row<h;row++){
      const start=((row+top-y)*side+left-x)*4;
      assert.ok(strip.pixels.subarray(row*w*4,(row+1)*w*4).equals(square.pixels.subarray(start,start+w*4)));
    }
  }
  console.log(JSON.stringify({archive:path.basename(archive),strokes:count,pointsPerStroke:points,
    cacheBytes:(await textureCacheStats()).ram,frames:previews.map(p=>({window:p.window,bytes:p.bytes,medianMs:median(p.times)}))}));
}

function asMask({stroke,...edit}){
  const {color,erase,...brush}=stroke;
  return {...edit,target:'mask',stroke:{...brush,value:0}};
}

async function benchmark(){
  const {id}=await restorePaint(archive,tmp.path);
  const fixture=packedBrushes(count);
  if(mask){
    const blank=await run(read(id),[...fixture.slice(0,2),op('stroke',{layerId,target:'pixels',
      stroke:{uv:true,rect:[0,0,1,1],opacity:1,color:'#ef6b41',erase:false}})]);
    const masked=await run(blank,fixture.slice(2).map(asMask));
    assert.ok(ink(masked).maskStrokes.some(s=>s.strokeBlock),'exercise packed mask data');
    return preview(id,masked);
  }
  let doc=await run(read(id),fixture);
  const expected=signature(doc);
  assert.ok(ink(doc).strokes.some(s=>s.strokeBlock),'exercise packed brush data');
  if(args.includes('--saved-strips'))return savedStrips(doc);
  if(args.includes('--preview'))return preview(id,doc);
  if(burst)return brushBurst(id,doc);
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
