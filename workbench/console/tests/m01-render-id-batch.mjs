// Optional 4K regression. Run with node tests/m01-render-id-batch.mjs.
// Compare five individual service edits with one batched edit on the same
// EXR. Timings include Rust startup, asset staging and project persistence.
import {renderPathTrace} from '../path-trace-render.mjs';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
await using tmp=await createTestRun('m01-batch-id-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read,projectDir,travel}=await import('../store.mjs');
const {restorePaint,openRenderedFrame}=await import('../paint.mjs');
const {jobDir,stop}=await import('../jobs.mjs');
const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
const {id}=await restorePaint(archive,tmp.path);
const jobId=crypto.randomUUID(),folder=jobDir(id,jobId);
const dir=path.join(folder,'path-tracing');
const picks=[...['Spine','Cowl','Dorsal'].map(name=>({kind:'object',name})),
  ...['Graphite','Porcelain'].map(name=>({kind:'material',name}))];
try{
  await fs.mkdir(dir,{recursive:true});
  const key='registration/model.glb',model=path.join(tmp.path,'model.glb');
  await fs.writeFile(model,unzipSync(await fs.readFile(archive),{filter:file=>file.name===key})[key]);
  const settings={width:3840,height:2160,samples:1,maxBounces:2,transparent:true,
    fileFormat:'OPEN_EXR',multilayer:true,bitDepth:16,device:'auto'};
  const render=await renderPathTrace({material:'Porcelain',maps:{},settings,visibility:{},defaultVisibility:{}},
    {'/input/model.glb':model},{pngFile:path.join(dir,'render.png'),exrFile:path.join(dir,'render.exr')});
  const job={id:jobId,status:'completed',revision:read(id).revision,type:'paint-render',
    renderUrl:'/api/projects/'+id+'/jobs/'+jobId+'/files/path-tracing/render.png',
    outputUrl:'/api/projects/'+id+'/jobs/'+jobId+'/files/path-tracing/render.exr',
    outputSha256:render.exrSha256,
    paintSettings:settings};
  const run=(data,signal)=>{
    const doc=read(id);
    return openRenderedFrame(doc,{jobId,revision:doc.revision,...data},job,folder,signal);
  };
  const {documentId,document}=await run({});
  const stages=async()=>(await fs.readdir(projectDir(id))).filter(n=>n.startsWith('.file-import-'));
  const abort=new AbortController();
  const aborted=assert.rejects(run({documentId,picks},abort.signal),{name:'AbortError'});
  let dispatch=false;
  for(let i=0;i<5000&&!dispatch;i++){
    for(const part of await stages()){
      const files=await fs.readdir(path.join(projectDir(id),part)).catch(()=>[]);
      if(files.some(file=>file.endsWith('pick-4.png')))dispatch=true;
    }
    if(!dispatch)await delay(2);
  }
  abort.abort();await aborted;
  assert.ok(dispatch);
  assert.deepEqual(await stages(),[]);
  assert.equal(read(id).revision,document.revision);
  console.log('PASS 4K cancel inside multi-ID rasterizer, no staged file or revision left');
  const baseline=document.paint.imageDocuments[documentId],results=[];
  let expected;
  for(let i=0;i<6;i++){
    for(const mode of i%2?['batch','repeat']:['repeat','batch']){
      const start=performance.now();
      if(mode==='batch')await run({documentId,picks});
      else for(const pick of picks)await run({documentId,pick});
      const doc=read(id),ms=+(performance.now()-start).toFixed(1);
      const ids=doc.paint.imageDocuments[documentId].layers.slice(-picks.length).map(item=>item.asset);
      expected??=ids;
      assert.deepEqual(ids,expected);
      const undo=travel(id,doc.revision,'undo',mode==='batch'?1:picks.length);
      assert.deepEqual(undo.paint.imageDocuments[documentId],baseline);
      assert.deepEqual(await stages(),[]);
      if(i)results.push({mode,ms});
      console.log(i,mode,ms);
    }
  }
  for(const mode of ['repeat','batch']){
    const times=results.filter(t=>t.mode===mode).map(t=>t.ms).sort((a,b)=>a-b);
    console.log(mode,times,times[2]);
  }
  console.log('PASS identical content addresses for five M-01 layers and one-step batch undo');
}finally{await stop();}
