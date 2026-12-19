// From workbench/console: ARACHNE_BROWSER=/path/to/chrome node scripts/bench-model-viewport.mjs 7d942c99 HEAD 3 > results.jsonl
// ARACHNE_BENCH_MODE=mac builds each revision's native window. Default browser
// uses Chromium scheduling. uncapped is a throughput probe, never display FPS.
// fps measures orbit draw submissions. motionMs uses a separate fenced batch.
// settledRSS is renderer RSS in MiB, buffers counts WebGL geometry only.
// Use trusted revisions only. Extract temporary snapshots, never touch projects.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
const [a,b,r='3']=process.argv.slice(2),rounds=Number(r);
if(!a||!b||!Number.isInteger(rounds)||rounds<1)throw Error('Specify baseline, candidate, and rounds');
const mode=process.env.ARACHNE_BENCH_MODE||'browser';
if(!['browser','mac','uncapped'].includes(mode)||mode==='mac'&&process.platform!=='darwin')
  throw Error('Expected browser, uncapped or mac (on macOS)');
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const D=fs.mkdtempSync(path.join(os.tmpdir(),'arachne-viewport-'));
try{
  fs.symlinkSync(path.resolve('node_modules'),D+'/node_modules','junction');
  const key='registration/model.glb';
  fs.writeFileSync(D+'/original.glb',unzipSync(fs.readFileSync('../../examples/m01/M-01.arcd'),{filter:e=>e.name===key})[key]);
  const refs=[a,b].map(ref=>git('rev-parse','--verify','--end-of-options',ref+'^{commit}'));
  for(const ref of new Set(refs)){
    const dir=D+'/'+ref;
    fs.mkdirSync(dir);
    execFileSync('git',['archive','--output='+D+'/src.tar',ref,'.']);
    execFileSync('tar',['-xf',D+'/src.tar','-C',dir]);
    if(mode==='mac')execFileSync('swiftc',['-swift-version','5','-O','-module-cache-path',process.env.CLANG_MODULE_CACHE_PATH||D+'/modules',
      dir+'/release-support/NativeWorkbench.swift','scripts/bench-model-window.swift','-o',dir+'/bench-window']);
    const read=f=>fs.readFileSync(dir+'/'+f,'utf8');
    // Isolate the actual worker transport without booting the application.
    const entry=read('mesh-edit.mjs').replace(/^import .*from .*\/(?:workbench-scratch|viewport|paint|model-registration)\.mjs';$/gm,'');
    fs.writeFileSync(dir+'/bench-entry.mjs',entry+'\nexport {runMeshJob};\n');
    fs.writeFileSync(dir+'/mesh-edit-worker.mjs',read('mesh-edit-worker.mjs').replace('return {parts,bevelMm','return {parts,peak:process.resourceUsage().maxRSS/1024,bevelMm'));
  }
  const sizes=process.env.ARACHNE_BENCH_SIZE?[Number(process.env.ARACHNE_BENCH_SIZE)]:[0,100000,500000,1000000];
  if(!sizes.every(n=>[0,100000,500000,1000000].includes(n)))throw Error('Unknown benchmark size');
  for(const size of sizes)for(let round=0;round<rounds;round++){
    for(const ref of round%2?[...refs].reverse():refs){
      const row=execFileSync(process.execPath,['scripts/measure-model-viewport.mjs',ref,String(size)],{env:{...process.env,D},encoding:'utf8',timeout:90000});
      console.log(JSON.stringify({round,...JSON.parse(row)}));
    }
  }
}finally{fs.rmSync(D,{recursive:true,force:true});}
