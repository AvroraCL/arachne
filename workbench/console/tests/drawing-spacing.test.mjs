import assert from 'node:assert/strict';
import {test} from 'node:test';
import {imageLayoutGesture} from '../public/uv-selection-geometry.mjs';

const base={pivot:[0,0],offset:[0,0],scale:1,angle:0,layerIds:['moving']};
const bounds=[.12,.30,.17,.375];
const nearby=[[.04,.31,.08,.39],[.22,.31,.25,.40]];
const move=(overrides={},pointer=[0,0],shift=false)=>imageLayoutGesture(
  base,'move',[0,0],pointer,shift,{bounds,nearby,tolerance:[.01,.01],...overrides}
);
const rounded=values=>values.map(v=>Number(v.toFixed(8)));
const transpose=([x,y,r,b])=>[y,x,b,r];

test('moving between two layers equalizes facing gaps and ignores unrelated rows',()=>{
  const result=move({nearby:[nearby[1],[.09,.10,.11,.20],nearby[0]]});
  assert.deepEqual(rounded(result.distances[0]),[.08,.125,.175,.22]);
  assert.equal(rounded(result.transform.offset)[0],.005);
  assert.equal(result.distances[1],null);
  assert.equal(move({tolerance:[.004,.004]}).distances,undefined);
});

test('equal spacing can extend a row or column on either side',()=>{
  const row=[[.26,.2,.31,.3],[.10,.2,.20,.3]];
  const right=move({nearby:row,bounds:[.373,.2,.423,.3]});
  assert.deepEqual(rounded(right.distances[0]),[.20,.26,.31,.37]);
  const top=move({nearby:row.map(transpose),bounds:transpose([-.013,.2,.037,.3])});
  assert.deepEqual(rounded(top.distances[1]),[.04,.10,.20,.26]);
});

test('closer guides, axis locking and cropped document edges are respected',()=>{
  const guided=move({guides:{x:[.121]}});
  assert.equal(guided.snapped[0],.121);
  assert.equal(guided.distances,undefined);
  const vertical=move({},[0,.001],true);
  assert.equal(vertical.transform.offset[0],0);
  assert.equal(vertical.distances,undefined);
  const cropped=move({bounds:[.253,.33,.30,.37],nearby:[],frame:[.25,.30,.75,.70]});
  assert.deepEqual(rounded(cropped.transform.offset),[-.003,0]);
});
