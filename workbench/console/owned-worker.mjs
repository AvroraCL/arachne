import {spawn} from 'node:child_process';
import {paintToolsExecutable} from './paint-tools.mjs';

export function spawnOwnedWorker(executable,args,{cacheLock,legacyScene,legacyViewport,legacyMigration,legacyCyclesFrame,cyclesDeviceProbe,cwd,env}={}){
  const command=legacyMigration?['run-owned-legacy-migration']:
    legacyViewport?['run-owned-legacy-viewport']:
    legacyScene?['run-owned-legacy-scene',legacyScene]:
    legacyCyclesFrame?['run-owned-legacy-cycles-frame',legacyCyclesFrame]:
    cacheLock?['run-owned-geometry',cacheLock]:cyclesDeviceProbe?['probe-cycles-devices']:['run-owned'];
  // On Windows, libuv kills non-detached supervisors with the service, but
  // their children can survive. Let the supervisor handle EOF and reap its
  // worker before releasing the cache lease.
  const worker=spawn(paintToolsExecutable(),[...command,executable,...args],
    {cwd,env,stdio:['pipe','pipe','pipe'],detached:process.platform==='win32',windowsHide:true,shell:false});
  // EOF is the cancellation signal even if the service exits unexpectedly.
  worker.stdin.on('error',()=>{});
  if(legacyMigration||legacyViewport)worker.stdin.write(JSON.stringify(legacyMigration??legacyViewport)+'\n');
  return worker;
}

export function stopOwnedWorker(worker){
  worker.stdin.end();
}
