import assert from 'node:assert/strict';
import test from 'node:test';
import {uvTopology} from '../public/uv-topology.mjs';
import {markingRegions} from '../public/uv-marking.mjs';

const part={node:1,primitive:0,indices:[0,1,2,3,4,5],corners:[0,1,2,3,4,5],
  vertices:[[0,0],[.5,0],[0,.5],[1,.5],[.5,1],[1,1]],islands:[0,1]};
const paint={...part,vertices:[[.7,.6],[.9,.6],[.7,.8],[.3,.2],[.1,.4],[.3,.4]],islands:[3,0]};
const frame=(mode,ids,target,source=part)=>{
  const mesh=uvTopology([source]);
  return markingRegions(mesh,mode,new Set(ids),new Set(ids.flatMap(i=>mesh.groups[mode][i])),target&&[target]);
};
test('UV markings use paint corners in selection order, independent of the secondary texture layout',()=>{
  assert.deepEqual(frame(3,[1,0],paint),[[.1,.2,.3,.4],[.7,.6,.9,.8]]);
  assert.deepEqual(frame(2,[0],paint),[[.7,.6,.9,.8]]);
  assert.deepEqual(frame(1,[0,1],paint),[[.7,.6,.9,.8]]);
  assert.deepEqual(frame(0,[0,1,2],paint),[[.7,.6,.9,.8]]);
  assert.deepEqual(frame(3,[1,0]),[[.5,.5,1,1],[0,0,.5,.5]]);
  assert.deepEqual(frame(3,[],paint),[]);
});
test('UV markings never span unrelated paint islands, missing geometry, ambiguous seams or other tiles',()=>{
  for(const change of [{node:2},{primitive:3},{indices:null},{faces:[1,3]},{vertices:[]},{indices:[0,2,1,3,4,5]},{islands:[0,0]}])
    assert.throws(()=>frame(3,[0],{...paint,...change}),/UV 1/);
  assert.throws(()=>frame(3,[0],paint,{...part,islands:[0,0]}),/UV 1/);
  assert.throws(()=>frame(2,[0,1],paint),/UV 1/);
  assert.throws(()=>frame(0,[0,1,2],{...paint,islands:[0,0]},{...part,corners:[0,1,2,0,4,5]}),/UV 1/);
  assert.throws(()=>frame(3,[0],{...paint,vertices:paint.vertices.map(([u,v])=>[u+1,v])}),/1001/);
});

test('primary marking rejects mixed tiles instead of clipping the selection into 1001',()=>{
  const shifted={...part,vertices:part.vertices.map(([u,v],i)=>i<3?[u,v]:[u+1,v-1])};
  for(const [mode,ids] of [[3,[0,1]],[3,[1]],[2,[0,1]],[0,[0,1,3,4,5]]])
    assert.throws(()=>frame(mode,ids,null,shifted),/1001/);
  assert.deepEqual(frame(2,[0],null,shifted),[[0,0,.5,.5]]);
  assert.deepEqual(frame(3,[1]),[[.5,.5,1,1]]);
});
