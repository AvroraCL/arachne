process.env.ARACHNE_CAPACITY=JSON.stringify({limitFaces:2100000});
import fs from 'node:fs';
import {createInterface} from 'node:readline';
import http from 'node:http';
import {sendWorkerBVH} from '../vendor-bvh.mjs';
import {viewportCadence} from '../public/uv-selection-geometry.mjs';
import {spawn,execFileSync} from 'node:child_process';
import {chromium} from 'playwright-core';
const {D,ARACHNE_BROWSER}=process.env,ver=process.argv[2],count=Number(process.argv[3]),base=D+'/'+ver;
const {writer,rows,worldMatrix,unpack}=await import(base+'/mesh-glb.mjs');
const file=count?D+'/'+count+'.glb':D+'/original.glb';
if(!fs.existsSync(file)){
 const w=500,h=count/2/w,N=(w+1)*(h+1),p=new Float32Array(N*3),n=new Float32Array(p.length),uv=new Float32Array(N*2),idx=new Uint32Array(count*3);
 for(let y=0,k=0;y<=h;y++)for(let x=0;x<=w;x++){
 const i=y*(w+1)+x,u=x/w,v=y/h;p.set([.02+u,v-.5,.02*Math.sin(u*10)],3*i);n.set([0,0,1],3*i);uv.set([u,v],2*i);
 if(x<w&&y<h){idx.set([i,i+1,i+w+1,i+1,i+w+2,i+w+1],k);k+=6}
 }
 const doc={asset:{version:'2.0'},accessors:[],bufferViews:[],buffers:[{}],nodes:[{mesh:0}],materials:[{name:'Body'}],meshes:[],scenes:[{nodes:[0]}],scene:0};
 const o=writer(doc,Buffer.alloc(0)),a=(x,t)=>o.attribute(x,t,5126);
 doc.meshes.push({primitives:[{attributes:{POSITION:a(p,'VEC3'),NORMAL:a(n,'VEC3'),TEXCOORD_0:a(uv,'VEC2')},indices:o.attribute(idx,'SCALAR',5125),material:0}]});
 fs.writeFileSync(file,o.finish());
}
const read=s=>fs.readFileSync(base+'/'+s,'utf8');
const {runMeshJob,stopMeshWorker}=await import(base+'/bench-entry.mjs');
const src=read('public/paint-modeling.mjs'),preview=src.slice(src.indexOf('    previewMesh(op,parts){'),src.indexOf('\n    },',src.indexOf('    previewMesh(op,parts){')));
if(!preview.startsWith('    previewMesh'))throw Error('Update preview harness for this revision');
const modern=fs.existsSync(base+'/public/model-navigation.mjs');
const imports=modern?"import {viewportEdges,weldModelPositions} from './uv-selection-geometry.mjs';":'';
const mode=process.env.ARACHNE_BENCH_MODE||'browser',mac=mode==='mac';
const inputs={count,modern,clock:fs.existsSync(base+'/public/viewport-clock.mjs')};
const arr=[];
let complete,fail,contentPID;
const report=new Promise((resolve,reject)=>{complete=resolve;fail=reject;});
const server=http.createServer(async(req,res)=>{
 try{
 if(mac&&req.url==='/rss'){
   res.end(JSON.stringify(contentPID?rendererRSS(contentPID)||null:null));return;
 }
 if(mac&&req.url==='/result'&&req.method==='POST'){
   let payload='';
   for await(const chunk of req){payload+=chunk;if(payload.length>2000000)throw Error('Oversized result');}
   const result=JSON.parse(payload);
   res.end();
   if(result.error)fail(Error(result.error));else complete(result);
   return;
 }
 if(req.url==='/'){res.setHeader('content-type','text/html');res.end('<script type="importmap">{"imports":{"three":"/three.module.js","three-mesh-bvh":"/bvh.js"}}</script><canvas></canvas>'+(mac?`<script type="module">
   window.rendererMiB=async()=>(await fetch('/rss',{cache:'no-store'})).json();
   const send=data=>fetch('/result',{method:'POST',body:JSON.stringify(data)});
   (${measure})(${JSON.stringify(inputs)}).then(send,error=>send({error:String(error)+' '+error.stack}));
 </script>`:''));return}
 if(req.url==='/scene'&&!count){
 const glb=unpack(fs.readFileSync(file)),{doc}=glb,scene=[];
 doc.nodes.forEach((n,i)=>{
 if(n.mesh==null)return;
 doc.meshes[n.mesh].primitives.forEach((p,k)=>scene.push({i,k,m:worldMatrix(doc,i).toArray(),
   p:rows(glb,p.attributes.POSITION,'VEC3').flat(), n:rows(glb,p.attributes.NORMAL,'VEC3').flat(),
   uv:rows(glb,p.attributes.TEXCOORD_0,'VEC2').flat(),idx:rows(glb,p.indices,'SCALAR',true)}));
 });res.end(JSON.stringify(scene));return;
 }
 if(req.url==='/op'){
 const request={preview:true,gpuInstances:true,previewEncoding:'binary32',operation:{node:count?0:40,primitive:0,type:'mirror',axis:'X',mm:arr.length*.1}};
 const t=performance.now(),result=await runMeshJob({file,request});
 arr.push({ms:Math.round((performance.now()-t)*10)/10,peak:result.peak??0,servicePeak:process.resourceUsage().maxRSS/1024});
 sendMeshPreview(res,result);return;
 }
 res.setHeader('Content-Type','application/javascript');
 if(req.url==='/uv-selection-kernel.wasm')res.setHeader('Content-Type','application/wasm');
 if(/^\/[a-z0-9-]+\.(mjs|wasm)$/.test(req.url)){res.end(fs.readFileSync(base+'/public'+req.url));return}
 if(req.url==='/vendor/three-mesh-bvh/build/index.module.js?worker'){
   sendWorkerBVH(res,D+'/node_modules/three-mesh-bvh/build/index.module.js');return;
 }
 if(req.url==='/bvh.js'){res.end(fs.readFileSync(D+'/node_modules/three-mesh-bvh/build/index.module.js'));return}
 if(req.url==='/preview'){res.end(imports+'export function mount(THREE,meshes,nav){let previewSources;const ownerOf=m=>m,context={request(){},prepareAdjustment:nav?.prepare};return {'+preview+'\n}}}');return}
 res.end(fs.readFileSync(D+'/node_modules/three/build/'+(req.url.endsWith('/three.core.js')?'three.core.js':'three.module.js')));
 }catch(e){console.error(e);res.writeHead(500);res.end(String(e))}
});
const sendMeshPreview=(await import(base+'/mesh-wire.mjs')).sendMeshPreview;
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url='http://127.0.0.1:'+server.address().port;
let child,b,screenHz=0;
function rendererRSS(pid){
 try{return Number(execFileSync('ps',['-o','rss=','-p',String(pid)],{encoding:'utf8'}))/1024;}catch{return 0;}
}
async function run(){
 if(mac){
   child=spawn(base+'/bench-window',[url],{stdio:['ignore','pipe','inherit']});
   createInterface({input:child.stdout}).on('line',line=>{
     if(/^content [0-9]+$/.test(line))contentPID=Number(line.slice(8));
     else if(/^\d+$/.test(line))screenHz=Number(line);
   });
   child.once('error',fail);
   child.once('exit',code=>fail(Error('WebKit quit before reporting: '+code)));
   return report;
 }
 const flags=['--enable-precise-memory-info','--enable-gpu','--ignore-gpu-blocklist'];
 if(mode==='uncapped')flags.push('--disable-frame-rate-limit');
 b=await chromium.launch({executablePath:ARACHNE_BROWSER,args:flags});
 const page=await b.newPage();page.on('pageerror',console.error);
 const cdp=await b.newBrowserCDPSession();
 await page.exposeFunction('rendererMiB',async()=>{
   if(process.platform==='win32')return null;
   const {processInfo}=await cdp.send('SystemInfo.getProcessInfo');
   const rss=processInfo.filter(p=>p.type==='renderer').map(p=>rendererRSS(p.id));
   return Math.max(0,...rss)||null;
 });
 await page.goto(url);
 return page.evaluate(measure,inputs);
}

