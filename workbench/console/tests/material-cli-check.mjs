import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {paintToolsExecutable} from '../paint-tools.mjs';

const exec=promisify(execFile);
export async function checkMaterialCli({data,doc,paint,json,frame,shell,masked,ink,stop,start,refresh}){
  const executable=path.join(path.dirname(paintToolsExecutable()),process.platform==='win32'?'arachne.exe':'arachne');
  const folder=path.join(data,'projects',doc.id);
  const cli=async(...args)=>JSON.parse((await exec(executable,['--json',...args],{cwd:folder,env:{...process.env,ARACHNE_DATA_DIR:data}})).stdout);
  const set=(value,...flags)=>cli('material','set','--slot','Latch','--layer-id',ink.id,'--roughness',value,...flags);
  const rejected=(code,call)=>assert.rejects(call,error=>JSON.parse(error.stderr).code===code);
  const baseline=structuredClone(doc.paint),expected=structuredClone(baseline);
  const updatedValues={color:'#24a060',metallic:.6,roughness:.37};
  Object.assign(expected.textureSets.Latch.layers.at(-1).values,updatedValues);
  assert.ok((await cli('project','list')).projects.some(p=>p.id===doc.id));
  assert.deepEqual((await cli('material','slots')).objects[0].slots,['Shell','Latch']);
  assert.equal((await cli('material','layers','--slot','Latch')).layers.at(-1).mask.strokes,1);
  const overview=await cli('material','inspect','--name',doc.name);
  assert.equal(overview.project,doc.id);
  assert.equal(overview.writeBlocker.code,'unsaved_draft');
  assert.deepEqual(overview.objects[0].slots,['Shell','Latch']);
  assert.equal(overview.slots.find(s=>s.name==='Shell').layers[0].values.roughness,.17);
  assert.deepEqual(overview.slots.find(s=>s.name==='Latch').layers,(await cli('material','layers','--slot','Latch')).layers);
  const inspect=(...args)=>cli('material','inspect','--name',doc.name,...args);
  const subset=await inspect('--object','Twin panels','--slot','Latch','--layer',ink.name);
  assert.deepEqual(subset.objects.map(o=>o.slots),[['Latch']]);
  assert.deepEqual(subset.slots.map(s=>s.layers.map(l=>l.id)),[[ink.id]]);
  assert.deepEqual(Object.values(subset.slots[0].layers[0].editability).map(v=>v.editable),[true,true,true]);
  assert.equal(overview.slots.find(s=>s.name==='Latch').layers[0].editability.roughness.code,'driven_channel');
  const shellLayer=overview.slots.find(s=>s.name==='Shell').layers[0];
  assert.equal(shellLayer.editability.metallic.code,'inactive_channel');
  await rejected('not_found',()=>inspect('--object','缺失的物体'));
  await rejected('not_found',()=>inspect('--slot','Shell','--layer',ink.name));
  await rejected('not_found',()=>cli('material','inspect','--name','缺失的工程'));
  await rejected('unsaved_draft',()=>set('.37'));
  await json(paint+'/save-checkpoint',{revision:doc.revision});
  assert.equal((await inspect('--slot','Latch')).writeBlocker,null);
  await rejected('conflict',()=>set('.37','--if-revision','0'));
  await rejected('not_found',()=>cli('material','set','--slot','Shell','--layer-id',ink.id,'--roughness','.37'));
  await rejected('driven_channel',()=>cli('material','set','--slot','Latch','--layer','源材质贴图','--roughness','.37'));
  const byName=(...args)=>cli('material','set','--name',doc.name,'--layer',ink.name,...args);
  await assert.rejects(()=>byName('--roughness','.81','--expect-roughness','.72'),error=>{
    const {code,details}=JSON.parse(error.stderr);
    return error.code===4&&code==='conflict'&&details.actual===.81&&details.expected===.72&&details.revision===doc.revision;
  });
  assert.deepEqual((await refresh()).paint,baseline);
  await rejected('inactive_channel',()=>cli('material','set','--layer-id',shellLayer.id,'--color','#ffffff','--metallic','.5'));
  await rejected('not_found',()=>byName('--roughness','.37','--verify-slot','缺失的槽'));
  assert.equal((await refresh()).revision,doc.revision);
  assert.deepEqual((await refresh()).paint,baseline);
  const saved=await byName('--color','#24A060','--metallic','.6','--roughness','.37','--verify-slot','Shell','--expect-roughness','.81','--if-revision',String(doc.revision));
  assert.equal(saved.revision,doc.revision+1);
  assert.deepEqual(saved.changes,Object.entries(updatedValues).map(([k,after])=>({
    slot:'Latch',layerId:ink.id,layer:ink.name,field:'values.'+k,before:ink.values[k],after
  })));
  assert.equal(saved.verification.maskUnchanged,true);
  assert.equal(saved.verification.otherPaintUnchanged,true);
  const v=saved.verification;
  assert.equal(v.source,'formalProjectReadback');
  assert.equal(v.revision,saved.revision);
  assert.equal(v.savedValues.roughness,.37);
  assert.deepEqual(v.slotDetails,[{slot:'Shell',layers:baseline.layers.map(({id,name,values})=>({id,name,values}))}]);
  assert.deepEqual(v.mask.after,v.mask.before);
  assert.equal(v.mask.after.summary.strokes,1);
  assert.match(v.mask.after.sha256,/^[a-f0-9]{64}$/);
  const noop=await set('.37');
  assert.equal(noop.changed,false);
  assert.deepEqual(noop.verification.slotDetails,[]);
  assert.equal(noop.verification.verifiedSlotCount,2);
  assert.equal(noop.verification.source,'currentFormalProject');
  assert.deepEqual(noop.changes,[]);
  assert.equal(noop.revision,saved.revision);
  const afterEdit=(await refresh()).paint;
  assert.deepEqual(afterEdit,expected);
  assert.equal(JSON.stringify(afterEdit),JSON.stringify(expected),'修改参数后保留材质槽、素材和节点字段顺序');
  assert.deepEqual(await frame('Shell'),shell);
  const pixels=await frame('Latch'),rough=(x,b)=>b[(128*256+x)*6+4];
  assert.deepEqual([rough(69,masked),rough(69,pixels),rough(186,masked),rough(186,pixels)],[207,94,102,102]);
  const texel=(x,b)=>Array.from(b.subarray((128*256+x)*6,(128*256+x+1)*6));
  assert.deepEqual(texel(69,pixels).slice(0,5),[36,160,96,153,94]);
  assert.deepEqual(texel(186,pixels),texel(186,masked));
  for(let i=5;i<pixels.length;i+=6)assert.equal(pixels[i],masked[i]);
  const undone=await json(paint+'/undo',{revision:saved.revision});
  assert.deepEqual(undone.paint,baseline);
  const redone=await json(paint+'/redo',{revision:undone.revision});
  assert.deepEqual(redone.paint,expected);
  await json(paint+'/save-checkpoint',{revision:redone.revision});
  await stop();

  // Reproduce a process interruption between the history and document renames.
  const stage=await fs.mkdtemp(path.join(folder,'.save-')),files={};
  for(const name of ['history.json','project.json']){
    files[name]=createHash('sha256').update(await fs.readFile(path.join(folder,name))).digest('hex');
  }
  await fs.rename(path.join(folder,'project.json'),path.join(stage,'project.json'));
  await fs.writeFile(path.join(folder,'.save-pending.json'),JSON.stringify({version:1,stage:path.basename(stage),files}));
  await Promise.all(['Shell','Latch'].map(slot=>cli('material','layers','--slot',slot)));
  await assert.rejects(fs.stat(path.join(folder,'.save-pending.json')),{code:'ENOENT'});
  const race=await Promise.allSettled(['.81','.75'].map(value=>byName('--roughness',value,'--expect-roughness','.37')));
  assert.equal(race.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(JSON.parse(race.find(result=>result.status==='rejected').reason.stderr).code,'conflict');
  const restored=race.find(result=>result.status==='fulfilled').value;
  assert.equal(restored.before,.37);
  const final=await set('.37','--if-revision',String(restored.revision));
  await start();
  const reopened=await refresh();
  assert.equal(reopened.revision,final.revision);
  assert.deepEqual(reopened.paint,expected);
  assert.equal(JSON.stringify(reopened.paint),JSON.stringify(expected),'离线写入并重开后原有顺序不变');
  assert.deepEqual(await frame('Latch'),pixels);
  assert.deepEqual(await frame('Shell'),shell);
  assert.equal((await json(paint+'/save-checkpoint')).revision,final.revision);
  const shellId=reopened.paint.layers[0].id;
  const variants=await json(paint+'/commands',{revision:final.revision,operations:[
    {op:'group',ids:[shellId],patch:{name:'锁定区域'}},
    {op:'add',kind:'fill',patch:{name:ink.name}},
    {op:'add',kind:'fill',patch:{name:'同名层'}},{op:'add',kind:'fill',patch:{name:'同名层'}}
  ]});
  const group=variants.paint.layers.find(l=>l.name==='锁定区域');
  const locked=await json(paint+'/commands',{revision:variants.revision,operations:[{op:'update',id:group.id,patch:{locked:true}}]});
  await json(paint+'/save-checkpoint',{revision:locked.revision});
  const lockedLayer=(await inspect('--slot','Shell','--layer',shellLayer.name)).slots[0].layers[0];
  assert.equal(lockedLayer.editability.color.code,'locked');
  assert.ok(lockedLayer.editability.color.reason.includes('锁定区域'));
  await rejected('locked',()=>cli('material','set','--slot','Shell','--layer-id',shellId,'--roughness','.37'));
  await assert.rejects(()=>byName('--roughness','.9','--expect-roughness','.37'),error=>{
    const {code,details}=JSON.parse(error.stderr);
    return code==='ambiguous'&&details.matches.length===2&&details.matches.map(m=>m.slot).sort().join(',')==='Latch,Shell';
  });
  assert.equal((await byName('--slot','Latch','--roughness','.37','--expect-roughness','.37')).changed,false);
  const candidates=locked.paint.layers.filter(l=>l.name==='同名层').map(l=>l.id);
  await assert.rejects(()=>cli('material','set','--slot','Shell','--layer','同名层','--roughness','.37'),error=>{
    const report=JSON.parse(error.stderr);
    return report.code==='ambiguous'&&JSON.stringify(report.details.candidates)===JSON.stringify(candidates);
  });
  assert.equal((await refresh()).revision,locked.revision);
  console.log('PASS native CLI ownership, draft, conflict, idempotence, undo/redo, interrupted save and offline reopen. Latch 207 → 94, mask 102, Shell byte-identical.');
}
