// Exercise the public binary with a private store and no browser or UI ticket.
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createTestRun} from './test-run-directory.mjs';
import {applyPluginPanel,openPluginProject,savePluginSettings} from './plugin-settings-browser.mjs';
import {pythonExecutable} from './python-runtime.mjs';
import {makePackage} from '../extension-package.mjs';

await using tmp=await createTestRun('extensions-');
const probe=net.createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const port=probe.address().port,base='http://127.0.0.1:'+port;
await new Promise(resolve=>probe.close(resolve));
const exec=promisify(execFile);
const python=(await exec(pythonExecutable(),['-c','import sys;print(sys.executable)'],{encoding:'utf8'})).stdout.trim();
const browserTest=process.argv.includes('--browser');
if(browserTest){
  const dir=path.join(tmp.path,'.extensions');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir,'registry.json'),'{"installed":');
}
async function openCenter(page,project){
  // A cold viewport can signal ready before the browser processes its first
  // pointer event. Share the startup budget through the first interactive tab.
  const deadline=performance.now()+180000;
  const remaining=()=>Math.max(1,Math.ceil(deadline-performance.now()));
  await openPluginProject(page,base,project,remaining());
  await page.locator('#open-settings:enabled').click({timeout:remaining()});
  await page.locator('#settings-dialog[open] #settings-tab-plugins').click({timeout:remaining()});
}
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:['pipe','inherit','inherit'],env:{...process.env,ARACHNE_SERVICE_STDIN:'1',ARACHNE_PLUGIN_PYTHON:python,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_DATA_DIR:tmp.path}
});
const done=once(server,'close');
const bin=process.env.ARACHNE_CLI||path.resolve(process.platform==='win32'?'arachne.exe':'arachne');
// Do not block socket cleanup or Playwright while the CLI renders large tiles.
const cli=async(...args)=>JSON.parse((await exec(bin,
  [...args,'--data-dir',tmp.path,'--json'],{encoding:'utf8',timeout:180000,windowsHide:true})).stdout);
