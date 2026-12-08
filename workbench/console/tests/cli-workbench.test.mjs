import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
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

test('arachne-paint-tools no longer exposes the removed mcp subcommand',()=>{
  const result=spawnSync(paintToolsExecutable(),['mcp'],{encoding:'utf8',windowsHide:true});
  assert.notEqual(result.status,0);
});
