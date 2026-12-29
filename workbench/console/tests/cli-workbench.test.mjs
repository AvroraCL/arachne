import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {paintToolsExecutable} from '../paint-tools.mjs';

function cliExecutable(){
  const dir=path.dirname(paintToolsExecutable());
  return path.join(dir,process.platform==='win32'?'arachne.exe':'arachne');
}

function runCli(args,env={}){
  return spawnSync(cliExecutable(),args,{
    encoding:'utf8',
    windowsHide:true,
    env:{...process.env,...env}
  });
}

test('Rust CLI exposes history/undo/redo, render, asset, and text commands and validates inputs',async()=>{
  const help=runCli(['--help']);
  assert.equal(help.status,0,help.stderr);
  assert.match(help.stdout,/\brender\b/);
  assert.match(help.stdout,/\basset\b/);
  assert.match(help.stdout,/\btext\b/);

  const imageHelp=runCli(['image','--help']);
  assert.equal(imageHelp.status,0,imageHelp.stderr);
  assert.match(imageHelp.stdout,/import-layered.*\.psd.*\.ora/);
  assert.match(imageHelp.stdout,/export-layered.*sRGB.*PSD.*ORA.*8 或 16 位/);
  const passHelp=runCli(['image','render','--help']);
  assert.match(passHelp.stdout,/--passes/);
  assert.match(passHelp.stdout,/--link/);
  const layeredHelp=runCli(['image','export-layered','--help']);
  for(const flag of ['--if-revision','--output','--replace','--color-space'])
    assert.ok(layeredHelp.stdout.includes(flag));

  const projectHelp=runCli(['project','--help']);
  assert.equal(projectHelp.status,0,projectHelp.stderr);
  assert.match(projectHelp.stdout,/\bhistory\b/);
  assert.match(projectHelp.stdout,/\bundo\b/);
  assert.match(projectHelp.stdout,/\bredo\b/);

  const renderHelp=runCli(['render','--help']);
  assert.equal(renderHelp.status,0,renderHelp.stderr);
  for(const sub of ['start','batch','objects','status','cancel','retry']){
    assert.match(renderHelp.stdout,new RegExp(`\\b${sub}\\b`));
  }

  // Verify offline render reports a clean JSON error requiring the running workbench.
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-cli-test-'));
  try{
    const offlineRender=runCli(['--data-dir',dir,'--project','demo-missing','--json','render','objects']);
    assert.notEqual(offlineRender.status,0);
    const err=JSON.parse(offlineRender.stderr.trim());
    assert.equal(err.code,'service');
    assert.match(err.message,/工作台/);

    // Verify non-PNG asset import is rejected cleanly with usage exit code 2.
    const badFile=path.join(dir,'note.txt');
    await fs.writeFile(badFile,'hello');
    const badAsset=runCli(['--data-dir',dir,'--project','demo-missing','--json','asset','import','--file',badFile]);
    assert.equal(badAsset.status,2);
    assert.equal(JSON.parse(badAsset.stderr.trim()).code,'usage');

    // Verify text set without --text or --text-json returns usage exit code 2.
    const badText=runCli(['--data-dir',dir,'--project','demo-missing','--json','text','set']);
    assert.equal(badText.status,2);
    assert.equal(JSON.parse(badText.stderr.trim()).code,'usage');
  }finally{
    await fs.rm(dir,{recursive:true,force:true});
  }
});

