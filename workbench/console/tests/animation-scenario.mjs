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
    start:1,end:240,fps:24,clips:[{name:'Walk',start:25,end:48}],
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
  // #24: one read-only snapshot, identical to single-frame sampling.
  const batch=animation('--frames','1:240:2');
  assert.equal(batch.project,project);
  assert.equal(batch.revision,updated.revision);
  assert.equal(batch.fps,24);
  assert.deepEqual(batch.frames.map(row=>row.frame),Array.from({length:120},(_,i)=>2*i+1));
  for(const i of [0,60,119]){
    const {frame,sourceFrame,pose}=batch.frames[i];
    assert.equal(sourceFrame,frame);
    assert.deepEqual(pose,animation('--frame',String(frame)));
  }
  const walk=animation('--clip','Walk','--frames','0:23');
  assert.equal(walk.clip,'Walk');
  assert.equal(walk.frames.length,24);
  // Anchor the stride at the local start, without appending an unaligned end.
  const part=animation('--clip','Walk','--frames','2:23:5');
  assert.deepEqual(part.frames,[2,7,12,17,22].map(i=>walk.frames[i]));
  assert.deepEqual(animation('--clip','Walk','--frames','23:23').frames,[walk.frames[23]]);
  for(const i of [0,23]){
    const pose=animation('--clip','Walk','--frame',String(i));
    assert.deepEqual(walk.frames[i],{frame:i,sourceFrame:25+i,pose});
    assert.deepEqual(pose,animation('--frame',String(25+i)));
  }
  assert.throws(()=>animation('--clip','Walk','--frames','0:24:25'),/片段帧号/);
  for(const args of [['--frames','1:2:0'],['--frames','2:1'],['--frames','1:4097'],
    ['--frames','1:2','--frame','1'],['--frames','1:2','--from',file],
    ['--if-revision','1','--frame','1'],['--if-revision','1','--frames','1:2'],
    ['--clip','Walk'],['--if-revision','1']]){
    assert.throws(()=>animation(...args),e=>e.status===2&&JSON.parse(e.stderr).code==='usage');
  }
  assert.deepEqual(history(),before);
  console.log('PASS M-01 read-only frame ranges, stride, named clips and invalid arguments');
  edit('project','undo');
  assert.deepEqual(animation(),initial.animation);
  console.log('PASS M-01 guarded animation import, stale file rejection and undo');
}
