import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseBLK,buildSkinPlan,templateConflicts,vehicleMaps,verifyReferences} from '../public/wt-delivery-plan.mjs';
import {validateFleet,readPreset,packPreset,fingerprint} from '../public/wt-fleet-files.mjs';
const doc={source:{uvSha256:'a'.repeat(64)},paint:{imageDocuments:{art:{width:2048,height:1024}}}};
const set={name:'main',slot:'body',material:true};
const map=(from,to,type='replace_tex')=>type+'{from:t="'+from+'*" to:t="'+to+'.dds"'+(type==='set_tex'?' param:t="camo_skin_tex"':'')+'}\n';
const both=map('front','main_c','set_tex')+map('n','main_n')+map('front','main_c');
const sample=()=>({version:2,uvSha256:doc.source.uvSha256,views:['left'],viewSize:512,skin:{
  sets:[set],bundle:'vehicle',template:'',size:512,alpha:0,wtSource:true,flip:false,bc3:false,protections:[],
  fleet:{confirmed:true,vehicles:[{id:'alt',template:both,confirmed:false}],assets:[]}
}});
test('two instructions retain their original order across a material mapping',()=>{
  const template=both+map('front','main_c');
  assert.equal(templateConflicts(template).size,0);
  const plan=buildSkinPlan([{...set,colorFrom:'front',normalFrom:'n'}],{template});
  assert.deepEqual(parseBLK(plan.blk),parseBLK(both));
  assert.equal(plan.files.length,2);
  assert.ok(plan.warnings.some(w=>w.includes('多条')));
});
test('shared surfaces are emitted once, no implicit confirmation',async()=>{
  const preset=sample(),fleet=preset.skin.fleet;
  const model=new TextEncoder().encode('{}');
  fleet.model=await fingerprint(model);
  const file=packPreset(preset,{[fleet.model+'.model']:model});
  const restored=await readPreset(file,doc,true);
  assert.deepEqual(restored.preset,preset);
  const plan=validateFleet(doc,preset,true);
  assert.equal(plan.installReady,false);
  assert.deepEqual(plan.files,['main_c.dds','main_n.dds']);
  assert.deepEqual(parseBLK(plan.vehicles[0].blk),parseBLK(both));
  fleet.vehicles[0].confirmed=true;
  assert.equal(validateFleet(doc,preset,true).installReady,true);
  await assert.rejects(readPreset(packPreset(preset,{[fleet.model+'.model']:new Uint8Array([0])}),doc,true),/指纹/);
});
test('per-vehicle overrides stay local, documents require stable IDs and original UV',()=>{
  const p=sample(),fleet=p.skin.fleet;
  fleet.vehicles.push({id:'alt2',template:map('front','panel_c')});
  assert.throws(()=>validateFleet(doc,p,true),/alt2 缺少/);
  const asset={file:'panel_c.dds',sha256:'c'.repeat(64),documentId:'art',imageSha256:'d'.repeat(64)};
  fleet.assets.push(asset);
  const plan=validateFleet(doc,p,true);
  assert.deepEqual(plan.assets[0],{...asset,width:2048,height:1024});
  assert.equal(plan.files.length,3);
  assert.deepEqual(plan.vehicles[0].files,['main_c.dds','main_n.dds']);
  assert.deepEqual(plan.vehicles[1].files,['panel_c.dds']);
  assert.throws(()=>verifyReferences({...plan,files:plan.files.slice(0,2)}),/引用/);
  asset.documentId='unknown';
  assert.throws(()=>validateFleet(doc,p,true),/文档/);
  asset.documentId='art';
  fleet.assets.push({...asset});
  assert.throws(()=>validateFleet(doc,p,true),/重名/);
  p.uvSha256='b'.repeat(64);
  assert.throws(()=>validateFleet(doc,p,true),/UV/);
});
test('rejects dirty templates, contradictory destinations and unsafe vehicle names',()=>{
  for(const text of [map('C:\\private\\skin','main_c'),map('skin@0xabc','main_c'),map('skin','../foo'),both+map('front','other')])
    assert.throws(()=>vehicleMaps(text));
  for(const id of ['VeHicLe','COM1','../other','x.blk','']){
    const p=sample();p.skin.fleet.vehicles[0].id=id;
    assert.throws(()=>validateFleet(doc,p,true));
  }
});
