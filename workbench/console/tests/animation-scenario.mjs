import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

export async function verifyAnimation(cli,dir){
  const {project}=cli('project','open',path.resolve('../../examples/m01/M-01.arcd'));
  const edit=(...args)=>cli(...args,'--project',project);
  const animation=(...args)=>edit('animation',...args);
  const history=()=>edit('project','history');
  const file=path.join(dir,'motion.json');
  const key=(frame,...values)=>({frame,values,interpolation:'linear'});
  const write=(angle,weight)=>fs.writeFile(file,JSON.stringify({
    start:1,end:240,fps:24,
    bones:[{id:'root',name:'Root',object:'Keel',head:[0,0,0],tail:[0,0,1],weight:1}],
    shapes:[{id:'s',name:'Shape',object:'Keel',deltas:{0:[.1,0,0]}}],
    tracks:[
      {kind:'bone',target:'root',keys:[key(1,0,0,0,0,0,0),key(240,0,0,0,0,0,angle)]},
      {kind:'shape',target:'s',keys:[key(1,0),key(240,weight)]}
    ]
  }));

  // #23: two editors start with the same rig and adjust different tracks.
  await write(30,1);
  const initial=animation('--from',file);
  const save=()=>animation('--from',file,'--if-revision',String(initial.revision));
  await write(45,1);
  const updated=save();
  assert.equal(updated.revision,initial.revision+1);
  const before=history();
  await write(30,.7);
  assert.throws(save,e=>{
    const error=JSON.parse(e.stderr);
    return e.status===4&&error.code==='conflict'&&error.details.currentRevision===updated.revision;
  });
  assert.deepEqual(animation(),updated.animation);
  assert.deepEqual(history(),before);
  edit('project','undo');
  assert.deepEqual(animation(),initial.animation);
  console.log('PASS M-01 guarded animation import, stale file rejection and undo');
}
