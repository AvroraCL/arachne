import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

// Exercise the actual offline guide, archive importer, command validator and history.
export async function verifyStudio(cli,dir){
  const {guide}=cli('studio','guide');
  const plan=JSON.parse(guide.split('\n').find(line=>line.startsWith('{"slot"')));
  const file=path.join(dir,'studio.json');
  const write=p=>fs.writeFile(file,JSON.stringify(p));
  const reference=cli('studio','schema','all');
  assert.deepEqual(cli('studio','schema'),reference.plan);
  const {render:output,...sample}=cli('studio','schema','example');
  assert.deepEqual(output,reference.render.defaults);
  assert.deepEqual(cli('studio','schema','example','--brief'),reference.example);
  await write(sample);
  const example=cli('studio','run','--new','Offline example','--from',file,'--brief');
  assert.equal(example.createdLayers,undefined);
  assert.deepEqual(example.slotCounts,{Shell:1,Alloy:1});
  const ex=['--project',example.project];
  const info=cli('studio','inspect',...ex,'--brief');
  assert.deepEqual(info.columns,['node','name','slots']);
  assert.deepEqual(info.objects[0],[0,'Case',['Shell']]);
  await write({...reference.mesh.example,revision:info.revision});
  cli('mesh','--request',file,...ex);
  await write({lighting:reference.lighting.example,shading:reference.camera.shading,
    camera:reference.camera.example,appearance:reference.render.appearance,render:output,
    slots:[{slot:'Shell',layers:reference.draw.examples}]});
  assert.equal(cli('studio','run','--from',file,...ex,'--preview').revision,info.revision);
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
  const material={name:'Dial',color:'#BCBCBC',roughness:.3,metallic:.7};
  const parts2=[...parts,{name:'Dial',shape:'knob',size:[.08,.05,.08],material},
    {name:'Collar',shape:'ring',size:[.12,.01,.12],radius:.04,material},
    {name:'Sweep',shape:'cyclorama',size:[3,1.8,2.6],radius:.55,material}];
  const group=slot=>({slot,regions:{face:[.1,.1,.9,.9]},
    layers:[...Array.from({length:64},(_,i)=>({fill:{name:'Coat '+i,color:'#285853'}})),
      {...plan.layers[2],region:'face'}]});
  const multi={parts:parts2,slots:[group('Default'),group('Dial')],camera:plan.camera};
  await write(multi);
  const run=['run','--from',file];
  const fix=(key,value)=>['--set',key+'='+JSON.stringify(value)];
  assert.throws(()=>studio(...run,'--preview',...fix('/slots/1/slot','Default')),/slots\[1\]/);
  assert.throws(()=>studio(...run,'--preview',...fix('/slots/1/regions/face',[1,1,0,0])),/face/);
  assert.throws(()=>studio(...run,'--if-revision',String(clean.revision)),/Dial/);
  assert.deepEqual(inspect(),clean);
  const result=cli('studio',...run,'--new','Multi');
  assert.equal(result.createdLayers.length,130);
  assert.deepEqual(result.slotCounts,{Default:65,Dial:65});
  assert.equal(result.warnings,undefined);
  assert.ok(result.createdLayers[64].bounds&&result.createdLayers[129].bounds);
  const target=['--project',result.project];
  const snapshot=()=>cli('studio','inspect',...target);
  const before=snapshot();
  assert.equal(before.objects.length,4);
  assert.throws(()=>cli('studio',...run,...target,'--preview'),/128/);
  await write({slots:multi.slots.map(g=>({...g,layers:g.layers.slice(-1)}))});
  assert.equal(cli('studio',...run,...target,'--preview').revision,result.revision);
  assert.deepEqual(snapshot(),before);
  cli('project','undo',...target,'--if-revision',String(result.revision));
  assert.equal(snapshot().camera,null);
  for(const slot of ['Default','Dial']){
    const layers=cli('material','layers','--slot',slot,...target).layers;
    assert.ok(!layers.some(l=>l.name==='Coat 1'));
  }
  console.log('PASS multi-slot studio, per-slot validation, preview and shared undo');
  console.log('PASS studio recipe, dry run, diagnostics, stale revision and one-step undo');
}
