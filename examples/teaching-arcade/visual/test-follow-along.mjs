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
test('unsupported and candidate preserve original material, bevel and bore data instead of silently dropping fields',()=>{
 const material={name:'Paint',color:'#f56d4f',metallic:.08,roughness:.42};
 const original={name:'StartKey',shape:'cylinder',size:[.026,.016,.026],position:[-.14,.772334,-.381],rotation:[12,0,0],bevel:.001,material};
 const x=candidatePart(original,{cylinder:'圆柱体'});
 assert.equal(x.status,'candidate');assert.deepEqual(x.original,original);
 assert(x.details.some(s=>s.includes('1')&&s.includes('圆角')));
 assert(x.details.some(s=>s.includes('#f56d4f')&&s.includes('0.08')&&s.includes('0.42')));
 const ring={name:'Washer',shape:'ring',size:[.02,.004,.02],radius:.006,material};
 const y=candidatePart(ring,{torus:'圆环体'});
 assert.equal(y.status,'unsupported');assert.equal(y.shape,'ring');assert.deepEqual(y.original,ring);
 assert(y.gaps.some(s=>s.includes('radius')));assert(y.details.some(s=>s.includes('0.006')));assert.deepEqual(y.steps,[]);
 assert(!y.reason.includes('torus'));
});
test('missing optional parameters do not synthesize numeric GUI entry',()=>{
 const x=candidatePart({name:'Cube',shape:'cube'},{cube:'立方体'});
 assert.equal(x.status,'candidate');assert.deepEqual(x.steps.map(s=>s.menu.at(-1)),['立方体','F2']);
});
test('all unsupported rows cannot become a candidate stage, mixed rows are explicit and original metadata survive',async()=>{
 const consoleDir=new URL('../../../workbench/console/',import.meta.url).pathname;
 const supported={name:'Key',shape:'cylinder',size:[.026,.016,.026],bevel:.001};
 const unsupported={name:'Bore',shape:'ring',radius:.006};
 const p={stages:[
  {index:0,commands:[],cue:{operations:[]}},
  {index:1,commands:[],cue:{operations:[{kind:'part add',parts:[unsupported]}]}},
  {index:2,commands:[],cue:{operations:[{kind:'part add',parts:[unsupported,supported]}]}},
  {index:3,commands:[],cue:{operations:[{kind:'part transform',targets:['Bore','Key'],parameters:{translate:[.1,0,0],'relative-to':'Panel'},argv:['--translate=.1,0,0']}]}}
 ]};
 await mapFollowAlong(p,new URL('fixture.json',import.meta.url).pathname,consoleDir,undefined);
 assert.equal(p.stages[1].follow.status,'unsupported');
 assert.deepEqual(p.stages[1].follow.counts,{candidate:0,unsupported:1});
 assert.equal(p.stages[2].follow.status,'candidate');assert(p.stages[2].follow.hasUnsupported);
 assert.deepEqual(p.stages[2].follow.counts,{candidate:1,unsupported:1});
 assert.equal(p.stages[3].follow.status,'unsupported');assert.equal(p.stages[3].follow.records.length,2);
 assert.deepEqual(p.stages[3].follow.records[0].original.parameters.translate,[.1,0,0]);
 assert.equal(p.stages[3].follow.records[0].original.parameters['relative-to'],'Panel');
 assert(p.stages.slice(1).every(s=>!s.follow.verified));
});
