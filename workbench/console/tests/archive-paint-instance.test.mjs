import assert from 'node:assert/strict';
import test from 'node:test';
import {restoreArchivedPaint} from '../public/paint-delivery-options.mjs';

test('cross-set instances survive archive validation for groups and nested layers',()=>{
  const layers=[
    {kind:'group',id:'g',instanceId:'outer'},
    {kind:'fill',id:'f',parentId:'g',instanceId:'shell'},
    {kind:'paint',id:'p',parentId:'g',instanceId:'ink',strokes:[]}
  ];
  const paint={layers,textureSets:{Trim:{base:{},layers:layers.map(l=>({...l,id:'x'+l.id,
    ...(l.parentId?{parentId:'x'+l.parentId}:{})}))}}};
  assert.deepEqual(restoreArchivedPaint(paint),paint);
  assert.deepEqual(restoreArchivedPaint({layers:[{kind:'fill',id:'f'}]}),{layers:[{kind:'fill',id:'f'}]});
});

test('only well-formed instance identifiers are accepted, with unknown attributes still rejected',()=>{
  const restore=fields=>restoreArchivedPaint({layers:[{kind:'fill',id:'a',...fields}]});
  for(const instanceId of [null,{},1,'','a/b','a'.repeat(101)]){
    assert.throws(()=>restore({instanceId}),/图层实例编号无效/);
  }
  assert.throws(()=>restore({instanceId:'valid',unknown:true}),/不支持的属性/);
});
