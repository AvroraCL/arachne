import test from 'node:test';
import assert from 'node:assert/strict';
import {BoxGeometry,PlaneGeometry} from 'three';
import {gpuSurfacePlan} from '../public/uv-selection-geometry.mjs';
import {subdividedGeometry} from '../public/subdivision.mjs';

const rest={matrices:[],weights:[],deltas:[]};
test('GPU stencils reproduce Rust subdivision and UV seams on open and closed cages',()=>{
  for(const mesh of [new PlaneGeometry(2,3,3,3),new BoxGeometry(),new BoxGeometry().toNonIndexed()]){
    const p=gpuSurfacePlan(mesh,rest,2),ref=subdividedGeometry(mesh,1);
    assert.equal(p.index.length,ref.attributes.position.count);
    for(const [i,id] of p.index.entries()){
      const point=p.vertex[id*4];
      for(let axis=0;axis<3;axis++){
        let sum=0;
        for(let j=p.range[point*2];j<p.range[point*2+1];j++)
          sum+=p.source[p.weights[j*2]*8+axis]*p.weights[j*2+1];
        assert.ok(Math.abs(sum-ref.attributes.position.getComponent(i,axis))<1e-6);
      }
      for(let axis=0;axis<2;axis++)assert.ok(Math.abs(p.uv[id*2+axis]-ref.attributes.uv.getComponent(i,axis))<1e-6);
    }
  }
});
test('sparse shapes precede bone edits, independent joints keep duplicate vertices separate',()=>{
  const mesh=new PlaneGeometry().toNonIndexed(),matrices=new Float64Array(18);
  matrices[17]=1;
  const skin={matrices,weights:[3,.5],deltas:[3,0,1,2,3]};
  const p=gpuSurfacePlan(mesh,skin,1);
  assert.deepEqual(Array.from(p.source.slice(28,31)),[0,1,2]);
  assert.deepEqual(Array.from(p.influence),[1,2,3,0,.5,0,0,0]);
  assert.notEqual(p.index[1],p.index[3]);
  assert.equal(gpuSurfacePlan(mesh,rest,1).index[1],gpuSurfacePlan(mesh,rest,1).index[3]);
  assert.equal(gpuSurfacePlan(mesh,skin,0).vertex.length,24);
  matrices[16]=.5;
  assert.equal(gpuSurfacePlan(mesh,skin,1),null);
  mesh.setIndex([0,1,900]);
  assert.equal(gpuSurfacePlan(mesh,rest,1),null);
});
