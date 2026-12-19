// Adapted from Chromove by HAREKAZE-467 (38580bf), GPL-3.0-only. See THIRD_PARTY.md.
// SPDX-License-Identifier: GPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSkinPlan,parseBLK,templateConflicts} from '../public/chromove-wt-plan.mjs';
import {gameArchive,verifyArchive,checkedArchive,crc} from '../public/chromove-wt-archive.mjs';
import {encodeDDS,checkSupplement} from './chromove-dds-reference.mjs';

test('preserve template order despite reverse slot order and reject zero length supplements early',()=>{
  const template=entry('trim','trim.dds')+entry('side_c_dmg','side.dds')+entry('front_c','front.dds');
  const extras=[{name:'trim.dds',size:128}];
  const p=buildSkinPlan([main,other],{template,extras});
  assert.deepEqual(parseBLK(p.blk).map(e=>e.from),['trim*','side_c_dmg*','front_c*','front_n*']);
  assert.throws(()=>buildSkinPlan([main,other],{template,extras:[{name:'trim.dds',size:0}]}),/空文件/);
});
const main={slot:'Panel A',name:'front',material:true,fixed:true};
const other={slot:'Panel B',name:'side',damage:true};
const entry=(from,to,type='replace_tex')=>type+'{from:t="'+from+'*" to:t="'+to+'"}';
test('slot order, material switches, damage suffix, fixed colour param and independent names',()=>{
  const p=buildSkinPlan([main,other],{bundle:'panels.blk'});
  assert.deepEqual(p.files,['front_c.dds','front_n.dds','side_c_dmg.dds']);
  assert.equal(p.name,'panels');
  const m=parseBLK(p.blk);
  assert.equal(m[0].param,'camo_skin_tex');assert.equal(m[1].type,'replace_tex');
  assert.equal(m[2].from,'side_c_dmg*');
  const d=buildSkinPlan([{...other,name:'side_c_dmg.dds',material:true}]);
  assert.deepEqual(d.files,['side_c_dmg.dds','side_n_dmg.dds']);
});
test('matching by source keeps directives and special targets, rewrites TGA and handles comments',()=>{
  const template='\uFEFFname:t="user"; // old template\nset_tex { param:t="camo_skin_tex"; from:t="skin*"; to:t="custom.tga" } /* mapped */\n'+entry('mat','metal.DDS');
  const p=buildSkinPlan([{...main,colorFrom:'skin',normalFrom:'mat*'}],{template});
  assert.deepEqual(p.files,['custom.dds','metal.dds']);
  assert.equal(p.maps[0].type,'set_tex');assert.equal(p.maps[0].param,'camo_skin_tex');
  assert.doesNotMatch(p.blk,/tga/i);
});
test('unknown paths and unsafe directives never reach the game package',()=>{
  for(const input of ['include "other"','other{}',entry('a','../x.dds'),entry('a','C:/x.dds'),entry('a','foo.png'),
    'replace_tex{from:t="a*" from:t="b*" to:t="a.dds"}'])assert.throws(()=>parseBLK(input));
  for(const name of ['CON','../x','a.tga','b\\c',''])assert.throws(()=>buildSkinPlan([{name}]));
  assert.throws(()=>buildSkinPlan([]));
  assert.throws(()=>buildSkinPlan([main,{name:'FRONT'}]),/重复/);
  assert.throws(()=>buildSkinPlan([main,{name:'front',colorFrom:'other'}]),/重名/);
});
test('keep supplemental DDS, share aliases and never add unrelated files',()=>{
  const template=entry('front_c','project.dds')+entry('alias','project.dds')+entry('extra','left.tga');
  assert.throws(()=>buildSkinPlan([main],{template}),/left.dds/);
  const p=buildSkinPlan([main],{template,extras:[{name:'LEFT.DDS'},{name:'unused.dds'}]});
  assert.deepEqual(p.files,['project.dds','front_n.dds','left.dds']);
  assert.equal(p.maps.length,4);
  assert.equal(p.supplements.length,1);
  const q=buildSkinPlan([main],{template,omit:true});
  assert.ok(q.warnings.some(t=>t.includes('extra')));assert.doesNotMatch(q.blk,/left/);
});
test('conflicting source cannot silently override, either explicit resolution works',()=>{
  const template=entry('front_c','a.dds')+entry('front_c','b.dds')+entry('front_c','a.dds');
  assert.equal(templateConflicts(template).get('front_c').length,2);
  assert.throws(()=>buildSkinPlan([main],{template}),/不同映射/);
  for(const i of [0,1]){
    const p=buildSkinPlan([main],{template,choices:new Map([['front_c',i]])});
    assert.equal(p.files[0],i?'b.dds':'a.dds');assert.equal(parseBLK(p.blk).length,2);
  }
});
test('legacy typo correction is visible and only allowed for a simple target filename',()=>{
  const template='name:t="sample"\nreplace_tex{\nfrom:t="front_c*"\nto:t="old.dds\r\n}';
  const p=buildSkinPlan([main],{template});assert.equal(p.warnings.length,2);
  assert.equal(parseBLK(p.blk)[0].to,'old.dds');
});
test('empty or truncated supplemental files are rejected, including missing mip bytes',()=>{
  const valid=encodeDDS(new Uint8Array(64),4,4);
  checkSupplement(valid);
  for(const bytes of [new Uint8Array(0),valid.slice(0,-1),new Uint8Array(256)])assert.throws(()=>checkSupplement(bytes));
});
test('archive supports shared targets, validates both directories and compressed bytes',async()=>{
  const p=buildSkinPlan([main],{template:entry('front_c','art.dds')+entry('second','art.dds')});
  const zip=gameArchive(p);
  for(const name of p.files)await zip.add(name,encodeDDS(new Uint8Array(256),8,8));
  const b=new Uint8Array(await (await zip.finish()).arrayBuffer());
  for(const i of [0,49,b.length-1-22]){
    const changed=b.slice();changed[i]^=128;
    await assert.rejects(verifyArchive(new Blob([changed]),[...p.files,p.name+'.blk']));
  }
});

