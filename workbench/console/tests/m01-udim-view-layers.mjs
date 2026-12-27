// Requires the native tools and ARACHNE_BROWSER. Uses a disposable project.
import {createTestRun} from './test-run-directory.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
await using tmp=await createTestRun('m01-views-udim-');
process.env.ARACHNE_DATA_DIR=tmp.path;
process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
const {read}=await import('../store.mjs');
const {restorePaint,runPaintCommands}=await import('../paint.mjs');
const {default:sharp}=await import('sharp');
const {submitViewLayers,getJob,jobDir,setBaseUrl,stop}=await import('../jobs.mjs');
const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
const {id}=await restorePaint(archive,tmp.path);
const source=read(id);
const layers=['Porcelain','Signal','Graphite'].map(material=>({
  name:material,collections:['body'],material,samples:3,lights:null
}));
layers.push({name:'Right front leg',collections:['RF'],material:null,samples:3,lights:null});
const tiles=color=>({size:4096,tiles:[{number:1001,color}]});
const layout={Porcelain:tiles('#ed1111'),Signal:tiles('#10ed10'),Lens:tiles('#11e0cd')};
await runPaintCommands(source,{revision:source.revision,operations:[
  {op:'textureLayout',layout},{op:'renderViewLayers',layers}
]});
const doc=read(id);
const settings={width:320,height:240,samples:4,maxBounces:3};
try{
  setBaseUrl('http://127.0.0.1/');
  const jobs=submitViewLayers(doc,{revision:doc.revision,requestId:crypto.randomUUID(),names:layers.map(l=>l.name),settings});
  for(const [i,job] of jobs.entries()){
    const until=Date.now()+300000;
    let state;
    do{
      await delay(120);
      state=getJob(id,job.id);
      if(Date.now()>until||state.status==='failed')throw Error(state.error||state.status);
    }while(state.status!=='completed');
    const baked=Object.keys(state.textureSetBakes??{});
    if(layers[i].material)assert.deepEqual(baked,i?[layers[i].material]:[]);
    else{
      assert.ok(baked.includes('Graphite')&&baked.includes('Signal'));
      assert.ok(!baked.includes('Lens')&&!baked.includes('Photon'));
    }
    const png=await fs.readFile(path.join(jobDir(id,job.id),'path-tracing/render.png'));
    const rgb=await sharp(png).removeAlpha().raw().toBuffer();
    let red=0,green=0;
    for(let j=0;j<rgb.length;j+=3){
      const r=rgb[j],g=rgb[j+1],b=rgb[j+2];
      if(r>80&&r>g*2&&r>b*2)red++;
      if(g>80&&g>r*2&&g>b*2)green++;
    }
    console.log(layers[i].name,{red,green});
    if(i===0)assert.ok(red>400&&red>10*green);
    if(i===1)assert.ok(green>400&&green>10*red);
    if(i===2)assert.ok(red+green<400);
    if(i===3)assert.ok(red>100&&green>100,'both visible UDIM materials must retain their own tile');
  }
  const final=read(id);
  assert.equal(final.revision,doc.revision);
  assert.deepEqual(final.paint,doc.paint);
  console.log('PASS M-01 layer overrides on primary and secondary UDIMs and on a plain stack');
}finally{await stop();}
