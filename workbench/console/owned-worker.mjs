import {spawn} from 'node:child_process';
import {paintToolsExecutable} from './paint-tools.mjs';

function spawnSupervisor(args,{cwd,env,stdio=['pipe','pipe','pipe']}={}){
  // Keep the owner pipe open so the Rust supervisor can reap its worker
  // even if Windows terminates the service before it releases a cache lease.
  const worker=spawn(paintToolsExecutable(),args,
    {cwd,env,stdio,detached:process.platform==='win32',windowsHide:true,shell:false});
  worker.stdin.on('error',()=>{});
  return worker;
}

export function spawnOwnedWorker(executable,args,options){
  return spawnSupervisor(['run-owned',executable,...args],options);
}

export function spawnBlenderWorker(role,args=[],{request,env,stdio}={}){
  const cwd=import.meta.dirname;
  const worker=spawnSupervisor(['run-blender',role,cwd,...args],{cwd,env,stdio});
  if(request!==undefined)worker.stdin.write(JSON.stringify(request)+'\n');
  return worker;
}

export function spawnViewportWorker(log,request){
  const cwd=import.meta.dirname,stdio=['pipe','ignore','pipe'];
  if(request.kind==='nativeTopology')return spawnSupervisor(
    ['run-viewport-topology',log,request.baseline,request.modelSha256,request.out],{cwd,stdio});
  return spawnBlenderWorker('viewport',[log],{request,stdio});
}

export function stopOwnedWorker(worker){
  worker.stdin.end();
}
