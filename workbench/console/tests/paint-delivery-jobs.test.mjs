import test from 'node:test';
import assert from 'node:assert/strict';
import {materialView} from '../public/material-focus.mjs';
import {blocksAutoPreview,isPaintExport,previewState} from '../public/paint-delivery-jobs.mjs';

test('completed previews sort by revision then quality without changing the task list',()=>{
  const doc={revision:3,paint:{}};
  const old={type:'paint-preview',revision:2,status:'completed'};
  const draft={type:'paint-draft',revision:3,status:'completed'};
  const preview={type:'paint-preview',revision:3,status:'completed'};
  const running={...preview,status:'running'};
  const jobs=[old,draft,running,preview];
  assert.deepEqual(previewState(doc,jobs),{available:[preview,draft,old],ready:preview});
  assert.deepEqual(jobs,[old,draft,running,preview]);
  assert.equal(previewState(doc,[old,draft,running]).ready,undefined);
});

test('a secondary material view still requires every original texture set for approval',()=>{
  const doc={revision:1,source:{material:'Porcelain'},paint:{layers:[],textureSets:{Alloy:{layers:[]},Signal:{layers:[]}}}};
  const view=materialView(doc,'Alloy');
  const partial={type:'paint-preview',revision:1,status:'completed',textureSetBakes:{Signal:{}}};
  const complete={...partial,textureSetBakes:{Signal:{},Alloy:{}}};
  for(const target of [doc,view]){
    assert.equal(previewState(target,[partial]).ready,undefined);
    assert.equal(previewState(target,[partial,complete]).ready,complete);
    assert.equal(previewState({...target,revision:2},[complete]).ready,undefined);
    const idle={...partial,unusedTextureSets:['Alloy']};
    assert.equal(previewState(target,[idle]).ready,idle);
    for(const unusedTextureSets of [['Signal'],['Missing'],['Alloy','Alloy'],'Alloy']){
      assert.equal(previewState(target,[{...partial,unusedTextureSets}]).ready,undefined);
    }
  }
});

test('auto-preview skips an attempted revision or an unfinished preview, independently of exports',()=>{
  const job={type:'paint-draft',revision:1,status:'failed'};
  assert.equal(blocksAutoPreview([job],1),true);
  assert.equal(blocksAutoPreview([job],2),false);
  for(const status of ['queued','running'])assert.equal(blocksAutoPreview([{...job,status}],2),true);
  for(const type of ['paint-export','paint-glb-export','paint-texture-export']){
    const task={...job,type};
    assert.equal(isPaintExport(task),true);
    assert.equal(blocksAutoPreview([task],1),false);
  }
  assert.equal(isPaintExport({type:'paint-backup'}),false);
});
