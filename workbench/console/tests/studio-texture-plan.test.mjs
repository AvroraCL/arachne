import {test} from 'node:test';
import assert from 'node:assert/strict';
import {studioTexturePlan} from '../public/studio-texture-plan.mjs';

const MiB=1024**2;
const maps=[{images:true,plan:{cols:2}},{images:false,plan:{cols:3}}];

test('studio budgets packed channels, mipmaps and shared UDIM pages before decoding',()=>{
  const full=studioTexturePlan(2048,5,maps,512*MiB,150*MiB);
  assert.deepEqual(full.cells,[2048,2]);
  assert.equal(full.bytes,Math.ceil(2048**2*5*4*4/3)+4096**2*4+6**2*4);
  const medium=studioTexturePlan(2048,5,maps,256*MiB,200*MiB);
  assert.equal(medium.size,1024);
  assert.ok(medium.bytes<=56*MiB);
  assert.equal(studioTexturePlan(2048,5,maps,256*MiB,280*MiB).size,512);
  assert.equal(studioTexturePlan(2048,5,maps,32*MiB,30*MiB,true).size,2048);
});

test('a manual choice preserves map detail within the maximum sheet size',()=>{
  assert.deepEqual(studioTexturePlan(4096,4,maps,128*MiB,50*MiB,true).cells,[2048,2]);
  assert.equal(studioTexturePlan(2048,2,[],512*MiB,0).size,2048);
  assert.throws(()=>studioTexturePlan(2048,200,[],32*MiB,0),/显存预算/);
});
