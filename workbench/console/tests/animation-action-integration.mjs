import assert from 'node:assert/strict';
import {createTestRun} from './test-run-directory.mjs';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';

await using runDirectory=await createTestRun('arachne-animation-rig-');
const data=runDirectory.path;
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const port=socket.address().port,base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:new URL('..',import.meta.url),stdio:'inherit',
  env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',PYTHONDONTWRITEBYTECODE:'1'}});
let browser;
const headers={Origin:base,'Content-Type':'application/json'};
async function until(read,label){
  for(let i=0;i<180;i++){const result=await read();if(result)return result;await delay(100);}
  throw Error('等待超时：'+label);
}
async function api(route,body,status=200){
  const response=await fetch(base+route,body===undefined?{}:{method:'POST',headers,body:JSON.stringify(body)});
  const result=await response.json();
  assert.equal(response.status,status,JSON.stringify(result).slice(0,500));
  return result;
}
try{
  await until(()=>fetch(base+'/api/health').then(res=>res.ok,()=>false),'本地服务');
  const project=await api('/api/projects',{workflowType:'pbr_paint',name:'骨骼切换动作',modelTemplate:'cube'},201);
  const doc=await api('/api/projects/'+project.id+'/paint/commands',{revision:project.revision,
    operations:[{op:'add',kind:'fill',patch:{name:'透明度',values:{color:'#26415f',metallic:.64,roughness:.38}}}]});
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1640,height:980}}),errors=[];
  page.on('pageerror',error=>{errors.push(error.message);console.error(error);});
  await page.goto(base+'/paint.html?project='+doc.id);

  page.setDefaultTimeout(10000);
  const animation=async()=>{
    await page.waitForSelector('[data-state="ready"] canvas');
    await page.locator('.area-switch button').getByText('动画',{exact:true}).first().click();
  };
  const pick=(label,value)=>page.locator('select[aria-label="'+label+'"]').first().evaluate((e,v)=>{
    e.value=v;e.dispatchEvent(new Event('change'));
  },value);
  await animation();
  await pick('动画目标','object');
  const object=await page.locator('select[aria-label="目标名称"] option').nth(1).getAttribute('value');
  assert.ok(object);
  const track={kind:'bone',target:'a',keys:[
    {frame:1,values:[.15,0,0,0,0,0],interpolation:'linear'},
    {frame:12,values:[.3,0,0,0,0,0],interpolation:'linear'}
  ]};
  const bones=['a','b'].map((id,i)=>({id,name:'Joint '+id,object,head:[i,0,0],tail:[i,0,1],weight:.5}));
  const still={...track,keys:[{frame:1,values:[0,0,0,0,0,0],interpolation:'linear'}]};
  const clip={start:1,end:24,fps:24,bones,tracks:[still],actions:[
    {name:'still',track:still},{name:'move',track}
  ]};
  const route='/api/projects/'+project.id;
  const initial=await api(route+'/paint/commands',{revision:doc.revision,operations:[{op:'animation',clip}]});
  await page.reload();await animation();
  await pick('动画目标','bone');await pick('目标名称','b');
  await page.locator('input[aria-label="当前帧"]').first().evaluate(input=>{
    input.value='5';input.dispatchEvent(new Event('change'));
  });
  await page.locator('.motion-tabs button[data-tab="nla"]').first().click();
  await pick('库中动作','1');
  await page.getByText('插入动作',{exact:true}).first().click();
  const saved=await until(async()=>{
    const d=await api(route);
    return d.revision>initial.revision&&d;
  },'骨骼动作保存');
  assert.equal(saved.paint.animation.strips[0].action.target,'b');
  await page.reload();await animation();
  const restored=await api(route);
  const motion=restored.paint.animation;
  assert.equal(motion.actions[1].track.target,'a');
  assert.equal(motion.strips[0].action.target,'b');
  assert.equal(motion.strips[0].start,5);
  const positions=await page.evaluate(async clip=>{
    const {sampleAnimation,animationFrames}=await import('/paint-delivery-options.mjs');
    const x=pose=>['a','b'].map(id=>pose.find(t=>t.target===id&&t.kind==='bone').values[0]);
    const batch=animationFrames(clip,1,24);
    return [1,5,16,17,24].map(frame=>[x(sampleAnimation(clip,frame)),x(batch[frame-1])]);
  },motion);
  for(const [i,[live,render]] of positions.entries()){
    assert.deepEqual(live,render);
    assert.deepEqual(live,[0,[0,.15,.3,0,0][i]]);
  }
  assert.deepEqual(errors,[]);
  console.log('PASS selected bone receives its own action and rests outside the strip after reloading');
}finally{
  try{await browser?.close();}finally{
    if(server.exitCode===null&&server.signalCode===null){const done=once(server,'exit');server.kill();await done;}
  }
}
