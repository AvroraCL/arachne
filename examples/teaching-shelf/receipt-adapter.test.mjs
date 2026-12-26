import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {reconcile} from './receipt-adapter.mjs';
const trace=JSON.parse(fs.readFileSync(new URL('./trace.json',import.meta.url)));
const snapshot=(parts,revision)=>({revision,sha256:'a'.repeat(64),mesh:parts.map((p,i)=>({id:i,center:[p.center[0],p.center[2],-p.center[1]],size:[p.size[0],p.size[2],p.size[1]],worldVertexSha:p.id+':'+p.center.join(',')}))});
const fixture=()=>({pass:true,steps:trace.steps.map((s,i)=>({label:s.id,keys:s.keys,request:{body:{revision:i+1,operation:s.duplicate?{type:'duplicateObjects',node:i-4}:undefined}},responses:[{status:200,revision:i+2}],before:snapshot(s.before,i+1),after:snapshot(s.after,i+2)})),final:snapshot(trace.final,7)});
test('fixture matches course, not native proof',()=>assert.equal(reconcile(trace,fixture()).verified,true));
test('failed save cannot attach cues',()=>{const f=fixture();f.pass=false;assert.equal(reconcile(trace,f).verified,false)});
test('revision mismatch rejects',()=>{const f=fixture();f.steps[4].request.body.revision=0;assert.equal(reconcile(trace,f).verified,false)});
test('duplicate source modified rejects',()=>{const f=fixture();f.steps[4].after.mesh[0].worldVertexSha='different';assert.equal(reconcile(trace,f).verified,false)});
test('unobserved keys cannot attach',()=>{const f=fixture();f.steps[4].keys=[];assert.equal(reconcile(trace,f).verified,false)});
test('wrong final geometry rejects',()=>{const f=fixture();f.final.mesh[2].center[1]=.99;assert.equal(reconcile(trace,f).verified,false)});

test('HTTP failure cannot attach cues',()=>{const f=fixture();f.steps[4].responses=[{status:500,revision:6}];assert.equal(reconcile(trace,f).verified,false)});
test('different prior model cannot attach cues',()=>{const f=fixture();f.steps[4].before.sha256='b'.repeat(64);assert.equal(reconcile(trace,f).verified,false)});
test('recorded persisted native shelf endpoints',()=>assert.equal(reconcile(trace,JSON.parse(fs.readFileSync(new URL('./evidence/report.json',import.meta.url)))).verified,true));
