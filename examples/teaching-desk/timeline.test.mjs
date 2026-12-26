import {test} from 'node:test';
import assert from 'node:assert/strict';
import {planLesson} from './timeline.mjs';

test('ten seconds at eight fps emits all eighty fixed timestamps with no wall-clock gaps',()=>{
  const p=planLesson([{timeSec:0},{timeSec:1.25},{timeSec:3},{timeSec:9}]);
  assert.equal(p.count,80);assert.equal(p.frames.length,80);
  assert.equal(p.frames[0].timestamp_us,0);assert.equal(p.frames[79].timestamp_us,9875000);
  assert.equal(p.frames.reduce((n,f)=>n+f.duration_us,0),1e7);
  assert.equal(p.frames[9].stageIndex,0);assert.equal(p.frames[10].stageIndex,1);
  assert.equal(p.frames[23].stageIndex,1);assert.equal(p.frames[24].stageIndex,2);
  assert.equal(p.frames[72].stageIndex,3);assert.equal(p.frames[79].stageIndex,3);
});
test('sub-frame boundaries present the first exact sample after the state transition',()=>{
  const p=planLesson([{timeSec:0},{timeSec:.126}]);
  assert.equal(p.frames[1].stageIndex,0); assert.equal(p.frames[2].stageIndex,1);
});
test('reject incomplete, unordered and out-of-bounds times',()=>{
  for(const s of [[],[{timeSec:.1}],[{timeSec:0},{timeSec:0}],[{timeSec:0},{timeSec:10}],[{timeSec:0},{timeSec:2},{timeSec:1}]])
    assert.throws(()=>planLesson(s));
});
