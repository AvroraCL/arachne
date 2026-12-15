import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

// Exercise the actual offline guide, archive importer, command validator and history.
export async function verifyStudio(cli,dir){
  const {guide}=cli('studio','guide');
  const plan=JSON.parse(guide.split('\n').find(line=>line.startsWith('{"slot"')));
  const file=path.join(dir,'studio.json');
  const write=p=>fs.writeFile(file,JSON.stringify(p));
  const {render,...design}=plan;
  const parts=[{name:'Case',shape:'cube',bevel:.002,size:[.36,.14,.24],position:[0,.07,0]}];
  await write({...design,parts});
  const saved=cli('studio','run','--new','Case','--from',file);
  assert.equal(saved.createdLayers.length,3);
  const project=['--project',saved.project],rev=['--if-revision',String(saved.revision)];
  const studio=(...args)=>cli('studio',...args,...project);
  const inspect=()=>studio('inspect');
  const initial=inspect();
  assert.equal(initial.camera.fov,30);
  assert.equal(initial.objects[0].shading.mode,'auto');
  assert.equal(initial.lighting.preset,'studio');
  assert.equal(studio('lights','--preset','metal','--preview').committed,false);
  assert.equal(studio('lights','--preset','soft','--preview').committed,false);
  assert.throws(()=>studio('shade','--objects','999','--mode','auto',...rev),/shading\[0\]/);
  await write({...plan,render:{...render,width:1}});
  assert.throws(()=>studio('run','--from',file,...rev),/render/);
  await write({...plan,layers:[...plan.layers,{name:'bad',rect:[0,1,0,1]}]});
  assert.throws(()=>studio('run','--from',file,'--preview'),/layers\[3\]/);
  const repair=['--set','/layers/3/rect=[0.1,0.2,0.4,0.5]','--set','/layers/3/color="#ffffff"'];
  await write({...plan,layers:[...plan.layers,{name:'bad',rect:[0,1,0,1],color:'bad'},plan.layers[2]]});
  const proof=studio('run','--from',file,'--preview',...repair);
  assert.match(proof.warnings[0],/layers\[2\].*layers\[4\]/);
  assert.equal(JSON.parse(await fs.readFile(file)).layers[3].color,'bad');
  assert.throws(()=>studio('run','--from',file,'--preview','--set','/camera/fvo=30'),/fvo/);
  assert.deepEqual(inspect(),initial);
  const undo=cli('project','undo',...project,...rev);
  assert.equal(undo.steps,1);
  const clean=inspect();
  assert.equal(clean.camera,null);
  assert.equal(clean.lighting,null);
  assert.equal(clean.objects[0].shading,undefined);
  assert.throws(()=>studio('lights','--preset','studio',...rev),/conflict/);
  console.log('PASS studio recipe, dry run, diagnostics, stale revision and one-step undo');
}
