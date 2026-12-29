import test from 'node:test';
import assert from 'node:assert/strict';
import {materialStrokeDestination} from '../public/material-stroke-save.mjs';

test('material stroke recovery resolves legacy drafts only to a unique owner',()=>{
  const doc={source:{material:'Porcelain'},paint:{layers:[{id:'a'}],textureSets:{
    Signal:{layers:[{id:'b'},{id:'a'}]},Alloy:{layers:[{id:'c'}]}
  }}};
  assert.equal(materialStrokeDestination(doc,'a','Porcelain'),'Porcelain');
  assert.equal(materialStrokeDestination(doc,'a','Signal'),'Signal');
  assert.equal(materialStrokeDestination(doc,'a'),null);
  assert.equal(materialStrokeDestination(doc,'b'),'Signal');
  assert.equal(materialStrokeDestination(doc,'c','Signal'),null);
  assert.equal(materialStrokeDestination(doc,'unknown'),null);
  assert.equal(materialStrokeDestination(doc,'b',null),null);
  assert.equal(materialStrokeDestination(doc,'b','__proto__'),null);
});
