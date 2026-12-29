// Check the same implicit gray masks in CLI, history and real 4K texture delivery.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import sharp from 'sharp';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
import {arachneCliPath} from '../paint-tools.mjs';
import {openM01Fixture} from './m01-fixture.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using tmp=await createTestRun('m01-material-mask-export-');
const sample=await openM01Fixture(tmp.path);
const {read,travel,saveProjectCheckpoint}=await import('../store.mjs');
const {runPaintCommands,restorePaint}=await import('../paint.mjs');
const project=sample.id,primary=sample.source.material;
const send=(doc,...operations)=>runPaintCommands(doc,{revision:doc.revision,operations});
const scoped=edit=>({op:'textureSet',name:'Signal',edit});
const underlay={op:'add',kind:'fill',patch:{name:'底层',channels:{color:true,metallic:true,roughness:true},values:{color:'#101010',metallic:0,roughness:.1}}};
const over=maskBase=>({op:'add',kind:'fill',patch:{...underlay.patch,name:'灰度',maskBase,channelOpacity:{roughness:.5},values:{color:'#e0e0e0',metallic:1,roughness:.9}}});
const initial=await send(sample,underlay,over(.4),scoped(underlay),scoped(over(.75)));
const id=initial.paint.textureSets.Signal.layers.at(-1).id;
const removed=await send(initial,scoped({op:'removeMask',id}));
assert.equal(removed.paint.textureSets.Signal.layers.at(-1).maskBase,undefined);
assert.deepEqual(removed.paint.layers,initial.paint.layers);
for(const direction of ['undo','redo','undo']){
  travel(project,read(project).revision,direction);
  assert.deepEqual(read(project).paint.textureSets,(direction==='undo'?initial:removed).paint.textureSets);
}
saveProjectCheckpoint(project,read(project).revision);
const doc=read(project);
for(const [slot,base] of [[primary,.4],['Signal',.75]]){
  const {stdout}=await promisify(execFile)(arachneCliPath(),
    ['material','layers','--slot',slot,'--project',project,'--json'],{env:{...process.env,ARACHNE_NODE:process.execPath}});
  assert.deepEqual(JSON.parse(stdout).layers.at(-1).mask,{enabled:true,base,image:null,strokes:0,effects:0});
}
console.log('PASS M-01 gray mask removal, history, checkpoint and CLI in two texture sets');

if(process.argv.includes('--export')){
  const {setBaseUrl,submit,getJob,jobDir,stop}=await import('../jobs.mjs');
  setBaseUrl('http://127.0.0.1/');
  async function run(type,options){
    const job=submit(project,type,doc.revision,crypto.randomUUID(),null,null,options);
    const deadline=Date.now()+180000;
    for(;;){
      const state=getJob(project,job.id);
      if(state.status==='completed')return state;
      assert.ok(state.status!=='failed'&&Date.now()<deadline,state.error??state.status);
      await delay(100);
    }
  }
  try{
    const preview=await run('paint-preview');
    const textures=await run('paint-texture-export',{previewId:preview.id,confirmed:true,texturePreset:'unreal-orm'});
    const archive=jobDir(project,textures.id)+'/textures/project.zip';
    const reopened=await restorePaint(archive,await fs.mkdtemp(tmp.path+'/restore-textures-'));
    const restored=read(reopened.id);
    assert.deepEqual(restored.paint.textureSets,doc.paint.textureSets);
    assert.deepEqual(restored.paint.layers,doc.paint.layers);
    const files=unzipSync(await fs.readFile(archive),{filter:({name})=>name==='project-report.json'||name.endsWith('/ORM.png')});
    const report=JSON.parse(Buffer.from(files['project-report.json']));
    for(const [prefix,mask] of [['',.4],[report.textureSets.Signal.directory+'/',.75]]){
      const pixel=await sharp(files[prefix+'presets/unreal-orm/ORM.png']).extract({left:2048,top:2048,width:1,height:1}).raw().toBuffer();
      console.log(prefix||primary,[...pixel]);
      assert.ok(Math.abs(pixel[2]-255*mask)<=1,'masked metallic');
      assert.ok(Math.abs(pixel[1]-255*(.1+.8*.5*mask))<=1,'masked roughness at half opacity');
    }
    console.log('PASS M-01 gray mask ORM channels and reopen from texture archive');
  }finally{stop();}
}
