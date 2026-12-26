import {unzipSync} from 'three/addons/libs/fflate.module.js';
import sharp from 'sharp';
// Run from workbench/console with ARACHNE_BROWSER set to an installed Chromium browser.
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import net from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {createTestRun} from './test-run-directory.mjs';

async function until(check){
  for(let i=0;i<300;i++){
    const result=await check();
    if(result)return result;
    await sleep(100);
  }
  throw Error('M-01 工作台等待超时');
}
await using run=await createTestRun('m01-resume-');
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address(),base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:['pipe','inherit','inherit'],
  env:{...process.env,ARACHNE_DATA_DIR:run.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_SERVICE_STDIN:'1'}
});
const stopped=once(server,'close');
let browser;
try{
  await until(()=>fetch(base+'/api/health').then(r=>r.ok,()=>false));
  const result=await fetch(base+'/api/projects/paint-import',{method:'POST',headers:{'Content-Type':'application/zip',Origin:base},
    body:await readFile('../../examples/m01/M-01.arcd')});
  if(!result.ok)throw Error(await result.text());
  const {id}=await result.json();
  const read=async()=>await (await fetch(base+'/api/projects/'+id)).json();
  const saved=async revision=>until(async()=>{
    const doc=await read();
    if(doc.revision>revision)return doc;
  });
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1350,height:880}});
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.goto(base+'/paint.html?project='+id);
  await page.waitForSelector('[data-state="ready"] canvas');
  await page.locator('.area-switch button').getByText('动画',{exact:true}).first().click();
  const {revision}=await read();
  await page.getByText('创建 360° 转台',{exact:true}).first().click();
  const savedDoc=await saved(revision);
  // The source orbit is 24 fps. Split across both edges of overlapping
  // transition handles in a 60 fps sequence, then save and reopen it.
  await page.evaluate(async doc=>{
    const {createComposition}=await import('/composition-engine.mjs');
    const {blankComposition,sceneShot,encodeComposition,openComposition}=await import('/composition-project.mjs');
    const {splitItem}=await import('/composition-edit.mjs');
    const {zipSync,unzipSync}=await import('three/addons/libs/fflate.module.js');
    const {project,assets}=blankComposition(),clip=doc.paint.animation;
    Object.assign(project,{width:320,height:256,fps:60,background:'#ff0055'});
    const shot=sceneShot(clip,project.fps);
    project.shots=[{...shot,duration:10,sourceRange:[1,5]},
      {...shot,sourceRange:[31,35],duration:10,transition:'dissolve',transitionFrames:4,x:.25},
      {...shot,sourceRange:[51,55],duration:10,transition:'fade',transitionFrames:4}];
    const canvas=document.createElement('canvas');
    canvas.width=project.width;canvas.height=project.height;
    const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});
    async function sequence(data){
      const engine=await createComposition(data.project,data.assets,()=>doc);
      const frames=[],border=[];
      try{
        for(let i=0;i<30;i++){
          await engine.draw(i,canvas);
          const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
          frames.push(Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',pixels))).join(','));
          border.push(pixels[(3*canvas.width+3)*4]);
        }
      }finally{engine.dispose();}
      // A translated shot exposes the background on its left. It must
      // dissolve to that background at the same rate as the covered pixels.
      for(let i=1;i<=4;i++){
        const t=i/5,expected=border[9]+(255-border[9])*t*t*(3-2*t);
        if(Math.abs(border[9+i]-expected)>2)throw Error('叠化边缘跳变 '+border.slice(9,15));
      }
      return frames;
    }
    const before=await sequence({project,assets});
    if(new Set(before).size<5)throw Error('M-01 多镜头画面未变化');
    splitItem(project,project.shots[2],2);
    splitItem(project,project.shots[1],8);
    splitItem(project,project.shots[1],2);
    splitItem(project,project.shots[0],8);
    const file=new Blob([await encodeComposition(project,assets,zipSync)]);
    const after=await sequence(await openComposition(file,unzipSync));
    const changed=after.findIndex((value,i)=>value!==before[i]);
    if(changed>=0)throw Error('分割后转场变化，第 '+changed+' 帧');
  },savedDoc);
  console.log('PASS M-01 split and reopened scene transitions, all 30 frames');
  const open=page.locator('.motion-output').first(),e=page.locator('.motion-export[open]');
  await open.click();
  const set=(name,value)=>e.locator('select[aria-label="'+name+'"],input[aria-label="'+name+'"]').evaluate((s,v)=>{
    s.value=v;s.dispatchEvent(new Event('input',{bubbles:true}));s.dispatchEvent(new Event('change',{bubbles:true}));
  },value);
  async function range(format){
    await set('动画格式',format);await set('动画输出尺寸','640×360');
    await set('导出终点','31');await set('帧步长','15');
  }
  await range('png');
  await e.locator('.motion-composite summary').click();
  await e.locator('button[aria-label="添加节点"]').click();
  await e.locator('.chain-node input').first().fill('1');
  // Verify a transparent foreground and opaque background in actual WebGL.
  await page.evaluate(async()=>{
   const T=await import('three'),{createMattePass}=await import('/animation-matte.mjs');
   const w=64,h=64,renderer=new T.WebGLRenderer(),scene=new T.Group();
   renderer.setSize(w,h,false);
   const camera=new T.PerspectiveCamera(45,1,.01,20);
   camera.position.z=3;
   for(const [z,a] of [[0,1],[.2,.25]]){
     const mat=new T.MeshBasicMaterial({opacity:a,transparent:a<1});
     mat.name='m'+z;
     const mesh=new T.Mesh(new T.PlaneGeometry(1,1),mat);
     mesh.name='test'+z;mesh.position.z=z;
     scene.add(mesh);
   }
   const m=createMattePass(renderer,w,h);
   try{
     m.draw(scene,camera,{optics:{enabled:true,fStop:2.8,focusDistance:3,focusMode:'target',ratio:1,blades:0,rotation:0},focusTarget:[0,0,0]},0,1);
     const data=await m.finish().arrayBuffer();
     const view=new DataView(data);
     const value=channel=>view.getFloat32(data.byteLength-(8+32*w)*32+8+(w*channel+32)*4,true);
     console.log('coverage',value(4),value(6));
     if(value(4)!==.25||value(6)!==.75)throw Error('wrong coverage '+[value(4),value(6)]);
     // The base colour alpha and opacity mask can use different UV sets.
     scene.clear();
     const texture=data=>{
       const tex=new T.DataTexture(Uint8Array.from(data),2,1);
       tex.needsUpdate=true;
       return tex;
     };
     const map=texture([255,255,255,255,255,255,255,0]);
     const alphaMap=texture([0,0,0,255,255,255,255,255]);
     const mat=new T.MeshBasicMaterial({map,alphaMap,alphaTest:.5}),plane=new T.PlaneGeometry(1,1);
     for(let i=0;i<4;i++){
       const uv=plane.getAttribute('uv').clone();
       for(let j=0;j<uv.count;j++)uv.setXY(j,i%2 ? .75 : .25,.5);
       plane.setAttribute(i?'uv'+i:'uv',uv);
     }
     plane.setAttribute('color',new T.Float32BufferAttribute(Array.from({length:4},()=>[1,1,1,0]).flat(),4));
     scene.add(new T.Mesh(plane,mat));
     const target=new T.WebGLRenderTarget(w,h),pixel=new Uint8Array(4);
     try{
       for(const [base,mask,expected,cutoff=.5,transparent=false,hashed=false,vertex=false] of [
         [0,1,1],[1,0,0],[2,3,1],[3,3,0],[0,0,0],
         [1,0,1,0],[1,0,0,0,true],[1,0,0,0,false,true],
         [0,1,0,.5,false,false,true],[0,1,0,0,true,false,true],[0,1,1,0,false,false,true]
       ]){
         map.channel=base;alphaMap.channel=mask;
         mat.alphaTest=cutoff;mat.transparent=transparent;mat.alphaHash=hashed;mat.vertexColors=vertex;mat.needsUpdate=true;
         renderer.setRenderTarget(target);renderer.render(scene,camera);
         renderer.readRenderTargetPixels(target,32,32,1,1,pixel);renderer.setRenderTarget(null);
         m.draw(scene,camera,{},0,1);
         const exr=await m.finish().arrayBuffer();
         const coverage=new DataView(exr).getFloat32(exr.byteLength-(8+32*w)*32+8+(w*6+32)*4,true);
         if(pixel[0]!==expected*255||coverage!==expected)
           throw Error('UV mismatch '+JSON.stringify({base,mask,expected,cutoff,transparent,hashed,vertex,rendered:pixel[0],coverage}));
       }
       // Compare hashed opacity with the average of the same four WebGL samples.
       map.channel=0;alphaMap.channel=1;
       Object.assign(mat,{alphaHash:true,alphaTest:0,transparent:false,opacity:.5,vertexColors:false,needsUpdate:true});
       const probes=[[26,26],[36,26],[26,36],[36,36]].map(([x,y])=>({x,y,sum:0}));
       renderer.setRenderTarget(target);
       for(let i=0;i<4;i++){
         const sub=camera.clone();
         sub.projectionMatrix.elements[8]+=2*((i+.5)/4-.5)/w;
         sub.projectionMatrix.elements[9]+=2*(((i*3)%4+.5)/4-.5)/h;
         renderer.render(scene,sub);
         for(const p of probes){
           renderer.readRenderTargetPixels(target,p.x,p.y,1,1,pixel);
           p.sum+=pixel[0]/255;
         }
       }
       renderer.setRenderTarget(null);
       m.draw(scene,camera,{},0,1);
       const hashed=new DataView(await m.finish().arrayBuffer());
       for(const {x,y,sum} of probes){
         const coverage=hashed.getFloat32(hashed.byteLength-(8+32*w)*(y+1)+8+(w*6+x)*4,true);
         if(coverage!==sum/4)throw Error('alphaHash mismatch '+JSON.stringify({x,y,sum,coverage}));
       }
     }finally{target.dispose();plane.dispose();mat.dispose();map.dispose();alphaMap.dispose();}
   }finally{m.dispose();renderer.dispose();}
   window.saved=0;window.reused=0;
   const put=Cache.prototype.put,match=Cache.prototype.match;
   Cache.prototype.put=async function(...args){
     await put.apply(this,args);
     if(String(args[0]).includes('/animation-cache/')&&++window.saved===1)
       document.querySelector('.motion-export[open] .motion-actions:last-child button').click();
   };
   Cache.prototype.match=async function(...args){
     const result=await match.apply(this,args);
     if(result&&String(args[0]).includes('/animation-cache/'))window.reused++;
     return result;
   };
  });
  await e.getByRole('button',{name:'开始导出'}).click();
  await page.waitForFunction(()=>window.saved===1&&!document.querySelector('.motion-export .motion-primary')?.disabled);
  async function render(){
    const file=page.waitForEvent('download',{timeout:60000});
    await e.getByRole('button',{name:'开始导出'}).click();
    const frames=unzipSync(await readFile(await (await file).path()));
    assert.equal(Object.keys(frames).length,3);
    return frames;
  }
  const resumed=await render();
  assert.deepEqual(await page.evaluate(()=>[window.saved,window.reused]),[3,1]);
  await open.click();await range('png');
  const clean=await render();
  const raw=bytes=>sharp(bytes).raw().toBuffer();
  for(const key of Object.keys(clean)){
    assert.ok((await raw(clean[key])).equals(await raw(resumed[key])),key+' 续渲像素不一致');
  }
  await open.click();await range('crypto');await set('运动模糊','2');
  const mattes=await render();
  const first=Buffer.from(mattes['frame_000001.exr']);
  assert.ok(first.includes('CryptoObject00.R')&&first.includes('CryptoMaterial00.G'));
  assert.ok(!first.equals(mattes['frame_000016.exr']));
  assert.deepEqual(errors,[]);
  console.log('PASS M-01 animated mattes and pixel-identical composite resume');
}finally{
  await browser?.close();
  server.stdin.end();await stopped;
}
