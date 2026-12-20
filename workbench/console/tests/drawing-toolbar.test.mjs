import test from 'node:test';
import assert from 'node:assert/strict';
import {toolbarLayout} from '../public/drawing-toolbar.mjs';

test('drawing toolbar migrates tool sets without losing user order or hiding additions',()=>{
  const ids=['move','brush','pen'];
  assert.deepEqual(toolbarLayout(ids,{order:['brush','removed','brush','move'],hidden:['removed','move','move'],collapse:false}),
    {order:['brush','move','pen'],hidden:['move'],collapse:false});
  assert.deepEqual(toolbarLayout(ids,{order:'move',hidden:{},collapse:null}),{order:ids,hidden:[],collapse:true});
  assert.deepEqual(toolbarLayout(ids,null),{order:ids,hidden:[],collapse:true});
});
