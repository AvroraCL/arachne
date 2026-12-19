import test from 'node:test';
import assert from 'node:assert/strict';
import {planPath} from '../public/material-path.mjs';

test('path spacing follows distance through corners and skips duplicate inputs',()=>{
  const cfg={angle:90,spacing:100};
  const s=planPath([[0,0],[0,0],[5,0],[5,7]],4,cfg);
  assert.deepEqual(s.map(a=>a.slice(0,2)),[[0,0],[4,0],[5,3],[5,7]]);
  assert.equal(s[2][2],Math.PI);
  assert.equal(planPath([[1,2]],4,cfg).length,1);
  assert.throws(()=>planPath([[0,0],[20000,0]],1,cfg));
});
