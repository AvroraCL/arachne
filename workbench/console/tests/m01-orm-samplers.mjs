// A single RGB image may have different glTF samplers for R (occlusion)
// and GB (roughness/metallic). Check actual bindings after the first edit.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import * as T from 'three';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';
import {withTransferBrowser} from './model-transfer-browser.mjs';
import {unpack,writer} from '../mesh-glb.mjs';

await using tmp=await createTestRun('m01-orm-');
const sample=await openM01Fixture(tmp.path);
const {read}=await import('../store.mjs');
const {importModelProject}=await import('../model-registration.mjs');
const {runPaintCommands}=await import('../paint.mjs');
const {doc,bin}=unpack(await fs.readFile(sample.source.reviewSource));
const glb=writer(doc,bin),slot=doc.materials.findIndex(m=>m.name==='Signal');
const material=doc.materials[slot],pbr=material.pbrMetallicRoughness;
const png=await sharp(Buffer.from([15,45,195,200,150,20]),{raw:{width:2,height:1,channels:3}}).png().toBuffer();
const source=(doc.images??=[]).push({bufferView:glb.append(png),mimeType:'image/png'})-1;
function texture(sampler){
  return {index:(doc.textures??=[]).push({source,sampler:(doc.samplers??=[]).push(sampler)-1})-1};
}
const repeat={wrapS:10497,wrapT:10497,magFilter:9729,minFilter:9987};
const mirror={wrapS:33648,wrapT:33071,magFilter:9728,minFilter:9729};
pbr.metallicFactor=pbr.roughnessFactor=1;
pbr.metallicRoughnessTexture=texture(repeat);
material.occlusionTexture=texture(mirror);
const input=path.join(tmp.path,'packed.glb');
await fs.writeFile(input,glb.finish());
const {id}=await importModelProject(input,await fs.mkdtemp(path.join(tmp.path,'model-')),'glb',{
  name:'M-01 ORM',material:slot,preserveTextures:true
});
const project=read(id);
await runPaintCommands(project,{revision:project.revision,operations:[
  {op:'update',id:project.paint.layers[0].id,patch:{opacity:.65}}
]});
const expected=[[T.RepeatWrapping,T.RepeatWrapping,T.LinearFilter,T.LinearMipmapLinearFilter],
  [T.MirroredRepeatWrapping,T.ClampToEdgeWrapping,T.NearestFilter,T.LinearFilter]];
await withTransferBrowser(tmp.path,id,async({page,until,serverBefore})=>{
  await page.evaluate(async()=>{
    const T=await import('three'),original=T.Material.prototype.onBeforeRender;
    T.Material.prototype.onBeforeRender=function(...args){
      if(this.userData?.sourceMaterial==='Signal'&&this.metalnessMap?.isDataTexture&&this.aoMap?.isDataTexture){
        window.samplers=[this.metalnessMap,this.aoMap].map(t=>[t.wrapS,t.wrapT,t.magFilter,t.minFilter]);
      }
      return original.apply(this,args);
    };
  });
  await page.locator('[data-area-mode=material]:enabled').click();
  assert.deepEqual(await until(()=>page.evaluate(()=>window.samplers),'实时 ORM 采样器'),expected);
  const studio=await page.evaluate(async doc=>{
    const answer=await fetch('/api/extensions',{method:'POST',headers:{'Content-Type':'application/json','X-Arachne-Panel':'extensions'},
      body:JSON.stringify({action:'enable',id:'photo-studio'})});
    if(!answer.ok)throw Error(await answer.text());
    const {createStudio}=await import('/chromove-studio-renderer.mjs');
    const session=await createStudio(doc,{finish:'paint',size:256},new AbortController().signal);
    try{
      window.samplers=null;
      session.draw({pitch:20,yaw:40,light:60,lens:50,roll:0,distance:3,intensity:1,transparent:true},128);
      return window.samplers;
    }finally{session.dispose();}
  },serverBefore);
  assert.deepEqual(studio,expected);
});
console.log('PASS M-01 viewport and studio preserve distinct UV0 samplers for one ORM image');