async function measure({count,modern,clock}){
 const scheduler=clock?(await import('/viewport-clock.mjs')).viewportClock:null;
 const T=await import('/three.module.js'),{mount}=await import('/preview'),decode=(await import('/mesh-wire.mjs')).decodeMesh;
 const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl2'),renderer=new T.WebGLRenderer({canvas,context:gl});renderer.setSize(1280,720);
 const gpu=gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL??gl.RENDERER);
 const scene=new T.Scene(),camera=new T.PerspectiveCamera(42,1280/720,.001,100),src=new T.Mesh(new T.BufferGeometry(),new T.MeshNormalMaterial({side:T.DoubleSide}));
 src.userData={modelingId:count?0:40,original:{userData:{modelingPrimitive:'0:0'}}};scene.add(src);
 const bound=new Map(),sizes=new Map();
 const bind=gl.bindBuffer.bind(gl),alloc=gl.bufferData.bind(gl),del=gl.deleteBuffer.bind(gl);
 gl.bindBuffer=(t,b)=>{bound.set(t,b);return bind(t,b)};
 // Avoid forcing a GPU round-trip on each allocation in the cold path.
 gl.bufferData=(t,...params)=>{
   alloc(t,...params);
   const [data,,offset=0,length=0]=params;
   const stride=data?.BYTES_PER_ELEMENT??1;
   sizes.set(bound.get(t),typeof data==='number'?data:length?length*stride:data.byteLength-offset*stride);
 };
 gl.deleteBuffer=b=>{sizes.delete(b);return del(b)};
 if(!count){
 for(const item of await (await fetch('/scene')).json()){
 const o=item.i===40?src:new T.Mesh(new T.BufferGeometry(),src.material);
 const g=o.geometry;
 g.setAttribute('position',new T.Float32BufferAttribute(item.p,3));g.setAttribute('normal',new T.Float32BufferAttribute(item.n,3));
 g.setAttribute('uv',new T.Float32BufferAttribute(item.uv,2));g.setIndex(item.idx);o.matrix.fromArray(item.m);o.matrixAutoUpdate=false;scene.add(o)
 }
 }
 const nav=modern?(await import('/model-navigation.mjs')).createNavigation(()=>{}):null;
 const picking=modern?await import('/model-picking.mjs'):null,pick=picking?.modelRaycast;
 const view=mount(T,[src],nav),latency=[],edits=[],px=new Uint8Array(4);let release,focus,dist;
 const draw=a=>{camera.position.copy(focus).add(new T.Vector3(Math.sin(a)*dist,.16*dist,Math.cos(a)*dist));camera.lookAt(focus);const render=()=>renderer.render(scene,camera);
   if(nav)nav.draw(scene,render);else render();
 };
 if(!count){
  const box=new T.Box3().setFromObject(scene);focus=box.getCenter(new T.Vector3());dist=box.getSize(new T.Vector3()).length()*1.15;draw(.15);
 }
 const fence=()=>gl.readPixels(640,360,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);
 const buffers=()=>+[...sizes.values()].reduce((s,n)=>s+n/1048576,0).toFixed(2);
 const stats=()=>{const {lines,triangles,calls}=renderer.info.render;return {lines,triangles,calls,buffers:buffers()};};
 let step,mesh,received;
 const firstPreview={};
 if(count){focus=new T.Vector3();dist=2.65;}
 // Preserve the original eight samples and measure a longer continuous run
 // separately. A readback per change includes GPU completion, not monitor scanout.
 for(let i=0;i<33;i++){
   const op={node:count?0:40,primitive:0,type:'mirror',axis:'X',mm:i*.1};
   const start=performance.now();
   if(!release?.update?.(op)){
     const r=await fetch('/op');if(!r.ok)throw Error(await r.text());
     const data=await r.arrayBuffer();
     received=performance.now();
     const parts=decode(data).parts;
     step=parts[0].stepPerMm??(i?parts[0].instances.step/op.mm:0);
     release?.();release=view.previewMesh(op,parts);
     mesh=scene.children.at(-1);
   }
   if(Math.abs(mesh.children[0].matrix.elements[12]-op.mm*step*2)>1e-7)throw Error('stale mirror');
   const updated=performance.now();
   draw(.15);const submitted=performance.now();fence();const completed=performance.now();
   if(i===0)Object.assign(firstPreview,{...stats(),request:received-start,prepare:updated-received,submit:submitted-updated,wait:completed-submitted});
   if(i<=8)latency.push(+(completed-start).toFixed(2));
   if(i)edits.push({update:updated-start,submit:submitted-updated,wait:completed-submitted,total:completed-start,...stats()});
 }
 await new Promise(r=>setTimeout(r,160));
 const restoreStart=performance.now();
 draw(.15);fence();
 const restoreMs=performance.now()-restoreStart;
 const tick=()=>new Promise(resolve=>scheduler?scheduler.request(resolve,true):requestAnimationFrame(resolve));
 const passive=()=>new Promise(requestAnimationFrame);
 const idleStart=await passive(),idleIntervals=[];
 let idleEnd=idleStart;
 while(idleEnd-idleStart<500){
   const next=await passive();idleIntervals.push(next-idleEnd);idleEnd=next;
 }
 const idleFps=1000*idleIntervals.length/(idleEnd-idleStart);
 const ms=()=>performance.now();
 const batch=()=>{
   const samples=[];
   for(let j=0;j<5;j++){
     const start=ms();
     for(let k=0;k<12;k++)draw((j*12+k)*.015);
     fence();samples.push(+((ms()-start)/12).toFixed(3));
   }
   return samples.sort((a,b)=>a-b)[2];
 };
 const full=stats(),fullMs=batch();
 if(count&&full.triangles!==count*2)throw Error('preview did not restore full resolution');
 const initialRSS=await window.rendererMiB();
 nav?.start();
 const warm=ms();let ready;
 do{
   await tick();draw(.15);
   ready=!modern||!count||renderer.info.render.triangles<full.triangles;
 }while(!ready&&ms()-warm<5000);
 if(!ready)throw Error('navigation proxy not ready');
 const warmMs=ms()-warm;
 for(let i=0;i<12;i++){await tick();draw(.08*i);}
 const intervals=[],start=await tick();let t=start;
 while(t-start<1800){draw((t-start)*.0005);const next=await tick();intervals.push(next-t);t=next;}
 fence();
 const moving=stats(),motionMs=batch(),fps=+(intervals.length*1000/(t-start)).toFixed(2);
 intervals.sort((a,b)=>a-b);
 const stutters=intervals.filter(i=>i>33.34).length;
 const p95=intervals[Math.ceil(.95*intervals.length)-1];
 nav?.end();await new Promise(r=>setTimeout(r,150));draw(.15);fence();
 const settled=stats();
 if(full.lines!==settled.lines||full.triangles!==settled.triangles)throw Error('incomplete restore');
 const settledRSS=await window.rendererMiB();
 const resource=performance.memory?.usedJSHeapSize/1048576;
 // Probe directly against the same full-resolution geometry after settling.
 const probe=new T.Mesh(mesh.geometry,src.material);
 if(pick)probe.raycast=pick;
 probe.geometry.computeBoundingBox();
 const center=probe.geometry.boundingBox.getCenter(new T.Vector3());
 const ray=new T.Raycaster(center.clone().add(new T.Vector3(0,0,2)),new T.Vector3(0,0,-1));
 const picks=[];let hits,buildMs=0,coldFace;
 for(let j=0;j<17;j++){
   const begin=ms();hits=ray.intersectObject(probe,false);picks.push(ms()-begin);
   if(j===0){
     coldFace=hits[0]?.faceIndex;
     if(count&&picking?.pickingReady){
       const start=ms();
       if(!await picking.pickingReady(probe.geometry))throw Error('BVH background job failed');
       buildMs=ms()-start;
     }
   }else if(coldFace!==hits[0]?.faceIndex)throw Error('BVH face mismatch');
 }
 const coldPick=picks.shift(),pickMs=picks.reduce((a,b)=>a+b,0)/picks.length;
 const pickingRSS=await window.rendererMiB();
 // Drive actual local parameter changes on frame callbacks as well. This is
 // distinct from latency measured using a synchronous readback on each edit.
 let dragFps=null,dragP95=null,drag=null,dragIntervals=[];
 if(release?.update){
   const frames=dragIntervals,start=await tick();
   let t=start;
   while(t-start<1200){
     const mm=1.6+1.5*Math.sin((t-start)*.01);
     const op={node:count?0:40,primitive:0,type:'mirror',axis:'X',mm};
     if(!release.update(op)||Math.abs(mesh.children[0].matrix.elements[12]-mm*step*2)>1e-7)
       throw Error('continuous edit was not applied');
     draw(.15);const next=await tick();frames.push(next-t);t=next;
   }
   fence();drag=stats();dragFps=frames.length*1000/(t-start);
   dragP95=frames.sort((a,b)=>a-b)[Math.ceil(.95*frames.length)-1];
   await new Promise(r=>setTimeout(r,160));draw(.15);fence();
   if(full.lines!==stats().lines||full.triangles!==stats().triangles)throw Error('incomplete adjustment restore');
 }
 nav?.dispose();release();
 return {intervals,idleIntervals,dragIntervals,firstPreview,restoreMs,latency,edits,idleFps,dragFps,dragP95,drag,gpu,full,fullMs,moving,motionMs,fps,p95,stutters,warmMs,settled,initialRSS,settledRSS,pickingRSS,resource,coldPick,buildMs,pickMs,hits:hits.length,glError:gl.getError()};
}
try{
 const {intervals,idleIntervals,dragIntervals,...result}=await run();
 const cadence={idle:viewportCadence(idleIntervals,screenHz),orbit:viewportCadence(intervals,screenHz),
   drag:dragIntervals.length?viewportCadence(dragIntervals,screenHz):null};
 if(result.glError||!arr[0]?.servicePeak)throw Error('GL or worker measurement failed');
 console.log(JSON.stringify({ver,count,mode,screenHz,cadence,...result,requests:arr.length,servicePeak:Math.max(...arr.map(a=>a.servicePeak)),peak:Math.max(...arr.map(a=>a.peak))}));
}finally{stopMeshWorker();child?.kill();await b?.close();server.close()}