test('offline PNG import uses native draft history, repairs a duplicate and never needs Node',async t=>{
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-cli-png-'));
  t.after(()=>fs.rm(data,{recursive:true,force:true}));
  const folder=path.join(data,'projects','ink');
  await fs.mkdir(folder,{recursive:true});
  const formal={schemaVersion:1,id:'ink',name:'测试',workflowType:'pbr_paint',revision:1,source:{},
    canvas:{width:256,height:256},layers:[],assets:{},fonts:{},paint:{layers:[],assets:{}}};
  const project=path.join(folder,'project.json'),draft=path.join(folder,'project-draft.json');
  await fs.writeFile(project,JSON.stringify(formal));
  const file=path.join(data,'蓝灰.PNG');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DQ8P//fwYAE3gEfWMlr0IAAAAASUVORK5CYII=','base64');
  const digest=createHash('sha256').update(png).digest('hex');
  await fs.writeFile(file,png);
  const run=(args,status=0)=>{
    const out=runCli(['--data-dir',data,'--project','ink','--json',...args],{ARACHNE_NODE:path.join(data,'missing-node')});
    assert.equal(out.status,status,out.stderr);
    return JSON.parse(status?out.stderr:out.stdout);
  };
  const add=['asset','import','--file',file];
  const saved=run(add);
  assert.equal(saved.revision,2);
  assert.deepEqual(saved.asset,{id:digest,file:'paint-'+digest+'.png',sha256:digest,name:'蓝灰.PNG',width:2,height:1});
  const target=path.join(folder,'assets',saved.asset.file);
  assert.deepEqual(await fs.readFile(file),png);
  await fs.writeFile(target,'damaged');
  assert.deepEqual(run([...add,'--name','重复导入']),saved);
  assert.deepEqual(await fs.readFile(target),png);
  assert.equal(run([...add,'--if-revision','1'],4).details.currentRevision,2);
  await fs.writeFile(file,png.subarray(0,-1));
  assert.match(runCli(['--data-dir',data,'--project','ink','--json',...add]).stderr,/完整的 PNG/);
  assert.equal((await fs.readdir(folder)).some(name=>name.startsWith('.file-import-')),false);
  assert.equal(run(['project','history']).undoCount,1);
  assert.equal(run(['project','undo']).revision,3);
  assert.deepEqual(JSON.parse(await fs.readFile(draft)).paint.assets,{});
  assert.equal(run(['project','redo']).revision,4);
  assert.deepEqual(JSON.parse(await fs.readFile(draft)).paint.assets[digest],saved.asset);
  assert.deepEqual(JSON.parse(await fs.readFile(project)),formal);
});

test('arachne-paint-tools no longer exposes the removed mcp subcommand',()=>{
  const result=spawnSync(paintToolsExecutable(),['mcp'],{encoding:'utf8',windowsHide:true});
  assert.notEqual(result.status,0);
});

test('offline limits persist only confirmed changes, keep sibling profiles independent and reset',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-limits-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const run=(...args)=>runCli(['--data-dir',dir,'--json',...args]);
  const read=(...args)=>{
    const r=run(...args);assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);
  };
  const initial=read('limits');
  assert.equal(initial.modelMiB.automatic,true);
  const set=['limits','--set','materialLayers=1800','--set','modelMiB=1500'];
  assert.match(run(...set).stderr,/accept-risk/);
  assert.deepEqual(read('limits'),initial);
  assert.equal(read(...set,'--accept-risk').modelMiB.effective,1500);
  assert.equal(read('studio','schema','plan').limits.layersPerSlotIncludingExisting,1800);
  assert.notEqual(run('limits','--set','materialLayers=0','--set','modelMiB=2048','--accept-risk').status,0);
  assert.equal(read('limits').materialLayers.effective,1800);
  const sibling=path.join(dir,'other');
  await fs.mkdir(sibling);
  assert.deepEqual(JSON.parse(runCli(['--data-dir',sibling,'--json','limits']).stdout),initial);
  assert.equal(read('limits','--set','modelMiB=0').materialLayers.effective,1800);
  assert.deepEqual(read('limits','--reset'),initial);
});