test('multiple original names share one output without silently replacing another binding',()=>{
  const set={...main,colorAliases:['trim','trim_alt*'],normalAliases:['extra_n']};
  const plan=buildSkinPlan([set]);
  assert.deepEqual(plan.files,['front_c.dds','front_n.dds']);
  assert.deepEqual(parseBLK(plan.blk).map(m=>m.to),['front_c.dds','front_c.dds','front_c.dds','front_n.dds','front_n.dds']);
  assert.throws(()=>buildSkinPlan([set],{template:entry('trim','other.dds')}),/重复/);
  assert.throws(()=>buildSkinPlan([{...set,normalAliases:['../bad']}]),/无效/);
});

test('partial BLK can override one channel while retaining the automatic binding of the other',()=>{
  const autoSources={colorFrom:'base_c',normalFrom:'surface_n'};
  const set={...main,autoSources,...autoSources,colorFrom:'new_c'};
  const template=entry('new_c','paint.dds');
  const plan=buildSkinPlan([set],{template});
  assert.deepEqual(plan.files,['paint.dds','front_n.dds']);
  assert.equal(plan.maps[1].from,'surface_n*');
  assert.throws(()=>buildSkinPlan([{...set,normalFrom:'other_n'}],{template}),/找不到源名/);
});

test('ZIP checksums cover multiple bands, empty files and unaligned byte views',async()=>{
  const storage=new Uint8Array(800003);
  let state=123;
  for(let i=0;i<storage.length;i++){
    state^=state<<13;state^=state>>>17;state^=state<<5;
    storage[i]=state&255;
  }
  const input=storage.subarray(1,-1);
  const {crc32}=await import('node:zlib');
  assert.equal(crc(input),crc32(input));
  const zip=checkedArchive(['a','b']);
  await zip.add('a',input);
  await zip.add('b',new Uint8Array());
  const file=await zip.finish();
  const {unzipSync:unpack}=await import('fflate');
  const entries=unpack(new Uint8Array(await file.arrayBuffer()));
  assert.deepEqual(entries.a,input);
  assert.equal(entries.b.length,0);
  // Match both headers to a forged size, leaving only the streaming check.
  const bytes=new Uint8Array(await file.arrayBuffer()),v=new DataView(bytes.buffer);
  const central=v.getUint32(bytes.length-6,true);
  for(const pos of [22,central+24])v.setUint32(pos,3,true);
  await assert.rejects(verifyArchive(new Blob([bytes]),['a','b']),/ZIP/);
});
