import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';
import {overlay,background,choosePopover} from './lesson-visuals.mjs';
import {buildPlan,semanticFrame} from '../../../../examples/teaching-shelf/visual/plan.mjs';
import {overlay as arcadeOverlay} from '../../../../examples/teaching-arcade/visual/ui.mjs';
import {miniOverlay} from '../../../../examples/teaching-arcade/native-follow-along/source/mini-course-overlay.mjs';
const p=await buildPlan();
const rendered=(f)=>({grid:[[0,0,100,100]],anchors:{active:f.active!=null?[810,350]:null,source:f.source!=null?[930,440]:null},axisGuide:{delta:[20,15],center:[600,400],axis:'X'}});
test('exact pre-refactor V8 A serialization for all 514 frozen reference frames',()=>{
 const h=createHash('sha256');for(const f of p.frames){const r=rendered(f);h.update(overlay(f,r,p));h.update(background(f,r,p.W,p.H));}
 assert.equal(h.digest('hex'),'8709470c4738c174027b8e783b8b5a7c1fa558e98d90212dd4e9afa08a03b200');
});
test('A/B/C share all geometric and camera state; C ignores authored display metadata',()=>{
 const ops=new Map();for(const f of p.frames){
  const b=semanticFrame(f,'raw'),c=semanticFrame(f,'automatic');
  assert.equal(b.parts,f.parts);assert.equal(c.parts,f.parts);assert.equal(b.camera,f.camera);assert.equal(c.camera,f.camera);
  if(f.step){const noManual={...f,op:{...f.op,title:'WRONG PRIVATE TITLE',value:'WRONG PRIVATE VALUE'}};assert.equal(semanticFrame(noManual,'automatic').op.title,c.op.title);assert.equal(semanticFrame(noManual,'automatic').op.value,c.op.value);assert.equal(b.activeLabel,'');assert.ok(c.op.title);ops.set(f.step,c);}
 }
 assert.equal(ops.size,9);assert.equal([...ops.values()].filter(f=>f.op.recorded).length,6);assert.ok([...ops.values()].every(f=>f.op.annotation));
});
test('spatial callout is only rendered with a genuine anchor; duplicate keeps source and active apart',()=>{
 const f=p.frames.find(f=>f.step===5&&f.confirmed),x=semanticFrame(f,'automatic');
 const both=overlay(x,rendered(f),p).toString();assert.match(both,/当前选中 · plate-2/);assert.match(both,/源件 · plate-1/);
 const hidden=overlay(x,{anchors:{},grid:[]},p).toString();assert.doesNotMatch(hidden,/当前选中 · plate-2|源件 · plate-1/);
 const overlap=overlay({...x,copyOverlap:true},rendered(f),p).toString();assert.doesNotMatch(overlap,/源件 · plate-1/);
});
test('CLI candidate names/params but no physical-key claim; native GUI sibling restores selected object annotation',()=>{
 const stage={title:'authored manual',active:['Washer'],source:[],partCount:1,names:['Washer'],cue:{name:'part add',parts:[{name:'Washer',shape:'ring',size:[.078,.003,.078],radius:.034}],operations:[{kind:'part add',parts:[{name:'Washer',shape:'ring',size:[.078,.003,.078],radius:.034}]}]},follow:{status:'unsupported',records:[{object:'Washer',status:'unsupported',steps:[]}]}}
 const plan={W:1280,H:720,stages:[stage],frames:Array(20).fill({}),fps:24,pre:7,hold:13,intro:0,title:'CLI'};
 const f={kind:'work',phase:'committed',index:10,stage:0,shot:0,local:10},r={anchors:{active:[810,350]}};
 const svg=arcadeOverlay(f,r,plan).toString();assert.match(svg,/添加 带孔圆环 · Washer/);assert.match(svg,/当前选中 · Washer/);assert.match(svg,/无已核验直接界面映射|无直接入口/);assert.doesNotMatch(svg,/真实操作|Shift\+A|undefined mm/);
 const m=miniOverlay({kind:'work',action:0,group:'g',phase:'pause',index:1,keyIndex:1},{actions:[{title:'移动',keys:['G','X','1','Enter'],activeName:'Button',sourceName:'Seed',duplicate:true}],groups:[{first:0,id:'g'}],frames:[{group:'g'},{group:'g'}],fps:24},{anchors:{active:[810,350],source:[600,350]}},1280,720).toString();
 assert.match(m,/当前选中 · Button/);assert.match(m,/源件 · Seed/);
});
test('temporary popup only fits a vacant rectangle, never a new fixed column',()=>{
 const w=1280,h=720,mask=new Uint8Array(w*h);
 for(let y=40;y<680;y++)mask.fill(1,y*w+465,y*w+816);
 const r=choosePopover(mask,w,h,360,238,[530,370]);assert.ok(r);for(let y=r.y;y<r.y+r.height;y++)assert.equal(mask.subarray(y*w+r.x,y*w+r.x+r.width).some(Boolean),false);
 assert.equal(choosePopover(new Uint8Array(w*h).fill(1),w,h,360,238,[530,370]),null);
});
