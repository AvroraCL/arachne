import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {createTestRun} from './test-run-directory.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {blankComposition} from '../public/composition-project.mjs';

test('a registered model can be reused without inheriting its project state',async t=>{
  await using store=await createTestRun('m01-source-');
  const initial=await openM01Fixture(store.path);
  const {commit,read}=await import('../store.mjs');
  const {createPaint,savePaintCopy,restorePaint}=await import('../paint.mjs');
  const {projectLinks}=await import('../project-links.mjs');
  const original=commit(initial.id,initial.revision,next=>{
    next.composition={...blankComposition().project,name:'剪辑草稿',hashes:{}};
    next.untitled=true;
    return next;
  });
  const sourceProjectId=original.id;
  await t.test('archive without a composition never takes a local edit from the matching GLB',async()=>{
    const archive=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
    const restored=await restorePaint(archive,await fs.mkdtemp(path.join(store.path,'restore-')));
    assert.equal(restored.composition,undefined);
    assert.equal(restored.untitled,undefined);
    const receipt=await restorePaint(archive,await fs.mkdtemp(path.join(store.path,'receipt-')),{receiptOnly:true});
    const {id,name,revision,updated,paint}=read(receipt.id);
    assert.deepEqual(receipt,{id,name,revision,updated});
    assert.notEqual(id,restored.id);
    assert.deepEqual(paint,restored.paint);
  });
  const created=await createPaint({sourceProjectId,name:'新涂装'});
  await t.test('new paint starts clean while Save As keeps the edited sequence',async()=>{
    const copy=await savePaintCopy(original,{revision:original.revision,name:'副本'});
    assert.deepEqual(copy.composition,original.composition);
    assert.equal(copy.untitled,undefined);
    assert.equal(created.composition,undefined);
    assert.equal(created.untitled,undefined);
    assert.equal(read(sourceProjectId).untitled,true);
    assert.deepEqual(read(sourceProjectId).composition,copy.composition);
  });
  await t.test('implicit sRGB can link to explicit sRGB without a color migration',async()=>{
    const link=doc=>projectLinks(doc,{action:'link',kind:'material',key:'Signal',source:sourceProjectId,
      target:doc.source.material,revision:doc.revision,sourceRevision:original.revision});
    const p3=await createPaint({sourceProjectId,name:'P3',workingColorSpace:'display-p3'});
    await assert.rejects(link(p3),/统一工程工作空间/);
    assert.equal(read(p3.id).revision,p3.revision);
    const result=await link(created);
    assert.deepEqual(result.paint.layers,original.paint.textureSets.Signal.layers);
    assert.equal(result.paint.workingColorSpace,created.paint.workingColorSpace);
    assert.equal(read(original.id).revision,original.revision);
  });
  const files=async()=>(await fs.readdir(path.join(store.path,'projects'))).sort();
  const save=()=>savePaintCopy(original,{revision:original.revision,name:'不能发布的副本'});
  await t.test('Save As checks reused model inputs and never publishes a damaged copy',async()=>{
    const folders=await files();
    const base=original.source.baseImage;
    const bytes=await fs.readFile(base);
    try{
      await fs.appendFile(base,'changed');
      await assert.rejects(save(),/登记输入已改变.*base.png/);
      assert.deepEqual(await files(),folders);
      assert.deepEqual(read(original.id),original);
    }finally{await fs.writeFile(base,bytes);}
    const copy=await save();
    assert.deepEqual(read(copy.id).paint.textureSets,original.paint.textureSets);
  });
  await t.test('a concurrent source revision cancels a pending copy and cleans the staging directory',async()=>{
    const folders=await files();
    const pending=save();
    const edited=commit(original.id,original.revision,next=>{
      next.paint.textureSets.Signal.base.roughness=.381;
      return next;
    });
    await assert.rejects(pending,error=>error.status===409&&error.currentRevision===edited.revision);
    assert.deepEqual(await files(),folders);
    assert.deepEqual(read(original.id),edited);
  });
});
