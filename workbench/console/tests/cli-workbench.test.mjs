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
