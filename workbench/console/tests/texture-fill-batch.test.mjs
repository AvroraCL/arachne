import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {createTestRun} from './test-run-directory.mjs';

const fill=(name,i)=>({op:'textureSet',name,edit:{
  op:'addMasked',kind:'fill',patch:{name:'Band '+i,maskEnabled:true,maskBase:0,
    channels:{color:true,roughness:false,metallic:false},values:{color:'#123456',roughness:.5,metallic:0}},
  stroke:{uv:true,rect:[.1,.1+i/100,.4,.6],value:1,opacity:1}
}});
const stack=(doc,name)=>(doc.source.material===name?doc.paint:doc.paint.textureSets[name]).layers;

test('M-01 batched fills preserve layer order, masks, receipts and single-step history',async()=>{
  await using tmp=await createTestRun('texture-fills-');
  process.env.ARACHNE_DATA_DIR=tmp.path;
  process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
  const {read,travel}=await import('../store.mjs');
  const {restorePaint,runPaintCommands,previewLayerChanges}=await import('../paint.mjs');
  const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
  const {id}=await restorePaint(archive,tmp.path);
  for(const name of ['Porcelain','Graphite']){
    const before=read(id),revision=before.revision;
    const operations=Array.from({length:6},(_,i)=>fill(name,i));
    const submit=ops=>runPaintCommands(before,{revision,operations:ops},{receipt:true});
    // A malformed late wrapper or stroke must abort all earlier additions.
    const invalid=structuredClone(operations);
    invalid.at(-1).unknown=true;
    await assert.rejects(submit(invalid),/不支持的属性/);
    delete invalid.at(-1).unknown;
    invalid.at(-1).edit.stroke.uv=false;
    await assert.rejects(submit(invalid),/UV 蒙版/);
    invalid.at(-1).edit.stroke.uv=true;
    delete invalid.at(-1).edit.patch.values.roughness;
    await assert.rejects(submit(invalid),/图层属性无效/);
    assert.equal(read(id).revision,revision);
    assert.deepEqual(stack(read(id),name),stack(before,name));

    let sequential=before;
    for(const op of operations)sequential=await previewLayerChanges(sequential,[op]);
    const result=await submit(operations);
    assert.equal(result.revision,revision+1);
    assert.deepEqual(result.createdLayers.map(l=>l.name),operations.map(o=>o.edit.patch.name));
    const saved=stack(read(id),name),expected=stack(sequential,name);
    const withoutIds=layers=>layers.map(({id,...layer})=>layer);
    assert.deepEqual(withoutIds(saved),withoutIds(expected));
    assert.deepEqual(saved.slice(-operations.length).map(l=>l.id),result.createdLayers.map(l=>l.id));
    travel(id,result.revision,'undo');
    assert.deepEqual(stack(read(id),name),stack(before,name));
    travel(id,read(id).revision,'redo');
    assert.deepEqual(stack(read(id),name),saved);
  }

  const doc=read(id),operations=[fill('Porcelain',10),fill('Graphite',11),fill('Porcelain',12)];
  const result=await runPaintCommands(doc,{revision:doc.revision,operations},{receipt:true});
  const saved=read(id);
  assert.deepEqual(stack(saved,'Porcelain').slice(-2).map(l=>l.id),
    [result.createdLayers[0].id,result.createdLayers[2].id]);
  assert.equal(stack(saved,'Graphite').at(-1).id,result.createdLayers[1].id);
});
