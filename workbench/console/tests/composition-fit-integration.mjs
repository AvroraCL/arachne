import assert from 'node:assert/strict';
import {createTestRun} from './test-run-directory.mjs';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';

await using runDirectory=await createTestRun('arachne-composition-fit-');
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
  const doc=await api('/api/projects',{workflowType:'pbr_paint',name:'竖屏适配',modelTemplate:'cube'},201);
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1640,height:980}}),errors=[];
  page.on('pageerror',error=>{errors.push(error.message);console.error(error);});
  await page.goto(base+'/paint.html?project='+doc.id);

  const rows=await page.evaluate(async doc=>{
    const {compositionViewport}=await import('/composition-viewport.mjs');
    const view=compositionViewport(()=>doc);
    const rows=[];
    try{
      for(const [width,height,quality] of [[640,320,false],[320,640,false],[320,640,true],[640,320,false]]){
        const canvas=await view.draw({shot:{bookmark:'fit'},source:1},width,height,quality);
        const row=canvas.getContext('2d').getImageData(0,height/2,width,1).data;
        rows.push([0,width/2,width-1].map(x=>Array.from(row.slice(x*4,x*4+3))));
      }
    }finally{view.dispose();}
    return rows;
  },doc);
  const similar=(a,b)=>a.every((value,i)=>Math.abs(value-b[i])<6);
  for(const row of rows){
    assert.ok(similar(row[0],rows[0][0])&&similar(row[2],rows[0][0]),JSON.stringify(row));
    assert.ok(!similar(row[1],rows[0][0]));
  }
  assert.ok(rows.at(-1).every((pixel,i)=>similar(pixel,rows[0][i])));
  console.log('PASS fit camera keeps both sides of the cube inside landscape and portrait composition frames');
  assert.deepEqual(errors,[]);
}finally{
  try{await browser?.close();}finally{
    if(server.exitCode===null&&server.signalCode===null){const done=once(server,'exit');server.kill();await done;}
  }
}
