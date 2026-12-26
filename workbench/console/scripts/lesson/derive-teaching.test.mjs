import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {deriveTeaching} from './derive-teaching.mjs';
import {reconcile} from '../../../../examples/teaching-shelf/receipt-adapter.mjs';
const root=path.resolve(import.meta.dirname,'../../../../');
const read=async p=>JSON.parse(await fs.readFile(path.join(root,p),'utf8'));

test('six real native shelf receipts derive all headings/parameters without authored teaching metadata',async()=>{
  const trace=await read('examples/teaching-shelf/trace.json');
  const report=await read('examples/teaching-shelf/evidence/report.json');
  const rec=reconcile(trace,report);assert.equal(rec.verified,true);
  for(const [i,s] of trace.steps.entries()){
    const operation={tool:s.tool,axis:s.axis,value:s.value,duplicate:s.duplicate};
    const d=deriveTeaching({operation,keys:s.keys,receipt:rec.receipts[i],selection:{active:s.activeId,source:s.duplicate?s.sourceId:null},previous:s.before,next:s.after,truthStatus:'verified'});
    assert.equal(d.truthStatus,'verified');assert.deepEqual(d.keys,s.keys);
    assert(d.title.includes(s.axis));assert(d.cue.includes(String(s.value)));
    assert.equal(d.activeLabel,s.activeId);
    assert.equal(d.sourceLabel,s.duplicate?s.sourceId:null);
    assert.equal(d.parameterLines.some(x=>x.includes('→')),!s.duplicate);
    assert.notEqual(d.title,s.title);
  }
});
test('three recorded-motion delta operations retain equivalence, not claimed original keypresses',async()=>{
  const f=await read('examples/teaching-shelf/evidence/recorded-motion.json');
  const motions=f.steps.filter(x=>x.op==='drag');
  const expected=[['scale','X',0.8,'S'],['translate','Z',0.2,'G'],['rotate','Z',15,'R']];
  assert.equal(motions.length,3);
  for(const [i,m] of motions.entries()){
    const mat=m.value.path.at(-1).slice(1);
    const [tool,axis,value,key]=expected[i];
    if(i===0)assert.equal(mat[0],value);
    if(i===1)assert(Math.abs(mat[13]-value)<1e-10);
    if(i===2)assert(Math.abs(Math.atan2(mat[8],mat[0])*180/Math.PI-value)<1e-10);
    const d=deriveTeaching({operation:{tool,axis,value},keys:[key,axis,String(value),'Enter'],truthStatus:'equivalent',selection:{active:m.value.ids[0]}});
    assert(d.truthLabel.includes('非原始'));assert.equal(d.keys[0],key);
    assert(d.cue.includes(String(value)));assert.equal(d.activeLabel,String(m.value.ids[0]));
  }
});
test('one native batch retains raw shape/rotation/material and zero fields without fabricating shortcut',()=>{
  const parts=[{name:'panel-A',shape:'box',size:[1,2,3],position:[0,0,1],rotation:[10,0,60],bevel:0,material:{name:'a',color:'#123456',metallic:0,roughness:0.5}},{name:'ring-B',shape:'ring',radius:0.2}];
  const op=[{kind:'part add',targets:parts.map(p=>p.name),parameters:{},parts}];
  const d=deriveTeaching({operation:op,parts,selection:{active:'panel-A'},truthStatus:'candidate',keys:['Shift+A']});
  assert.equal(d.title,'添加 方块 · panel-A');assert.equal(d.batchCount,2);assert.equal(d.menuCandidate,null);assert.deepEqual(d.keys,[]);
  assert.equal(d.activeLabel,'panel-A');assert(d.parameterLines.includes('尺寸 1 × 2 × 3 m'));
  assert(d.parameterLines.includes('圆角 0 m'));assert(d.parameterLines.some(x=>x.includes('金属度 0')));
  assert(d.partLines[1].lines.includes('半径 0.2 m'));assert.deepEqual(d.parts,parts);
  assert.deepEqual(deriveTeaching({operation:op,truthStatus:'unsupported',keys:['S','X','1']}).keys,[]);
});
test('unknown and absent context never infer keyboard or dimension from final objects',()=>{
  assert.deepEqual(deriveTeaching({next:[{name:'x',size:[1,2,3]}],keys:['G'],truthStatus:'verified'}).keys,[]);
  const x=deriveTeaching({operation:{kind:'part add',parts:[{name:'x',shape:'box'}]},truthStatus:'candidate'});
  assert.equal(x.title,'添加 方块 · x');assert.deepEqual(x.parameterLines,[]);
  assert.equal(deriveTeaching({}).title,null);
  const y=deriveTeaching({operation:{kind:'part add',parts:[{name:'cube',shape:'cube'}]},truthStatus:'candidate'});
  assert.deepEqual(y.menuCandidate,['物体模式','添加','网格','立方体']);assert.deepEqual(y.keys,[]);
});
test('native mesh and CLI changes keep explicit operation values only, no fictitious geometry editing keys',()=>{
  const x=deriveTeaching({operation:[{kind:'part transform',targets:['x','y'],parameters:{translate:[0,1,0]}},{kind:'mesh',request:{operation:{type:'extrude',distance:0.3,node:5}}},{kind:'mesh',readOnly:true}],truthStatus:'unsupported'});
  assert.equal(x.operations.length,2);assert(x.title.includes('网格编辑 · extrude'));assert(x.parameterLines.includes('distance 0.3'));assert.deepEqual(x.keys,[]);
});