test('M-01 offline UV fills, fitted text, local proofs, multi-view and grouped undo',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-cli-draw-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const env={ARACHNE_DATA_DIR:path.join(dir,'data'),ARACHNE_USER_DATA_DIR:path.join(dir,'home'),ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
  const invoke=args=>runCli([...args,'--json'],env);
  const ok=(...args)=>{
    const result=invoke(args);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  const source=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
  const {project,revision}=ok('project','open',source);
  const call=(...args)=>ok('--project',project,...args);
  const slot=['--slot','Porcelain'];
  const list=()=>call('material','slots','--brief').slots.find(s=>s.primary);
  const before=list();
  const budget=ok('studio','schema','plan').limits.layersPerSlotIncludingExisting;
  assert.ok(budget>=128&&budget<=1024);
  assert.equal(before.remainingLayers,budget-before.layerCount);
  const region=[0.64,0.25,0.75,0.38],color='#60D9C5';
  const batch=[
    {name:'Base',rect:[0,0,1,1],color:'#19202b',roughness:0.8},
    {name:'Band',stripe:[[0.1,0.5],[0.9,0.5]],width:0.05,color},
    {name:'Triangle',polygon:[[0.1,0.1],[0.2,0.1],[0.1,0.2]],color},
    {name:'Line',path:[[0.1,0.9],[0.3,0.9],[0.4,0.8]],width:0.03,color}
  ].map(item=>({...item,region}));
  const file=path.join(dir,'shapes.json');
  const args=['draw','--project',project,...slot,'--from',file];
  await fs.writeFile(file,JSON.stringify([...batch,{...batch[0],typo:1}]));
  const invalid=invoke(args);
  assert.equal(invalid.status,2);
  assert.match(JSON.parse(invalid.stderr).message,/#5.*typo/);
  assert.equal(list().layerCount,before.layerCount);
  await fs.writeFile(file,JSON.stringify(Array(129).fill(batch[0])));
  assert.match(JSON.parse(invoke(args).stderr).message,/1–128/);
  await fs.writeFile(file,JSON.stringify(batch));
  const aligned=ok(...args,'--region-grid','2048');
  assert.deepEqual(aligned.drawn[0].bounds,region.map((n,i)=>(i<2?Math.ceil:Math.floor)(n*2048)/2048));
  const undone=call('project','undo');
  const result=ok(...args,'--if-revision',String(undone.revision));
  assert.equal(result.drawn.length,4);
  assert.deepEqual(result.drawn[0].bounds,region);
  assert.equal(list().layerCount,before.layerCount+4);
  assert.equal(invoke([...args,'--if-revision',String(revision)]).status,4);
  call('project','undo');
  assert.equal(list().layerCount,before.layerCount);
  call('project','redo');
  const label=call('text','set','--text','A12','--fit','0.65,0.28,0.72,0.30','--font','plexMono','--color','#ffffff');
  assert.ok(label.layerId);
  const select=['--kind','text','--contains','A12','--region',region.join(','),'--fields','id,color,bounds','--brief'];
  const textRows=call('material','layers',...slot,...select);
  assert.equal(textRows.remainingLayers,before.remainingLayers-5);
  assert.equal(textRows.layers.length,1);
  const [row]=textRows.layers;
  assert.deepEqual(Object.keys(row).sort(),['bounds','color','id']);
  assert.equal(row.id,label.layerId);
  assert.equal(row.color.toLowerCase(),'#ffffff');
  assert.deepEqual(call('material','inspect',...slot,...select).slots[0].layers,textRows.layers);
  assert.equal(call('material','layers',...slot,'--kind','text','--region','0,0,0.1,0.1').layers.length,0);
  assert.equal(invoke(['material','layers','--project',project,...slot,'--fields','badField']).status,2);
  const change=(...args)=>call('text','set','--layer-id',label.layerId,...args);
  change('--text','N-081234567');
  change('--fit','0.65,0.28,0.72,0.30');
  const adjusted=call('material','layers',...slot,'--kind','text').layers.find(l=>l.id===label.layerId);
  assert.equal(adjusted.text.content,'N-081234567');
  assert.ok(adjusted.bounds[0]>=0.65-1e-8&&adjusted.bounds[2]<=0.72+1e-8);
  assert.ok(adjusted.bounds[1]>=0.28-1e-8&&adjusted.bounds[3]<=0.30+1e-8);
  call('project','undo','--steps','2');
  const areas=path.join(dir,'areas.json');
  await fs.writeFile(areas,JSON.stringify({material:'Porcelain',regions:{panel:[0.63,0.24,0.76,0.39]}}));
  const baseline=ok('project','open',source).project;
  const check=['check','--baseline',baseline,'--regions',areas,'--text','panel=A12','--color',color];
  const report=call(...check,'--count','panel=3');
  assert.equal(report.passed,true);
  assert.equal(report.protectedPixelsChanged,0);
  const fail=invoke(['--project',project,...check,'--count','panel=2']);
  assert.equal(fail.status,6,fail.stderr);
  assert.equal(JSON.parse(fail.stdout).checks.panel.patches.passed,false);
  const proof=path.join(dir,'crop.png');
  const crop=call('material','preview',...slot,'--crop','0.625,0.25,0.75,0.375','--size','4096','--output',proof);
  assert.deepEqual(crop.size,[512,512]);
  assert.deepEqual(crop.cropPixels,[2560,1024,3072,1536]);
  const views=path.join(dir,'sheet.png');
  const sheet=call('view','--size','256','--views','left,right,hero','--output',views);
  assert.deepEqual(sheet.unpaintedSlots,[]);
  for(const [name,w,h] of [[views,768,256],[proof,512,512]]){
    const bytes=await fs.readFile(name);
    assert.equal(bytes.readUInt32BE(16),w);
    assert.equal(bytes.readUInt32BE(20),h);
  }
  assert.equal(invoke(['view','--project',project,'--output',views]).status,4);
  const archive=path.join(dir,'test.arcd');
  call('project','save','--output',archive);
  const reopened=ok('project','open',archive);
  const layers=ok('--project',reopened.project,'material','layers',...slot,'--brief').layers;
  assert.equal(layers.length,before.layerCount+5);
  assert.ok(layers.some(x=>x.id===label.layerId));
  for(const {id} of result.drawn)assert.ok(layers.some(x=>x.id===id&&x.kind==='fill'));
  // The per-request command count is independent of total layer capacity.
  let remaining=list().remainingLayers;
  while(remaining>127){
    const count=Math.min(128,remaining-1);
    await fs.writeFile(file,JSON.stringify(Array(count).fill(batch[0])));
    ok(...args);
    remaining-=count;
    assert.equal(list().remainingLayers,remaining);
  }
  await fs.writeFile(file,JSON.stringify(Array(remaining+1).fill(batch[0])));
  const full=invoke(args);
  assert.equal(full.status,2);
  assert.match(JSON.parse(full.stderr).message,new RegExp('还可添加 '+remaining));
  await fs.writeFile(file,JSON.stringify(Array(remaining).fill(batch[0])));
  ok(...args);
  assert.equal(list().layerCount,budget);
  const packed=path.join(dir,'full.arcd');
  call('project','save','--output',packed);
  const copy=ok('project','open',packed);
  assert.equal(ok('--project',copy.project,'material','layers',...slot,'--brief').layers.length,budget);
  for(const action of [['text','set','--text','extra'],['material','fill',...slot,'--layer','extra','--color',color]]){
    const full=invoke(['--project',project,...action]);
    assert.equal(full.status,2);
    assert.match(JSON.parse(full.stderr).message,/还可添加 0/);
  }
  assert.equal(change('--text','V53').layerId,label.layerId);
});

test('M-01 guides and mixed drawing share named regions and a single undo step',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-cli-regions-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const env={ARACHNE_DATA_DIR:path.join(dir,'data'),ARACHNE_USER_DATA_DIR:path.join(dir,'home'),ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
  const call=(...args)=>{
    const got=runCli([...args,'--json'],env);
    assert.equal(got.status,0,got.stderr||got.stdout);
    return JSON.parse(got.stdout);
  };
  const source=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
  const {project}=call('project','open',source),base=call('project','open',source).project;
  const regions=path.join(dir,'regions.json'),file=path.join(dir,'items.json');
  const panel=[.64,.25,.75,.38];
  await fs.writeFile(regions,JSON.stringify({material:'Porcelain',regions:{panel}}));
  const target=['--project',project,'--regions',regions];
  const layers=()=>call('material','layers','--project',project,'--slot','Porcelain','--fields','id,content,color,editable,bounds','--kind','text','--brief');
  const before=layers();
  const guide=call('view',...target,'--views','left,right','--output',path.join(dir,'axes.png'));
  assert.deepEqual(guide.axes[0].panel,[0,90]);
  assert.deepEqual(guide.axes[1],{});
  assert.deepEqual(layers(),before);
  const label={region:'panel',text:'A12',fit:[.08,.05,.92,.6],font:'plexMono',weight:700,color:'#ffffff',tracking:4};
  const batch=[{region:'panel',name:'Base',rect:[0,0,1,1],color:'#142333'},
    {region:'panel',name:'Accent',rect:[.1,.7,.9,.9],color:'#60d9c5'},label];
  const draw=['draw',...target,'--from',file];
  for(const bad of [{...label,font:'bad-font'},{...label,region:'missing'},{...label,fit:[0,0,2,1]}]){
    await fs.writeFile(file,JSON.stringify([...batch,bad]));
    assert.notEqual(runCli(draw,env).status,0);
    assert.deepEqual(layers(),before);
  }
  await fs.writeFile(file,JSON.stringify(batch));
  const rules=['--baseline',base,'--color','#60d9c5','--count','panel=1','--text','panel=A12','--size','both'];
  const result=call(...draw,...rules,'--brief');
  assert.equal(result.revision,before.revision+1);
  assert.equal(result.drawnCount,batch.length);
  assert.equal(result.passed,true);
  assert.deepEqual(result.reports.map(r=>[r.size,r.protectedPixelsChanged]),[[2048,0],[4096,0]]);
  const [row]=layers().layers;
  assert.equal(row.editable,true);
  assert.equal(row.content,label.text);
  assert.ok(row.bounds[0]>=panel[0]&&row.bounds[2]<=panel[2]);
  call('project','undo','--project',project);
  assert.equal(layers().layerCount,before.layerCount);
  call('project','redo','--project',project);
  assert.deepEqual(layers().layers,[row]);
  call('text','set',...target,'--layer-id',row.id,'--tracking','-12','--region','panel','--fit','0.1,0.1,0.7,0.6');
  const current=call('material','layers','--project',project,'--slot','Porcelain','--kind','text').layers[0];
  assert.equal(current.text.tracking,-12);
  assert.equal(current.id,row.id);
  const bad=runCli(['check',...target,'--baseline',base,'--text','panel=ZZ','--brief'],env);
  assert.equal(bad.status,6);
  assert.equal(JSON.parse(bad.stdout).checks.panel.text.actual,'A12');
});

test('M-01 trial sheets stay private until the reviewed batch is confirmed',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-cli-trial-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const env={ARACHNE_DATA_DIR:path.join(dir,'data'),ARACHNE_USER_DATA_DIR:path.join(dir,'home'),ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
  const call=(...args)=>{
    const r=runCli([...args,'--json'],env);
    assert.equal(r.status,0,r.stderr||r.stdout);
    return JSON.parse(r.stdout);
  };
  const guide=call('guide').guide;
  for(const arg of ['--preview','--replace-preview','--confirm','--check','project save'])assert.ok(guide.includes(arg));
  const source=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
  const {project,revision}=call('project','open',source);
  const projectDir=path.join(env.ARACHNE_DATA_DIR,'projects',project);
  const regionFile=path.join(dir,'regions.json'),file=path.join(dir,'layers.json');
  await fs.writeFile(regionFile,JSON.stringify({material:'Porcelain',regions:{panel:[.63,.24,.76,.39]}}));
  const draw=['draw','--project',project,'--regions',regionFile,'--from',file];
  const preview=path.join(dir,'trial.png'),proof=path.join(dir,'proof.png');
  const trial=['--preview',preview,'--views','left,hero','--tile','256','--brief'];
  const state=async()=>({
    history:call('project','history','--project',project),
    assets:(await fs.readdir(path.join(projectDir,'assets'))).sort(),
    stages:(await fs.readdir(projectDir)).filter(n=>n.startsWith('.file-import-')),
    layers:call('material','layers','--slot','Porcelain','--project',project,'--fields','id,name,color,content','--brief')
  });
  const before=await state();
  const draft=[
    {region:'panel',name:'Base',rect:[0,0,1,1],color:'#142333',roughness:.8},
    {region:'panel',name:'Band',rect:[.1,.7,.9,.9],color:'#60d9c5'},
    {region:'panel',text:'A12',fit:[.1,.1,.9,.6],font:'plexMono',weight:700,tracking:4,color:'#ffffff'}
  ];
  const write=()=>fs.writeFile(file,JSON.stringify(draft));
  await write();
  const first=call(...draw,...trial);
  assert.equal(first.revision,revision);
  assert.equal(first.committed,false);
  assert.match(first.confirm,/^[0-9a-f]{32}$/);
  const original=await fs.readFile(preview);
  assert.equal(original.readUInt32BE(16),512);
  assert.equal(runCli([...draw,...trial],env).status,4);
  assert.equal(runCli([...draw,...trial,'--check'],env).status,2);
  assert.equal(runCli([...draw,...trial,'--confirm',first.confirm],env).status,2);
  draft[2].font='wrong-font';
  await write();
  assert.notEqual(runCli([...draw,...trial,'--replace-preview'],env).status,0);
  assert.deepEqual(await fs.readFile(preview),original);
  draft[2].font='plexMono';
  draft[2].text='B46';
  draft[0].color='#a32253';
  await write();
  const last=call(...draw,...trial,'--replace-preview');
  assert.notEqual(last.confirm,first.confirm);
  assert.notDeepEqual(await fs.readFile(preview),original);
  assert.equal(runCli([...draw,'--confirm',first.confirm],env).status,4);
  assert.deepEqual(await state(),before);
  const saved=call(...draw,'--confirm',last.confirm,'--check','--size','both','--text','panel=B46','--brief');
  assert.equal(saved.passed,true,JSON.stringify(saved));
  assert.equal(saved.drawnCount,3);
  assert.equal(saved.revision,revision+1);
  assert.equal(saved.confirmed,true);
  assert.equal(runCli([...draw,'--confirm',last.confirm],env).status,4);
  call('view','--project',project,'--views','left,hero','--size','256','--output',proof);
  assert.deepEqual(await fs.readFile(proof),await fs.readFile(preview));
  call('project','undo','--project',project);
  assert.deepEqual((await state()).layers.layers,before.layers.layers);
});

test('M-01 N-08 has matching physical proportions on differently stretched UV panels',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-uv-type-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const env={ARACHNE_DATA_DIR:path.join(dir,'data'),ARACHNE_USER_DATA_DIR:path.join(dir,'home'),ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
  const call=(...args)=>{
    const result=runCli([...args,'--json'],env);
    assert.equal(result.status,0,result.stderr||result.stdout);
    return JSON.parse(result.stdout);
  };
  const source=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
  const {project}=call('project','open',source);
  const file=path.join(dir,'labels.json');
  const boxes=[[.646,.276,.714,.35],[.8522,.028675,.9478,.081325]];
  await fs.writeFile(file,JSON.stringify(boxes.map(fit=>({text:'N-08',fit,font:'plexMono',weight:700}))));
  const {drawn}=call('draw','--project',project,'--slot','Porcelain','--from',file);
  assert.equal(drawn.length,2);
  const read=()=>{
    const {layers}=call('material','layers','--project',project,'--slot','Porcelain','--kind','text','--fields','id,bounds');
    return drawn.map(({id})=>layers.find(l=>l.id===id).bounds);
  };
  const initial=read();
  // Physical width per UV unit divided by physical height per UV unit on each panel.
  const ratios=initial.map(([x,y,r,b],i)=>{
    const [l,t,u,v]=boxes[i];
    assert.ok(x>=l-1e-8&&y>=t-1e-8&&r<=u+1e-8&&b<=v+1e-8);
    return (r-x)/(b-y)*[2.624,1.327][i];
  });
  assert.ok(Math.abs(ratios[0]/ratios[1]-1)<.002,JSON.stringify(ratios));
  for(const [i,{id,bounds}] of drawn.entries()){
    assert.ok(initial[i].every((n,j)=>Math.abs(n-bounds[j])<1e-8));
    call('text','set','--project',project,'--layer-id',id,'--fit',boxes[i].join(','));
  }
  assert.deepEqual(read(),initial);
});

test('open raw models directly, preserve tiled UVs and generate an atlas only for unmapped OBJ',async t=>{
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-cli-model-'));
  t.after(()=>fs.rm(data,{recursive:true,force:true}));
  const {unpack}=await import('../mesh-glb.mjs');
  const run=(...args)=>{
    const result=runCli(['--data-dir',data,'--brief',...args],{ARACHNE_NODE:process.execPath});
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  const open=(...args)=>run('project','open',...args);
  const read=async result=>JSON.parse(await fs.readFile(path.join(data,'projects',result.project,'project.json'),'utf8'));
  const model=path.join(data,'整车.OBJ'),mtl=path.join(data,'车漆.mtl');
  const body='mtllib 车漆.mtl\no Hull\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nusemtl Body\n';
  await fs.writeFile(model,body+'f 1 2 3 4\n');
  const unused=runCli(['project','open',model,'--material','默认材质','--data-dir',data,'--json'],{ARACHNE_NODE:process.execPath});
  assert.match(unused.stderr,/所选 OBJ 材质/);
  const bare=open(model);
  assert.equal(bare.import.generatedUV,true);
  assert.equal(bare.import.material,'Body');
  assert.ok(!bare.follow);
  const projected=unpack(await fs.readFile((await read(bare)).source.reviewSource));
  const quad=projected.doc.meshes[0].primitives[0];
  assert.deepEqual(quad.extras.arachneFaceGroups,[0,0]);
  assert.equal(projected.doc.accessors[quad.attributes.TEXCOORD_0].count,4);

  await fs.writeFile(mtl,'newmtl Body\nKd 0.75 0.25 0.5\nnewmtl Wheel\nKd 0 0 0\n');
  const tiled=body+'vt 2.25 0.25\nvt 3.25 0.25\nvt 3.25 0.75\nf 1/1 2/2 3/3\n';
  await fs.writeFile(model,tiled);
  const rejected=runCli(['project','open',model,'--data-dir',data,'--json'],{ARACHNE_NODE:process.execPath});
  assert.notEqual(rejected.status,0);
  assert.match(rejected.stderr,/--repeat-uv/);
  const imported=open(model,'--repeat-uv','--attachment',mtl);
  assert.equal(imported.import.generatedUV,false);
  const original=await read(imported);
  const {doc,bin}=unpack(await fs.readFile(original.source.reviewSource));
  const uv=doc.accessors[doc.meshes[0].primitives[0].attributes.TEXCOORD_0];
  const start=(doc.bufferViews[uv.bufferView].byteOffset??0)+(uv.byteOffset??0);
  assert.deepEqual(Array.from({length:6},(_,i)=>bin.readFloatLE(start+4*i)),[2.25,.75,3.25,.75,3.25,.25]);
  assert.deepEqual(doc.materials[0].pbrMetallicRoughness.baseColorFactor.slice(0,3),[.75,.25,.5]);
  assert.equal(doc.materials[0].extras.arachneRepeatUV,true);
  assert.equal((await read(open(original.source.reviewSource))).source.uvSha256,original.source.uvSha256);
  const archive=path.join(data,'vehicle.arcd');
  run('project','save','--project',imported.project,'--output',archive);
  const copy=await read(open(archive));
  assert.equal(copy.source.uvSha256,original.source.uvSha256);
  assert.deepEqual(await fs.readFile(copy.source.reviewSource),await fs.readFile(original.source.reviewSource));
  assert.equal(await fs.readFile(model,'utf8'),tiled);

  // The first material has UV accessors, but only the second fits the base tile.
  await fs.writeFile(model,tiled+'o Wheel\nusemtl Wheel\nvt 0 0\nvt 1 0\nvt 0 1\nf 1/4 3/5 4/6\n');
  const vehicle=open(model,'--attachment',mtl);
  assert.equal(vehicle.import.meshes,2);
  assert.equal(vehicle.import.material,'Wheel');
  assert.equal(open(model,'--attachment',mtl,'--repeat-uv','--material','Body').import.material,'Body');
  await fs.writeFile(model,body+'f 1/1 2/2 3/3\n');
  assert.match(runCli(['--data-dir',data,'project','open',model,'--repeat-uv','--json'],{ARACHNE_NODE:process.execPath}).stderr,/编号超出范围/);
});

test('OBJ CLI keeps same-named libraries from different folders separate',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-cli-mtl-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const data=path.join(root,'data'),obj=path.join(root,'pair.obj');
  await fs.writeFile(obj,['mtllib front/base.mtl back/base.mtl','v 0 0 0','v 1 0 0','v 1 1 0','v 0 1 0',
    'vt 0 0','vt 1 0','vt 1 1','vt 0 1','usemtl front','f 1/1 2/2 3/3','usemtl back','f 1/1 3/3 4/4'].join('\n'));
  const files=[];
  for(const side of ['back','front']){
    const dir=path.join(root,side),mtl=path.join(dir,'base.mtl');
    await fs.mkdir(dir);
    await fs.writeFile(mtl,'newmtl '+side+'\nKd '+(side==='front'?'1 0 0':'0 1 0')+'\n');
    files.push('--attachment',mtl);
  }
  const open=inputs=>runCli(['project','open',obj,'--data-dir',data,'--json',...inputs],{ARACHNE_NODE:process.execPath});
  const partial=open(files.slice(0,2));
  assert.notEqual(partial.status,0);
  assert.match(partial.stderr,/同名文件|缺少 MTL/);
  const result=open(files);
  assert.equal(result.status,0,result.stderr);
  const {project}=JSON.parse(result.stdout);
  const {source}=JSON.parse(await fs.readFile(path.join(data,'projects',project,'project.json'),'utf8'));
  const {unpack}=await import('../mesh-glb.mjs');
  const {doc}=unpack(await fs.readFile(source.reviewSource));
  assert.deepEqual(doc.materials.map(m=>m.pbrMetallicRoughness.baseColorFactor),[[1,0,0,1],[0,1,0,1]]);
});

test('M-01 open harness bevel is a single offline history entry across undo, redo and reopen',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-open-bevel-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const env={ARACHNE_DATA_DIR:path.join(dir,'data'),ARACHNE_USER_DATA_DIR:path.join(dir,'home'),
    ARACHNE_NODE:process.execPath,ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
  const run=(...args)=>{
    const r=runCli([...args,'--json'],env);
    assert.equal(r.status,0,r.stderr||r.stdout);
    return JSON.parse(r.stdout);
  };
  const source=path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd');
  const original=run('project','open',source),file=path.join(dir,'mesh.json');
  async function mesh(project,revision,params){
    await fs.writeFile(file,JSON.stringify({revision,...params}));
    return run('mesh','--project',project,'--request',file);
  }
  // LF_Harness, triangle 556. Both edges must be processed together.
  const operation={type:'bevel',node:50,primitive:0,edge:[438,417,417,418],mm:.1,segments:3};
  const {project,revision}=original;
  const edit=await mesh(project,revision,{operation});
  assert.equal(edit.revision,revision+1);
  const history=await mesh(project,edit.revision,{history:true});
  assert.equal(history.length,1);
  assert.deepEqual(history[0].edge,operation.edge);
  const undo=run('project','undo','--project',project,'--if-revision',String(edit.revision));
  assert.deepEqual(await mesh(project,undo.revision,{history:true}),[]);
  const redo=run('project','redo','--project',project,'--if-revision',String(undo.revision));
  assert.deepEqual(await mesh(project,redo.revision,{history:true}),history);
  const output=path.join(dir,'harness.arcd');
  run('project','save','--project',project,'--output',output);
  const copy=run('project','open',output);
  assert.deepEqual(await mesh(copy.project,copy.revision,{history:true}),history);
});
