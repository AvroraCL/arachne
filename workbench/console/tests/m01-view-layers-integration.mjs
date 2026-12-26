// Requires the native tools and ARACHNE_BROWSER. Uses a disposable project.
import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
await using tmp=await createTestRun('m01-views-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read}=await import('../store.mjs');
const {restorePaint,runPaintCommands}=await import('../paint.mjs');
const {restoreArchivedPaint}=await import('../public/paint-delivery-options.mjs');
const {submitViewLayers,submitRenderBatch,submit,getJob,jobDir,setBaseUrl,stop}=await import('../jobs.mjs');
const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
const {id}=await restorePaint(archive,tmp.path);
const source=read(id);
const layers=[
  {name:'机身',collections:['body'],material:'Signal',samples:3,lights:[source.paint.renderLighting.lights[0].id]},
  {name:'右前腿',collections:['RF'],material:null,samples:4,lights:null}
];
await runPaintCommands(source,{revision:source.revision,operations:[{op:'renderViewLayers',layers}]});
const doc=read(id),settings={width:320,height:240,samples:8,maxBounces:3};
assert.deepEqual(restoreArchivedPaint(doc.paint).renderViewLayers,layers);
const request={revision:doc.revision,requestId:crypto.randomUUID(),names:layers.map(l=>l.name),settings};
assert.throws(()=>submitViewLayers(doc,{...request,names:['机身','不存在']}),/找不到/);
assert.throws(()=>submitViewLayers(doc,{...request,revision:doc.revision-1}),/修订/);
try{
  setBaseUrl('http://127.0.0.1/');
  const tasks=submitViewLayers(doc,request);
  assert.deepEqual(tasks.map(j=>j.id),submitViewLayers(doc,request).map(j=>j.id));
  assert.throws(()=>submitViewLayers(doc,{...request,names:['右前腿','机身']}),/请求编号/);
  const singleId=crypto.randomUUID();
  const single=()=>submit(id,'paint-render',doc.revision,singleId,null,null,{settings:{...settings,viewLayer:'机身'}});
  const third=single();
  assert.equal(third.id,single().id);
  assert.equal(third.paintSettings.samples,3);
  const camera=doc.paint.renderBookmarks.find(b=>b.lighting?.lights?.length>1);
  assert.ok(camera);
  const [batch]=submitRenderBatch(doc,{revision:doc.revision,requestId:crypto.randomUUID(),
    bookmarkIds:[camera.id],settings:{...settings,viewLayer:'机身'}});
  assert.equal(batch.paintSettings.samples,3);
  await runPaintCommands(doc,{revision:doc.revision,operations:[{op:'renderViewLayers',layers:[]}]});
  for(const [i,task] of [...tasks,third,batch].entries()){
    const end=Date.now()+300000;
    for(;;){
      const j=getJob(id,task.id);
      if(j.status==='failed'||Date.now()>end)throw Error(j.error??j.status);
      if(j.status==='completed'){
        const layer=i===1?layers[1]:layers[0];
        if(j.id===batch.id){
          assert.equal(j.render.cameraBookmark.id,camera.id);
          assert.deepEqual(j.render.lighting.lights.map(light=>light.id),layer.lights);
        }
        assert.equal(j.paintSettings.viewLayer,layer.name);
        assert.equal(j.paintSettings.samples,layer.samples);
        const sets=Object.keys(j.textureSetBakes??{});
        if(i===1){
          assert.ok(sets.includes('Graphite'));
          assert.ok(!sets.includes('Lens')&&!sets.includes('Photon'));
        }else assert.deepEqual(sets,['Signal']);
        const png=await fs.readFile(path.join(jobDir(id,j.id),'path-tracing/render.png'));
        assert.equal(png.readUInt32BE(16),settings.width);
        assert.equal(png.readUInt32BE(20),settings.height);
        console.log(layer.name,sets,j.status);
        break;
      }
      await delay(125);
    }
  }
}finally{await stop();}
