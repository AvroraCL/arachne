import test from 'node:test';
import assert from 'node:assert/strict';
import {toonLook} from '../public/toon-look.mjs';
import {headAxes} from '../public/toon-pass.mjs';
import {applyProjectRender,sampleAnimation} from '../public/paint-delivery-options.mjs';

test('toon look round-trips through Rust without changing the sampled pose',()=>{
  const base={start:1,end:10,fps:30,tracks:[]};
  const toon=toonLook('joint',{bangs:{role:'hair',width:0},eyes:{role:'eye',width:2}});
  const paint={};
  const apply=style=>applyProjectRender(paint,{op:'animation',clip:{...base,toon:style}});
  apply(toon);
  assert.deepEqual(paint.animation.toon.materials,toon.materials);
  assert.deepEqual(sampleAnimation(paint.animation,2),sampleAnimation(base,2));
  const before=structuredClone(paint);
  for(const patch of [{bands:1},{bands:7},{fringe:-1},{focus:-1},{aperture:10},
    {materials:{bad:{role:'unknown',width:1}}},{materials:{bad:{role:'eye',width:99}}}]){
    assert.throws(()=>apply({...toon,...patch}));
    assert.deepEqual(paint,before);
  }
  apply(undefined);
  assert.equal(paint.animation.toon,undefined);
});

test('face axes rotate with the selected Z-up joint, ignoring translation',()=>{
  const pose=[{kind:'bone',target:'head',matrix:[[0,-1,0,5],[1,0,0,12],[0,0,1,3]]}];
  const [forward,right]=headAxes(pose,'head');
  assert.ok(forward.x===1&&forward.z===0&&right.z===-1&&forward.dot(right)===0);
  assert.equal(headAxes(pose,'missing')[0].z,1);
});
