import {spawn} from 'node:child_process';
import {paintToolsExecutable} from './paint-tools.mjs';

export function spawnOwnedWorker(executable,args,{cacheLock,cwd,env}={}){
  const command=cacheLock?['run-owned-geometry',cacheLock]:['run-owned'];
  const worker=spawn(paintToolsExecutable(),[...command,executable,...args],
    {cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true,shell:false});
  // EOF is the cancellation signal even if the service exits unexpectedly.
  worker.stdin.on('error',()=>{});
  return worker;
}

export function stopOwnedWorker(worker){
  worker.stdin.end();
}
