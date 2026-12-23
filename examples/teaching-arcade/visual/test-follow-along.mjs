import {test} from 'node:test';
import assert from 'node:assert/strict';
import {candidatePart,mapFollowAlong} from './follow-along.mjs';
import {plan} from './plan.mjs';
test('Y-up absolute position and dimensions map to Z-up UI without negating length',()=>{
 const x=candidatePart({name:'a',shape:'cube',size:[1,2,3],position:[4,5,6],rotation:[12,0,0],bevel:.1,material:{}},{cube:'立方体'});
 assert.deepEqual(x.steps[1].value,[1,3,2]);assert.deepEqual(x.steps[2].value,[12,0,0]);assert.deepEqual(x.steps[3].value,[4,-6,5]);
 assert.equal(x.status,'candidate');assert.equal(x.gaps.length,3);
});
test('unknown primitive and mixed Euler angles are never considered verified',()=>{
 assert.equal(candidatePart({name:'a',shape:'unknown'},{}).status,'unsupported');
 const x=candidatePart({name:'a',shape:'cube',size:[1,2,3],position:[0,0,0],rotation:[1,2,0]},{cube:'立方体'});
 assert(x.gaps.some(s=>s.includes('Euler')));assert(!x.steps.some(s=>s.menu.includes('旋转')));
});
test('proof-bound native arcade maps all committed parts without inventing verified keys',{skip:!process.env.ARCADE_TRAJECTORY},async()=>{
 const m=process.env.ARCADE_TRAJECTORY,p=await mapFollowAlong(await plan(m),m,process.env.ARACHNE_CONSOLE,process.env.ARACHNE_GUI_PROOF_DIR);
 assert.equal(p.stages.length,16);
 assert.equal(p.stages.reduce((n,s)=>n+s.follow.records.length,0),74);
 const verified=p.stages.filter(s=>s.follow.verified);
 assert.deepEqual(verified.map(s=>s.index),[2,11]);assert.deepEqual(verified[0].follow.lines,['S X 1.16 Enter','S Z 1.28 Enter','G Z 0.15 Enter']);
 assert.equal(verified[1].follow.verified.recorded,false);
 assert.equal(p.stages[15].follow.records.length,41);
});
