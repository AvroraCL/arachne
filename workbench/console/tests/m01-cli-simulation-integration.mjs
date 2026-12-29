// Exercise the separate CLI capture page, without opening an editor tab.
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {access} from 'node:fs/promises';
import {createServer} from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import sharp from 'sharp';
import {simulationClip} from '../public/physics-lab.mjs';
import {createTestRun} from './test-run-directory.mjs';

await using run=await createTestRun('m01-cli-simulation-');
const root=path.resolve(import.meta.dirname,'..');
const env={...process.env,ARACHNE_DATA_DIR:run.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_NODE:process.execPath};
const cli=async(...args)=>JSON.parse((await promisify(execFile)(path.join(root,process.platform==='win32'?'arachne.exe':'arachne'),
  [...args,'--data-dir',run.path,'--json'],{cwd:root,env,timeout:120000})).stdout);
const socket=createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address(),base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  cwd:root,stdio:['pipe','ignore','inherit'],env:{...env,ARACHNE_SERVICE_STDIN:'1'}
});
const stopped=once(server,'close');
async function post(route,input){
  const res=await fetch(base+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json','X-Arachne-Panel':'extensions'},body:JSON.stringify(input)});
  if(!res.ok)throw Error(await res.text());
  return res.json();
}
try{
  for(let i=0;i<300;i++){
    if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))break;
    assert.ok(server.exitCode===null&&i<299,'服务启动失败');
    await delay(100);
  }
  const {project}=await cli('project','open',path.resolve(root,'../../examples/m01/M-01.arcd'));
  const route='/api/projects/'+project;
  const read=async()=>await (await fetch(base+route)).json();
  const clip=simulationClip(null,{kind:0,n:24,frames:48,fps:24,seed:1,gravity:9.81,wind:.1});
  await post(route+'/paint/commands',{revision:(await read()).revision,operations:[{op:'animation',clip}]});
  assert.deepEqual((await read()).paint.animation.simulation,clip.simulation);
  const physics=action=>post('/api/extensions',{action,id:'physics'});
  if(!(await physics('inspect')).enabled)await physics('enable');
  assert.equal((await physics('inspect')).enabled,true);
  const render=(name,frames='1,24')=>cli('animation','render','--project',project,'--frames',frames,'--realtime','--resolution','320x240','--output',path.join(run.path,name+'.png'));
  const receipt=await render('cloth');
  assert.equal(receipt.drawn,2);
  const image=sharp(path.join(run.path,'cloth.png'));
  const tile=left=>image.clone().extract({left,top:0,width:320,height:240}).raw().toBuffer();
  const a=await tile(0),b=await tile(320);
  let changes=0;
  for(let i=0;i<a.length;i++)if(Math.abs(a[i]-b[i])>8)changes++;
  console.log('M-01 cloth channel differences',changes);
  assert.ok(changes>100,'CLI rendered identical frames despite cloth motion');
  const movie=await cli('animation','render','--project',project,'--frames','1:24:23','--resolution','320x240',
    '--realtime','--resume','--output',path.join(run.path,'cloth.webm'));
  assert.equal(movie.drawn,2);
  assert.equal(movie.reused,0);
  await physics('disable');
  await assert.rejects(render('disabled'),error=>error.stderr.includes('请启用物理模拟插件'));
  // Reject the entire sheet before the first frame tries to load the disabled simulator.
  await assert.rejects(render('outside','1,49'),error=>error.stderr.includes('第 2 项帧号超出动画范围'));
  await assert.rejects(access(path.join(run.path,'outside.png')),{code:'ENOENT'});
  await assert.rejects(access(path.join(run.path,'disabled.png')),{code:'ENOENT'});
  // Removing the simulation must restore ordinary rendering with the plugin off.
  await post(route+'/paint/commands',{revision:(await read()).revision,operations:[{op:'animation',clip:simulationClip(clip,null)}]});
  assert.equal((await render('static')).drawn,2);
}finally{
  server.stdin.end();
  await stopped;
}
