// External regression assets are not redistributed. Usage is in manual/en/workspace.md.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import path from 'node:path';
import net from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {createTestRun} from './test-run-directory.mjs';
import {arachneCliPath} from '../paint-tools.mjs';
import {sampleAnimation} from '../public/paint-delivery-options.mjs';
const [samples,motion,camera]=process.argv.slice(2);
assert.ok(samples&&motion&&camera,'Provide MMD Tools samples, WAVEFILE motion and camera files');
await using temp=await createTestRun('mmd-');
const probe=net.createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const port=probe.address().port,base='http://127.0.0.1:'+port;
await new Promise(resolve=>probe.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:['pipe','inherit','inherit'],env:{...process.env,ARACHNE_SERVICE_STDIN:'1',ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_DATA_DIR:temp.path}
});
const closed=once(server,'close');
const cli=async(...args)=>JSON.parse((await promisify(execFile)(arachneCliPath(),[...args,'--data-dir',temp.path,'--json'],
  {timeout:180000,windowsHide:true})).stdout);
const project=id=>fetch(base+'/api/projects/'+id).then(r=>r.json());
try{
  for(let i=0;!await fetch(base+'/api/health').then(r=>r.ok,()=>false);i++){
    assert.ok(i<160&&server.exitCode===null,'启动失败');await wait(125);
  }
  const model=path.join(samples,'pmx','初音ミク.pmx'),texture=path.join(samples,'pmx','eye2.bmp');
  const input=['mmd','--model',model,'--texture',texture];

  const full=process.argv.includes('--full');
  const args=[...input,'--motion',motion,'--camera',camera,...(full?[]:['--frames','150'])];
  await assert.rejects(cli(...args),/MMD/);
  await cli('aep','enable','mmd');
  const take=await cli(...args);
  console.log(take);
  const r=take.report;
  assert.ok(r.physics&&r.rigidBodies&&r.joints&&r.ik&&r.boneTracks&&r.shapeTracks&&r.camera);
  assert.equal(r.frames,full?r.sourceFrames:150);
  assert.equal(r.textures,1);
  const sphere=['mmd','--model',path.join(samples,'pmx','巡音ルカ.pmx'),'--no-physics'];
  for(const f of ['eyelu.bmp','ao.bmp','a1.sph','a2.spa','a3.spa','a4.sph','metal.sph'])
    sphere.push('--texture',path.join(samples,'pmx',f));
  const second=await cli(...sphere);
  assert.equal(second.report.textures,7);
  assert.deepEqual(second.report.missingTextures,[]);
  for(const role of ['hair','face','eye'])assert.ok(Object.values(r.materials).some(m=>m.role===role),role);
  assert.equal(r.missingTextures.length,0);
  const off=await cli(...args,...(full?['--frames','150']:[]),'--no-physics');
  assert.equal(off.report.physics,false);
  const pose=await cli(...input,'--pose',path.join(samples,'vpd/test.vpd'),'--no-physics');
  assert.ok(pose.report.boneTracks>0);
  await cli('aep','disable','mmd');
  const persisted=await project(take.id),clip=persisted.paint.animation;
  process.env.ARACHNE_DATA_DIR=temp.path;
  process.env.ARACHNE_ALLOW_EXTERNAL_DATA='1';
  const {renderSceneObjects}=await import('../render-scene-objects.mjs');
  const scene=await renderSceneObjects(persisted);
  const targets=new Set(scene.objectSlots.map(o=>o.name));
  assert.ok([...clip.bones,...clip.shapes].every(b=>targets.has(b.object)));
  const driven=clip.shapes.filter(s=>clip.tracks.some(t=>t.kind==='shape'&&t.target===s.id&&t.keys.some(k=>k.values[0]>0)));
  console.log('Active expressions',driven.map(s=>s.name).join(' '));
  if(full)assert.ok(driven.some(s=>'あいうえお'.includes(s.name)),'Expected a vowel track');
  assert.equal(clip.end,r.frames);
  const manual=(await project(off.id)).paint.animation;
  assert.equal(clip.fps,30);
  assert.equal(clip.toon.head,r.head);
  assert.ok(clip.bones.some(b=>b.id===clip.toon.head));
  assert.deepEqual(clip.toon.materials,r.materials);
  assert.equal(clip.bones.length,r.bones);
  assert.equal(clip.shapes.length,r.morphs);
  const at=(c,frame,kind)=>sampleAnimation(c,frame).filter(k=>k.kind===kind).map(k=>k.values);
  assert.notDeepEqual(at(clip,80,'camera'),at(clip,140,'camera'));
  assert.notDeepEqual(at(clip,120,'bone'),at(clip,10,'bone'));
  assert.notDeepEqual(at(clip,120,'bone'),at(manual,120,'bone'));
  assert.ok(driven.length>0);
  console.log('MMD import, physics, facial motion, camera, VPD and reopen without plugin passed');
}finally{server.stdin.end();await closed;}
