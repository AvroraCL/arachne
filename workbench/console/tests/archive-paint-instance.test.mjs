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

test('only an archive-verified sky reference survives the editor handoff',async()=>{
  const {worldDefaults}=await import('../public/lighting-state.mjs');
  const {renderLightingDefaults}=await import('../public/render-lighting.mjs');
  const hash='ab'.repeat(32),token={rgbe:hash};
  const source=patch=>({layers:[],renderLighting:{
    ...renderLightingDefaults,world:{...worldDefaults,sky:'hdr',hdr:token,...patch}
  }});
  const restored=restoreArchivedPaint(source({}),hash);
  assert.deepEqual(restored.renderLighting.world.hdr,token);
  assert.throws(()=>restoreArchivedPaint(source({})));
  assert.throws(()=>restoreArchivedPaint(source({}),'0'.repeat(64)));
  assert.throws(()=>restoreArchivedPaint(source({hdr:{...token,extra:true}}),hash));
  assert.throws(()=>restoreArchivedPaint(source({fog:3}),hash));
  assert.throws(()=>restoreArchivedPaint({layers:[]},hash));
});
