import assert from 'node:assert/strict';
import test from 'node:test';
import {copyDrawingMask,copiedDrawingMask,pastedDrawingMask,maskDropTarget} from '../public/drawing-mask-transfer.mjs';

test('mask clipboard is private to a project and board, and rejects changes before paste',()=>{
  const project={},origin={id:'p',documentId:'sheet',revision:1};
  const layer={id:'x',name:'Layer',maskEnabled:false,maskStrokes:[{value:.5}],maskRaster:{asset:'bitmap'}};
  copyDrawingMask(project,origin,layer);
  assert.equal(copiedDrawingMask({},origin),null);
  assert.equal(copiedDrawingMask(project,{...origin,id:'other'}),null);
  assert.equal(copiedDrawingMask(project,{...origin,documentId:'other'}),null);
  assert.equal(pastedDrawingMask(project,{...origin,revision:2},[{...layer,name:'Renamed'}]),'x');
  assert.throws(()=>pastedDrawingMask(project,origin,[]),/重新复制/);
  assert.throws(()=>pastedDrawingMask(project,origin,[{...layer,maskEnabled:true}]),/重新复制/);
  layer.maskStrokes[0].value=.75;
  assert.throws(()=>pastedDrawingMask(project,origin,[layer]),/重新复制/);
  copyDrawingMask(project,origin,layer);
  assert.equal(pastedDrawingMask(project,origin,[layer]),'x');
});

test('mask drop is never a layer reorder, cannot modify a locked source or target, and warns before replacing',()=>{
  const source={id:'x',maskEnabled:true},target={id:'y',name:'photo'},group={name:'parent'};
  assert.equal(maskDropTarget(source,source),null);
  assert.equal(maskDropTarget({},target),null);
  assert.equal(maskDropTarget(source,target,null,group,true).blocked,true);
  assert.equal(maskDropTarget(source,target,group).copy,true);
  assert.equal(maskDropTarget(source,target,null,null,true).copy,true);
  const move=maskDropTarget(source,target);
  assert.equal(move.edge,'mask');assert.equal(move.copy,false);
  target.maskRaster={asset:'bitmap'};
  assert.match(maskDropTarget(source,target).note,/确认替换/);
});
