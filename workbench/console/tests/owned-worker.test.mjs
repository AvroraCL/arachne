import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {spawnOwnedWorker,stopOwnedWorker} from '../owned-worker.mjs';
import {paintToolsPath} from '../paint-tools.mjs';

const enabled={timeout:20000,skip:!existsSync(paintToolsPath())&&'Build the Rust workbench tools first'};
const hold="console.log('worker',process.pid);setInterval(()=>{},1000);";

function assertWorkerExited(pid){
  if(process.platform!=='win32'){
    assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    return;
  }
  // A PID can still be queryable while Windows retains a process handle.
  const checked=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    `$worker=Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($worker -and -not $worker.HasExited) { exit 1 }; exit 0`],
    {windowsHide:true,timeout:5000,encoding:'utf8'});
  assert.equal(checked.status,0,checked.error?.message||checked.stderr||'The old worker is still running');
}

function observe(child){
  let output='',error='';
  child.stdout.setEncoding('utf8').on('data',chunk=>{output+=chunk;});
  child.stderr.setEncoding('utf8').on('data',chunk=>{error+=chunk;});
  const done=once(child,'close');
  return {child,done,output:()=>output,error:()=>error,async match(pattern){
    for(let i=0;i<200;i++){
      const found=output.match(pattern);
      if(found)return found;
      if(child.exitCode!==null||child.signalCode!==null)break;
      await delay(25);
    }
    throw Error('Missing worker output '+pattern+' '+error+' '+output);
  }};
}

test('owned worker forwards arguments without a shell and preserves the exit status',enabled,async()=>{
  const argument='模型 缓存; *.blend';
  const child=observe(spawnOwnedWorker(process.execPath,['--eval',
    'console.log(process.argv[1]);console.error("worker stderr");process.exit(17);',argument]));
  assert.equal((await child.done)[0],17);
  assert.equal(child.output().trim(),argument);
  assert.equal(child.error().trim(),'worker stderr');
});

test('closing the service ends its worker before the model cache can be reused',enabled,async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'阿拉克涅 工作进程-'));
  const lock=path.join(root,'缓存 表面','.build.lock');
  const moduleUrl=new URL('../owned-worker.mjs',import.meta.url).href;
  const program=`
    import {spawnOwnedWorker} from ${JSON.stringify(moduleUrl)};
    const worker=spawnOwnedWorker(process.execPath,['--eval',${JSON.stringify(hold)}],{cacheLock:process.argv[1]});
    worker.stdout.pipe(process.stdout);worker.stderr.pipe(process.stderr);
    worker.on('exit',code=>process.exitCode=code);
  `;
  const owner=observe(spawn(process.execPath,['--input-type=module','--eval',program,lock],{
    windowsHide:true,stdio:['ignore','pipe','pipe']
  }));
  const contenders=[];
  const start=()=>{
    const watcher=observe(spawnOwnedWorker(process.execPath,['--eval',hold],{cacheLock:lock}));
    contenders.push(watcher);
    return watcher;
  };
  try{
    const [,pid]=await owner.match(/worker (\d+)/);
    const abandoned=start();
    await abandoned.match(/等待上次模型任务释放表面/);
    stopOwnedWorker(abandoned.child);
    assert.equal((await abandoned.done)[0],3);
    assert.doesNotMatch(abandoned.output(),/worker \d/);

    const next=start();
    await next.match(/等待上次模型任务释放表面/);
    owner.child.kill('SIGKILL');
    await owner.done;
    const [,nextPid]=await next.match(/worker (\d+)/);
    assert.notEqual(Number(nextPid),Number(pid));
    assertWorkerExited(Number(pid));
    stopOwnedWorker(next.child);
    assert.equal((await next.done)[0],3);
    assert.ok(existsSync(lock));
  }finally{
    if(owner.child.exitCode===null&&owner.child.signalCode===null)owner.child.kill();
    for(const worker of contenders)stopOwnedWorker(worker.child);
    await Promise.allSettled([owner.done,...contenders.map(worker=>worker.done)]);
    await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
});
