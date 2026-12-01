import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import fs from 'node:fs/promises';
import {createConnection} from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {spawnOwnedWorker,stopOwnedWorker} from '../owned-worker.mjs';
import {paintToolsPath} from '../paint-tools.mjs';

const enabled={timeout:20000,skip:!existsSync(paintToolsPath())&&'Build the Rust workbench tools first'};
// The Windows check observes a connection owned by the worker itself, since a
// PID can remain queryable after the process exits.
const hold=process.platform==='win32'
  ? "import('node:net').then(({createServer})=>createServer().listen(0,'127.0.0.1',function(){console.log('worker',process.pid,this.address().port);}));"
  : "console.log('worker',process.pid);setInterval(()=>{},1000);";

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

function nativeWorker(command,args){
  return spawn(paintToolsPath(),[command,...args],{
    windowsHide:true,detached:process.platform==='win32',stdio:['pipe','pipe','pipe']
  });
}

test('Cycles device probes normalize Blender output and report malformed responses',enabled,async()=>{
  const sample={available:true,version:'测试 Blender',renderPasses:true,gpus:[
    {backend:'METAL',name:'显卡 01',ignored:true},{backend:'CPU',name:'处理器'},
    {backend:'CUDA',name:null},null
  ]};
  const run=async text=>{
    const worker=observe(nativeWorker('probe-cycles-devices',[process.execPath,'--eval','console.log(process.argv[1])',text]));
    assert.equal((await worker.done)[0],0,worker.error());
    return JSON.parse(worker.output());
  };
  assert.deepEqual(await run('Blender startup\r\nARACHNE_CYCLES_DEVICES '+JSON.stringify(sample)),
    {available:true,version:'测试 Blender',renderPasses:true,gpus:[{backend:'METAL',name:'显卡 01'}],reason:null});
  assert.deepEqual(await run('Blender startup\nARACHNE_CYCLES_DEVICES []'),
    {available:false,version:null,renderPasses:false,gpus:[],reason:'Blender 没有返回 Cycles 设备信息。'});
});

test('closing the service ends its worker before the model cache can be reused',enabled,async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'阿拉克涅 工作进程-'));
  const lock=path.join(root,'缓存 表面','.build.lock');
  const program=`
    import {spawn} from 'node:child_process';
    const worker=spawn(${JSON.stringify(paintToolsPath())},
      ['run-owned-geometry',process.argv[1],process.execPath,'--eval',${JSON.stringify(hold)}],
      {windowsHide:true,detached:process.platform==='win32',stdio:['pipe','pipe','pipe']});
    worker.stdout.pipe(process.stdout);worker.stderr.pipe(process.stderr);
    worker.on('exit',code=>process.exitCode=code);
  `;
  const owner=observe(spawn(process.execPath,['--input-type=module','--eval',program,lock],{
    windowsHide:true,stdio:['ignore','pipe','pipe']
  }));
  const contenders=[];
  let socket,disconnected;
  const start=()=>{
    const watcher=observe(nativeWorker('run-owned-geometry',[lock,process.execPath,'--eval',hold]));
    contenders.push(watcher);
    return watcher;
  };
  try{
    const [,pid,port]=await owner.match(/worker (\d+)(?: (\d+))?\r?\n/);
    if(port){
      socket=createConnection({host:'127.0.0.1',port:Number(port)});
      socket.on('error',()=>{}); // A killed worker can reset the connection on exit.
      disconnected=new Promise(resolve=>socket.once('close',()=>resolve(true)));
      await once(socket,'connect',{signal:AbortSignal.timeout(5000)});
    }
    const abandoned=start();
    await abandoned.match(/等待上次模型任务释放表面/);
    stopOwnedWorker(abandoned.child);
    assert.equal((await abandoned.done)[0],3);
    assert.doesNotMatch(abandoned.output(),/worker \d/);

    const next=start();
    await next.match(/等待上次模型任务释放表面/);
    if(socket)assert.equal(socket.destroyed,false);
    owner.child.kill('SIGKILL');
    await owner.done;
    const [,nextPid]=await next.match(/worker (\d+)/);
    assert.notEqual(Number(nextPid),Number(pid));
    if(socket){
      assert.equal(await Promise.race([disconnected,delay(5000,false,{ref:false})]),true,
        'the old worker still has an open connection');
    }else assert.throws(()=>process.kill(Number(pid),0),{code:'ESRCH'});
    stopOwnedWorker(next.child);
    assert.equal((await next.done)[0],3);
    assert.ok(existsSync(lock));
  }finally{
    socket?.destroy();
    if(owner.child.exitCode===null&&owner.child.signalCode===null)owner.child.kill();
    for(const worker of contenders)stopOwnedWorker(worker.child);
    await Promise.allSettled([owner.done,...contenders.map(worker=>worker.done)]);
    await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
});