try{
  for(let i=0;i<160;i++){
    if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))break;
    assert.ok(i<159&&server.exitCode===null,'工作台启动失败');
    await delay(125);
  }
  const plugin=(...args)=>cli('plugin',...args);
  const ui=async input=>{
    const r=await fetch(base+'/api/extensions',{method:'POST',headers:{Connection:'close',Origin:base,'X-Arachne-Panel':'extensions','Content-Type':'application/json'},body:JSON.stringify(input)});
    const res=await r.json();if(!r.ok)throw Error(res.error);return res;
  };
  const {project}=await cli('project','open',path.resolve('../../examples/m01/M-01.arcd'));
  const read=()=>fetch(base+'/api/projects/'+project).then(r=>r.json());
  if(browserTest){
    assert.equal((await plugin('list')).damaged,true);
    const before=await read();
    const {launchRenderBrowser}=await import('../render-browser.mjs');
    const browser=await launchRenderBrowser({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    try{
      const page=await browser.newPage();
      page.on('dialog',d=>d.accept());
      await openCenter(page,project);
      await page.getByRole('button',{name:'备份并重建插件记录'}).click();
      await page.locator('[data-plugin="video"]').waitFor();
      assert.equal((await plugin('list')).damaged,false);
      assert.deepEqual(await read(),before);
      console.log('PASS M-01 opens with corrupt registry and UI recovery preserves the project');
    }finally{await browser.close();}
  }
  const sample=async(id,version='1.0.0')=>{
    const folder=path.resolve('../../examples/plugins',id),file=path.join(tmp.path,id+version+'.arcplugin');
    const m=JSON.parse(await fs.readFile(path.join(folder,'manifest.json')));
    const pkg=await makePackage({...m,version},folder,[m.panel??m.executable].filter(Boolean));
    await fs.writeFile(file,pkg);
    assert.equal((await plugin('install',file)).pending,true);
    assert.equal((await plugin('inspect',id)).pending.token,undefined);
    const {pending}=await ui({action:'inspect',id});
    return {action:'approve',id,token:pending.token};
  };
  const packed=path.join(tmp.path,'tint.arcplugin');
  await plugin('pack',path.resolve('../../examples/plugins/tint'),'--output',packed);
  const verified=await plugin('validate',packed);
  assert.equal(verified.kind,'aep');assert.equal(verified.code_executed,false);
  const first=await sample('tint');
  await assert.rejects(plugin('enable','tint'));
  assert.equal((await plugin('list')).plugins.some(p=>p.id==='aep.tint'&&p.enabled),false);
  await ui(first);
  const installedAep=(await plugin('list')).plugins.find(p=>p.id==='aep.tint');
  assert.equal(installedAep.kind,'aep');
  assert.equal(installedAep.installed_by,'agent');
  assert.equal(installedAep.enabled,true);
  assert.ok(!(await plugin('news')).plugin_updates.user_briefing.required);
  assert.ok((await plugin('source','aep.tint')).source.includes('html'));
  assert.ok((await plugin('capabilities')).plugins.some(p=>p.id==='aep.tint'&&p.commands.length===2));
  const run=(key,...args)=>plugin('run',key,'--project',project,...args);
  const slot=(await run('tint.layers')).data.slots[0];
  assert.equal((await run('aep.tint.layers')).data.slots[0].name,slot.name);
  const bomArgs=path.join(tmp.path,'utf8-bom.json');
  await fs.writeFile(bomArgs,'\ufeff{}');
  assert.equal((await run('tint.layers','--from',bomArgs)).data.slots[0].name,slot.name);
  // "aep" is a valid native plugin ID, including without a namespace prefix.
  const alias=await makePackage({id:'aep',api:1,name:'Alias',version:'1.0.0',permissions:['material.read'],
    commands:[{id:'layers',kind:'inspect',label:'Layers'}]},tmp.path,[]);
  await ui({action:'install',package:alias});
  const aliasToken=(await ui({action:'inspect',id:'aep'})).pending.token;
  await ui({action:'approve',id:'aep',token:aliasToken});
  assert.equal((await run('aep.aep.layers')).data.slots[0].name,slot.name);
  assert.equal((await run('aep.layers')).data.slots[0].name,slot.name);
  await ui({action:'remove',id:'aep'});
  const layers=slot.layers.filter(l=>l.kind==='fill'&&l.channels.color&&!l.mapped.includes('color')).slice(0,2).map(l=>l.id);
  assert.equal(layers.length,2);
  const file=path.join(tmp.path,'args.json');
  await fs.writeFile(file,JSON.stringify({slot:slot.name,layers,color:'#3274b6'}));
  await ui(await sample('studio'));
  async function studio(command,args,...flags){
    const input=path.join(tmp.path,'studio.json');
    await fs.writeFile(input,JSON.stringify(args));
    return run('studio.'+command,'--from',input,...flags);
  }
  async function verifyEdit(command,args,check){
    const initial=await read();
    const preview=await studio(command,args,'--preview');
    assert.equal(preview.committed,false);
    assert.ok(preview.changes.length);
    assert.deepEqual(await read(),initial);
    await assert.rejects(studio(command,args),/if-revision/);
    const commit=()=>studio(command,args,'--if-revision',String(preview.revision));
    const saved=await commit();
    assert.equal(saved.revision,initial.revision+1);
    assert.equal(saved.committed,true);
    await assert.rejects(commit(),/修订/);
    await check(await read(),initial,preview);
    await cli('project','undo','--project',project);
    const restored=await read();
    assert.deepEqual(restored.paint,initial.paint);
    assert.equal(restored.source.reviewSource,initial.source.reviewSource);
    console.log('PASS M-01 studio.'+command+' preview, commit, conflict and undo');
  }
  const {objects}=(await studio('objects',{})).data;
  assert.ok(objects.length>1);
  await verifyEdit('array',{node:objects[0].node,axis:'X',count:2,mm:25},(doc,initial,preview)=>{
    assert.ok(preview.changes[0].affected.length);
    assert.notEqual(doc.source.reviewSource,initial.source.reviewSource);
  });
  const address={node:objects[0].node,primitive:0};
  const getMesh=async()=> (await studio('mesh',address)).data;
  const original=await getMesh();
  const windows=[];
  let offset=0;
  do{
    const page=(await studio('page',{...address,offset,limit:Math.ceil(Math.max(original.positions.length,original.triangles.length)/3)})).data;
    assert.equal(page.offset,offset);
    windows.push(page);offset=page.next;
  }while(offset!==null);
  for(const key of ['positions','triangles','uv','normals'])
    if(original[key])assert.deepEqual(windows.flatMap(w=>w[key]),original[key]);
  const row=original.triangles[0][0],xyz=original.positions[row].slice();
  xyz[0]+=.0001;
  const coords=mesh=>mesh.triangles.flatMap(t=>t.map(i=>mesh.uv[i]));
  await verifyEdit('patch',{...address,offset:row,positions:[xyz]},async()=>{
    const edited=await getMesh();
    assert.deepEqual(coords(edited),coords(original));
    assert.ok(edited.positions.some(v=>v.every((x,i)=>x===Math.fround(xyz[i]))));
  });
  await verifyEdit('move',{...address,moves:[[row,xyz]]},async()=>{
    const edited=await getMesh();
    assert.deepEqual(coords(edited),coords(original));
    assert.ok(edited.positions.some(v=>v.every((x,i)=>x===Math.fround(xyz[i]))));
  });
  assert.deepEqual(await getMesh(),original);
  const quad={...address,positions:[[0,0,0],[.1,0,0],[.1,.1,0],[0,.1,0]],
    triangles:[[0,1,2],[0,2,3]],uv:[[0,0],[1,0],[1,1],[0,1]]};
  await verifyEdit('replace',quad,async()=>{
    assert.deepEqual(coords(await getMesh()),coords(quad));
  });
  await assert.rejects(studio('move',{...address,moves:[[999999,xyz]]},'--preview'));
  assert.deepEqual(await getMesh(),original);
  const timeline=(await studio('timeline',{})).data;
  const fade={track:'opacity',target:layers[0],keys:[{frame:timeline.start,values:[0],interpolation:'linear'},
    {frame:timeline.end,values:[1],interpolation:'linear'}]};
  await verifyEdit('keys',fade,async doc=>{
    assert.deepEqual(doc.paint.animation.tracks.find(t=>t.target===fade.target).keys,fade.keys);
    await assert.rejects(studio('keys',fade,'--preview'),/已有关键帧/);
  });
  const clips=[{name:'Idle',start:1,end:3},{name:'Walk',start:4,end:6}];
  await verifyEdit('clips',{clips},async()=>{
    assert.deepEqual((await studio('timeline',{})).data.clips,clips);
    assert.deepEqual((await cli('animation','--project',project)).clips,clips);
  });
  await assert.rejects(studio('clips',{clips:[{name:'Outside',start:1,end:timeline.end+1}]},'--preview'));
  const rigFile=path.join(tmp.path,'rig.json');
  const bone={id:'root',name:'Root',object:objects[0].name,head:[0,0,0],tail:[0,0,1],weight:1};
  await fs.writeFile(rigFile,JSON.stringify({start:1,end:24,fps:24,tracks:[],clips,bones:[bone]}));
  await cli('animation','--project',project,'--from',rigFile);
  const rig=(await studio('timeline',{})).data;
  assert.equal(rig.bones[0].id,'root');
  const pose={track:'bone',target:'root',keys:[{frame:4,values:[0,0,0,0,0,15],interpolation:'linear'}]};
  await assert.rejects(studio('keys',{...pose,target:'missing'},'--preview'));
  await verifyEdit('keys',pose,async doc=>{
    assert.deepEqual(doc.paint.animation.clips,clips);
    assert.equal(doc.paint.animation.tracks[0].keys[0].values[5],15);
  });
  await cli('project','undo','--project',project);
  const targets=(await studio('targets',{})).data;
  const name='插件笔触测试';
  const start=await read();
  const added=await studio('layer',{slot:targets.slots[0].name,name},'--if-revision',String(start.revision));
  const layer=added.data.created[0].id;
  const mark={slot:slot.name,layer,points:[[.2,.4,.8],[.21,.4,1]],radius:.02,opacity:.9};
  await verifyEdit('stroke',{...mark,color:'#3274b6'},doc=>{
    assert.equal(doc.paint.layers.find(l=>l.id===layer).strokes.at(-1).values.color,'#3274b6');
  });
  await verifyEdit('mask',{...mark,value:0},doc=>{
    assert.equal(doc.paint.layers.find(l=>l.id===layer).maskStrokes.at(-1).value,0);
  });
  await cli('project','undo','--project',project);
  assert.deepEqual((await read()).paint,start.paint);
  const image={document:'studio-image',layer:'ink',points:mark.points,radius:.01,opacity:.9,color:'#123456'};
  const seeded=await fetch(base+'/api/projects/'+project+'/paint/commands',{method:'POST',
    headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await read()).revision,operations:[
      {op:'image',action:'create',documentId:image.document},
      {op:'image',action:'addLayer',documentId:image.document,layerId:image.layer,kind:'pixel'}]})});
  assert.ok(seeded.ok);
  const preset={id:'aep-ink',name:'插件散点笔',settings:[['uvRadius',72],['roundness',35],['tipAngle',30],['scatter',20],['grain',25],['pressureSize',true]]};
  await studio('preset',preset,'--if-revision',String((await read()).revision));
  assert.equal((await studio('brushes',{})).data.brushes.find(b=>b.id===preset.id).settings.roundness,35);
  const custom={document:image.document,layer:image.layer,color:image.color,points:[[.2,.2,.4],[.55,.55,1]],seed:42,brush:preset.id};
  const pixels=async()=>{
    const r=await fetch(base+'/api/projects/'+project+'/paint/image-live',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,documentId:image.document,resolution:256})});
    assert.ok(r.ok);
    return createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex');
  };
  const blank=await pixels();
  let drawn;
  await verifyEdit('draw',custom,async doc=>{
    const tip=doc.paint.imageDocuments[image.document].layers.find(l=>l.id===image.layer).strokes.at(-1).tip;
    assert.equal(tip.seed,42);assert.equal(tip.roundness,.35);
    drawn=await pixels();assert.notEqual(drawn,blank);
  });
  assert.equal(await pixels(),blank);
  await plugin('disable','studio');
  await cli('project','redo','--project',project);
  assert.equal(await pixels(),drawn);
  await plugin('enable','studio');
  await cli('project','undo','--project',project);
  await cli('project','undo','--project',project);
  await verifyEdit('image',image,doc=>{
    assert.equal(doc.paint.imageDocuments[image.document].layers.find(l=>l.id===image.layer).strokes.at(-1).color,image.color);
  });
  await cli('project','undo','--project',project);
  const before=await read();
  const settings={width:160,height:128,samples:2,device:'cpu'};
  assert.ok((await studio('info',{})).data.limits.maxDimension>=settings.width);
  await assert.rejects(studio('render',{...settings,width:1},'--preview'));
  const quote=await studio('render',settings,'--preview');
  assert.equal(quote.data,undefined);
  assert.deepEqual(quote.changes[0].settings,settings);
  assert.deepEqual(await read(),before);
  const queued=await studio('render',settings,'--if-revision',String(quote.revision));
  assert.equal(queued.committed,false);
  // Match the archive test's ten-minute render budget. Poll less frequently
  // during 4K material preparation: each status call starts a CLI process.
  async function waitForRender(job){
    const start=performance.now();
    let interval=500;
    for(;;){
      const result=(await studio('status',{job})).data;
      if(result.status==='completed')return result;
      const elapsed=performance.now()-start;
      const remaining=600000-elapsed;
      if(!['queued','running'].includes(result.status)||remaining<=0){
        const detail=await fetch(base+'/api/projects/'+project+'/jobs/'+job,{signal:AbortSignal.timeout(5000)})
          .then(r=>r.text(),()=>JSON.stringify(result));
        assert.fail(`Render ${job} ${result.status} after ${Math.round(elapsed/1000)}s: ${detail.slice(-950)}`);
      }
      await delay(Math.min(interval,remaining));
      interval=Math.min(interval*2,2500);
    }
  }
  const status=await waitForRender(queued.data.id);
  const png=Buffer.from(await (await fetch(base+status.renderUrl)).arrayBuffer());
  assert.equal(createHash('sha256').update(png).digest('hex'),status.sha256);
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[160,128]);
  assert.equal((await read()).revision,before.revision);
  if(process.env.AEP_SHOTS)await fs.writeFile(path.join(process.env.AEP_SHOTS,'plugin-render.png'),png);
  console.log('PASS M-01 render job, PNG dimensions and checksum');
  const clay=await sample('clay');
  await assert.rejects(ui(clay),/单独授权/);
  await ui({...clay,trust:(await plugin('inspect','clay')).pending.digest});
  const clayArgs=path.join(tmp.path,'clay.json');
  await fs.writeFile(clayArgs,JSON.stringify({width:480,height:360}));
  const external=(...args)=>run('clay.render','--from',clayArgs,...args);
  assert.equal((await external('--preview')).data,undefined);
  await assert.rejects(external(),/if-revision/);
  const frame=await external('--if-revision',String(before.revision));
  assert.equal(frame.data.renderer.id,'clay');
  const externalStatus=await waitForRender(frame.data.id);
  assert.match(externalStatus.renderUrl,/external-render/);
  const output=Buffer.from(await (await fetch(base+externalStatus.renderUrl)).arrayBuffer());
  assert.deepEqual([output.readUInt32BE(16),output.readUInt32BE(20)],[480,360]);
  assert.equal(createHash('sha256').update(output).digest('hex'),externalStatus.sha256);
  assert.deepEqual(await read(),before);
  if(process.env.AEP_SHOTS)await fs.writeFile(path.join(process.env.AEP_SHOTS,'external.png'),output);
  console.log('PASS M-01 external renderer via trusted program, GLB, PNG and SHA-256');
  const tint=(...args)=>run('tint.apply','--from',file,...args);
  const installed=await plugin('inspect','tint');
  const packageFile=path.join(tmp.path,'.extensions','packages',installed.digest+'.arcplugin');
  await fs.writeFile(packageFile,'{}');
  await assert.rejects(tint('--preview'),/摘要/);
  assert.equal((await plugin('install',path.join(tmp.path,'tint1.0.0.arcplugin'))).repaired,true);
  const proof=await tint('--preview');
  assert.equal(proof.changes.length,2);assert.deepEqual(await read(),before);
  const preview=path.join(tmp.path,'preview.json');
  await fs.writeFile(preview,JSON.stringify({project,if_revision:before.revision,params:{slot:slot.name,layers,color:'#3274b6'}}));
  const tintPlan=await plugin('plan','aep.tint.apply','--input',preview);
  assert.equal(tintPlan.summary.preview,true);
  const previewJob=await plugin('run','--plan',tintPlan.plan_id,'--key','test-preview','--wait');
  assert.equal(previewJob.verified,true);assert.equal(previewJob.project_changed,false);
  const result=JSON.parse(await fs.readFile(path.join(previewJob.output_directory,'result.json')));
  assert.deepEqual(result.changes,proof.changes);
  assert.equal(result.committed,false);
  assert.deepEqual(await read(),before);
  await assert.rejects(tint(),/if-revision/);
  const rev=['--if-revision',String(before.revision)];
  await assert.rejects(tint(...rev,'--if-preview','bad'),/重新预览/);
  await ui(await sample('tint','1.0.1'));
  await assert.rejects(tint(...rev),/重新预览/);
  await plugin('rollback','tint');
  await ui({action:'lock',id:'tint',locked:false});
  const changed=path.join(tmp.path,'changed.json');
  await fs.writeFile(changed,JSON.stringify({slot:slot.name,layers,color:'#ff0000'}));
  await assert.rejects(run('tint.apply','--from',changed,...rev,'--if-preview',proof.previewToken),/重新预览/);
  assert.deepEqual(await read(),before);
  const applied=await tint(...rev,'--if-preview',proof.previewToken);
  assert.equal(applied.revision,before.revision+1);
  const edited=await read();
  for(const id of layers)assert.equal(edited.paint.layers.find(l=>l.id===id).values.color.toLowerCase(),'#3274b6');
  await assert.rejects(tint('--if-revision',String(before.revision)));
  await cli('project','undo','--project',project);assert.deepEqual((await read()).paint,before.paint);
  await ui(await sample('tint','1.1.0'));
  await plugin('rollback','tint');assert.equal((await plugin('inspect','tint')).manifest.version,'1.0.0');
  await plugin('disable','tint');await assert.rejects(tint('--preview'));await plugin('enable','tint');
  const grant=await sample('swatches');
  await assert.rejects(ui(grant),/单独授权/);
  await ui({...grant,trust:(await plugin('inspect','swatches')).pending.digest});
  assert.ok(Object.keys((await run('swatches.count')).data.colors).length);
  assert.ok((await plugin('context','--project',project)).context.slots.includes(slot.name));
  await assert.rejects(run('camo.textures'));
  // A trusted program can propose the same typed operation, without direct access to the document.
  // AEP fields run in the host. Check the permission boundary and one-round limit.
  await fs.writeFile(path.join(tmp.path,'field.py'),`import json, sys
r=json.load(sys.stdin)
p=r["params"]
out={"gpuCompute":{"rows":[[3,0,0,0,0,1,0,0,0]],"field":[{"type":"attribute","column":0}]}}
if r["method"].endswith("dense"):
    if "gpuResult" in p:
        values=p["gpuResult"]["values"]
        out={"count":len(values),"last":values[-1],"backend":p["gpuResult"]["backend"]}
    else:
        out["gpuCompute"]["rows"]=[[i,0,0,0,0,1,0,0,0] for i in range(65539)]
if "gpuResult" in p and r["method"].endswith("sample"):
    out={"computed":p["gpuResult"]}
print(json.dumps({"jsonrpc":"2.0","id":r["id"],"result":out}))
`);
  for(const allowed of [false,true]){
    const id=allowed?'field-ok':'field-denied';
    const plugin={api:1,id,name:'Fields',version:'1.0.0',executable:'field.py',
      permissions:allowed?['process','gpu.compute']:['process'],
      commands:['sample','repeat','dense'].map(id=>({id,label:id,kind:'rpc'}))};
    await ui({action:'install',package:await makePackage(plugin,tmp.path,['field.py'])});
    const grant=(await ui({action:'inspect',id})).pending;
    await ui({action:'approve',id,token:grant.token,trust:grant.digest});
    if(!allowed)await assert.rejects(run(id+'.sample','--preview'),/GPU/);
    else{
      const sample=await run(id+'.sample','--preview');
      assert.deepEqual(sample.data.computed,{backend:'cpu',values:[3]});
      await assert.rejects(run(id+'.repeat','--preview'),/独立计算/);
      const {data}=await run(id+'.dense','--preview');
      assert.equal(data.count,65539);
      assert.equal(data.last,65538);
      assert.ok(['cpu','gpu'].includes(data.backend));
      console.log('PASS AEP field permission, bounded continuation and dense batch',data.backend);
    }
    await ui({action:'remove',id});
  }
  const rpc={api:1,id:'fade',name:'Fade',version:'1.0.0',permissions:['process','animation.read','animation.write','paint.read','file.input'],
    executable:'fade.py',commands:[{id:'apply',label:'Fade',kind:'rpc'},
      {id:'batch',label:'Batch',kind:'rpc',parameters:{source:'file'}}]};
  await fs.writeFile(path.join(tmp.path,'fade.py'),`import json, sys
r=json.load(sys.stdin)
p=r["params"]
assert "model" not in p and "render" not in p and not p["slots"]
target=next(l["id"] for l in p["paint"]["slots"][0]["layers"] if not l["locked"])
args={"track":"opacity","target":target,"keys":[{"frame":p["animation"]["start"],"values":[0.6],"interpolation":"linear"}]}
action={"kind":"animation.insert","args":args}
if "source" in p["args"]:
    import base64
    source=p["args"]["source"]
    assert source["name"]=="keys.txt"
    other=next(l["id"] for l in p["paint"]["slots"][0]["layers"] if l["id"]!=target and not l["locked"])
    value=float(base64.b64decode(source["data"]))
    extra={"track":"opacity","target":other,"keys":[{"frame":p["animation"]["start"],"values":[value],"interpolation":"linear"}]}
    action={"kind":"animation.batch","args":{"tracks":[args,extra]}}
print(json.dumps({"jsonrpc":"2.0","id":r["id"],"result":{"aepAction":action}}))
`);
  await ui({action:'install',package:await makePackage(rpc,tmp.path,['fade.py'])});
  const proposal=(await ui({action:'inspect',id:'fade'})).pending;
  await ui({action:'approve',id:'fade',token:proposal.token,trust:proposal.digest});
  const plan=await run('fade.apply','--preview');
  assert.equal(plan.changes[0].kind,'animation.insert');
  await run('fade.apply','--if-revision',String(plan.revision));
  assert.equal((await read()).paint.animation.tracks[0].keys[0].values[0],.6);
  await cli('project','undo','--project',project);
  const batchFile=path.join(tmp.path,'batch.json');
  await fs.writeFile(batchFile,JSON.stringify({source:{name:'keys.txt',data:Buffer.from('0.42').toString('base64')}}));
  const batch=(...flags)=>run('fade.batch','--from',batchFile,...flags);
  const basePaint=(await read()).paint;
  const previewBatch=await batch('--preview');
  assert.equal(previewBatch.changes[0].kind,'animation.batch');
  assert.deepEqual((await read()).paint,basePaint);
  const appliedBatch=await batch('--if-revision',String(previewBatch.revision),'--if-preview',previewBatch.previewToken);
  assert.equal(appliedBatch.revision,previewBatch.revision+1);
  assert.deepEqual((await read()).paint.animation.tracks.map(t=>t.keys[0].values[0]),[.6,.42]);
  await assert.rejects(batch('--preview'));
  await cli('project','undo','--project',project);
  assert.deepEqual((await read()).paint,basePaint);
  console.log('PASS M-01 Python RPC file inputs, single and batch animation edits and undo');
  // Verify a third-party reader receives a rendered PNG, not a project path or raw document.
  const reader={api:1,id:'reader',name:'Read PNG',version:'1.0.0',permissions:['process','texture.read'],
    executable:'reader.py',commands:[{id:'read',label:'Dimensions',kind:'rpc',parameters:{tiles:'array'}}]};
  await fs.writeFile(path.join(tmp.path,'reader.py'),`import json, sys, struct
req=json.load(sys.stdin)
p=req["params"]
assert "layers" not in p["slots"][0] and "paint" not in p
with open(p["tiles"][0]["file"], "rb") as f:
    header=f.read(24)
assert header[1:4] == b"PNG"
print(json.dumps({"jsonrpc":"2.0","id":req["id"],"result":{"size":struct.unpack(">II",header[16:24])}}))
`);
  const pack=await makePackage(reader,tmp.path,['reader.py']);
  await ui({action:'install',package:pack});
  const {pending}=await ui({action:'inspect',id:'reader'});
  await ui({action:'approve',id:'reader',token:pending.token,trust:pending.digest});
  const manualNotice=(await plugin('news')).plugin_updates;
  // Both RPC packages above were staged from the panel. CLI-staged packages
  // (including those subsequently approved in the panel) must stay out.
  assert.deepEqual([...manualNotice.user_briefing.plugin_ids].sort(),['aep.fade','aep.reader']);
  await fs.writeFile(file,JSON.stringify({tiles:[{slot:slot.name,tile:1001,channel:'color'}]}));
  const dimensions=(await run('reader.read','--from',file)).data.size;
  assert.ok(dimensions[0]>0&&dimensions[0]===dimensions[1]);
  console.log('PASS RPC texture',dimensions);
  await ui({action:'remove',id:'reader'});
  assert.equal((await fetch(base+'/composition-studio.mjs')).status,200);
  await plugin('disable','video');
  assert.ok(!(await fetch(base+'/composition-studio.mjs')).ok);
  await ui({action:'remove',id:'video'});
  assert.equal((await plugin('inspect','video')).installed,false);
  await ui({action:'restore',id:'video'});
  assert.equal((await plugin('inspect','video')).enabled,true);
  if(browserTest){
    const {launchRenderBrowser}=await import('../render-browser.mjs');
    const browser=await launchRenderBrowser({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    try{
      const page=await browser.newPage({viewport:{width:1440,height:900}});
      page.setDefaultTimeout(16000);
      const errors=[];
      page.on('pageerror',err=>{errors.push(err.message);console.error(err.message);});
      page.on('dialog',d=>d.accept());
      const show=async id=>{
        await page.goto(base+'/paint.html?project='+id);
        await page.locator('#open-settings:enabled').waitFor();
      };
      const capture=async(label,locator=page)=>{
        if(process.env.AEP_SHOTS)await locator.screenshot({path:path.join(process.env.AEP_SHOTS,label+'.png')});
      };
      await openCenter(page,project);
      await page.locator('[data-plugin="tint"]').waitFor();
      await page.locator('[data-plugin="studio"] button[aria-pressed="true"]').waitFor();
      await capture('center',page.locator('#settings-dialog'));
      await savePluginSettings(page);
      const {checkVehiclePreview}=await import('./vehicle-preview-browser.mjs');
      await checkVehiclePreview(page);
      // The center manages installation and grants. Commands live in the viewport.
      const viewport=page.locator('.editor-area[data-editor=viewport]:visible').first();
      const handle=viewport.locator('.model-sidebar-handle:visible');
      const pluginTab=id=>viewport.locator('[data-plugin-tab="aep.'+id+'"]:visible').first();
      if(!await pluginTab('studio').isVisible()&&await handle.isVisible())await handle.click();
      await pluginTab('studio').click();
      const form=page.locator('.extension-dialog');
      const commands=form.getByRole('combobox',{name:'插件命令'});
      await commands.selectOption('array');
      const object=form.locator('fieldset:visible select[name=node]');
      await object.locator('option').nth(1).waitFor({state:'attached'});
      assert.ok(await object.locator('option').count()>2);
      await object.selectOption({index:1});
      await capture('object-picker',form);
      assert.equal(await form.locator('fieldset:visible input[name=count]').inputValue(),'2');
      await commands.selectOption('layer');
      assert.ok(await form.locator('fieldset:visible select[name=slot] option').count()>1);
      await commands.selectOption('render');
      await form.getByRole('button',{name:'预览'}).click();
      await form.locator('pre').filter({hasText:'1200 × 900 PNG'}).waitFor();
      await form.locator('summary').click();
      await form.locator('details pre').filter({hasText:'useProjectCamera'}).waitFor();
      await form.locator('summary').click();
      await capture('studio',form);
      await form.locator('header button').click();
      await form.waitFor({state:'detached'});
      const tab=pluginTab('tint');
      await tab.waitFor({timeout:12000});
      await page.locator('#open-plugins').evaluate(n=>n.click());
      const entry=page.locator('#plugin-manager [data-plugin-id="aep.tint"]');
      await entry.waitFor();
      assert.deepEqual((await entry.innerText()).trim().split(/\s+/),['批量调色','已启用']);
      await entry.getByRole('button').click();
      await entry.locator('button[aria-pressed="false"]').waitFor();
      await tab.waitFor({state:'hidden'});
      await entry.getByRole('button').click();
      await tab.waitFor();
      await page.locator('#plugin-manager [data-close]').click();
      await tab.click();
      const frame=page.frameLocator('iframe[title="批量调色"]');
      await frame.locator('#layers input').first().check();
      await frame.locator('#preview').click();
      await frame.getByText(/待应用/).waitFor();
      await capture('panel',page.locator('.extension-dialog'));
      await applyPluginPanel(page,frame,project);
      if(process.env.AEP_FILM){
        const film=(await cli('project','open',process.env.AEP_FILM)).project;
        const shots=async()=>(await cli('composition','--project',film)).composition;
        const original=await shots();
        await show(film);
        await page.locator('#tracks .clip').first().waitFor();
        await page.waitForTimeout(800);
        await capture('film');
        await page.goto('about:blank');
        await plugin('disable','video');
        await show(film);
        await page.locator('#extension-notice').waitFor();
        assert.equal(await page.locator('#tracks .clip').count(),0);
        const archive=path.join(tmp.path,'without-editors.arcd');
        await cli('project','save','--project',film,'--output',archive);
        const reopened=(await cli('project','open',archive)).project;
        await plugin('enable','video');
        await show(reopened);await page.locator('#tracks .clip').first().waitFor();
        assert.deepEqual((await cli('composition','--project',reopened)).composition,original);
        console.log('PASS film',original.shots.length,'shots and all media references preserved');
      }
      assert.deepEqual(errors,[]);
    }finally{await browser.close();}
  }
  console.log('PASS M-01 approval, preview, edit, revision, undo, update, rollback, trusted RPC, component removal and restore');
}finally{server.stdin.end();await done;}
