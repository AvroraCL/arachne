import {chromium} from 'playwright-core';
import fs from 'node:fs';
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {unzipSync} from 'three/addons/libs/fflate.module.js';
// From workbench/console, pass a trusted revision whose selection pass
// uses the same Three.js APIs. Both draws share the model, lights and camera.
const {ARACHNE_BROWSER}=process.env;
const ref=execFileSync('git',['rev-parse','--verify','--end-of-options',(process.argv[2]??'cda970da')+'^{commit}'],{encoding:'utf8'}).trim();
const archive=fs.readFileSync('../../examples/m01/M-01.arcd');
const source=unzipSync(archive,{filter:e=>e.name==='registration/model.glb'})['registration/model.glb'];
const old=execFileSync('git',['show',ref+':workbench/console/public/viewport-selection.mjs']);
const server=http.createServer((req,res)=>{
 try{
 const url=req.url;
 if(url==='/'){res.setHeader('Content-Type','text/html');return res.end('<script type="importmap">{"imports":{"three":"/vendor/build/three.module.js","three/addons/":"/vendor/examples/jsm/"}}</script>')}
 if(url==='/model.glb')return res.end(source);
 if(!/^\/[a-zA-Z0-9_\-\/]+(?:\.module|\.core)?\.(?:js|mjs|wasm)$/.test(url))throw Error('invalid');
 res.setHeader('Content-Type',url.endsWith('.wasm')?'application/wasm':'text/javascript');
 res.end(url==='/old.mjs'?old:fs.readFileSync(url.startsWith('/vendor/')?'node_modules/three/'+url.slice(8):'public'+url));
 }catch(e){console.error(req.url,e.message);res.writeHead(404);res.end('404')}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let b;
try{
 b=await chromium.launch({executablePath:ARACHNE_BROWSER,args:['--enable-gpu','--ignore-gpu-blocklist']});
 const p=await b.newPage();p.on('pageerror',console.error);
 await p.goto('http://127.0.0.1:'+server.address().port);
 const result=await p.evaluate(async()=>{
 const T=await import('three'),{GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
 const a=await import('/old.mjs'),b=await import('/viewport-selection.mjs');
 const model=(await new GLTFLoader().loadAsync('/model.glb')).scene;
 const scene=new T.Scene();scene.add(model);
 const material=new T.MeshNormalMaterial();model.traverse(m=>{if(m.isMesh)m.material=material;});
 const box=new T.Box3().setFromObject(model),center=box.getCenter(new T.Vector3()),d=box.getSize(new T.Vector3()).length()*1.12;
 const renderer=new T.WebGLRenderer({preserveDrawingBuffer:true}),gl=renderer.getContext();
 const passes=[a,b].map(m=>m.createObjectOutline({renderer,scene})),camera=new T.PerspectiveCamera(42,16/9,.001,100);
 const move=i=>{camera.position.copy(center).add(new T.Vector3(Math.sin(i)*d,.22*d,Math.cos(i)*d));camera.lookAt(center)};
 const read=(w,h)=>{const pixels=new Uint8Array(w*h*4);gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);return pixels};
 const draw=pass=>{renderer.render(scene,camera);pass?.render(camera)};
 const log=[];let snap;
 for(const ratio of [1,1.5]){
  renderer.setPixelRatio(ratio);renderer.setSize(1280,720);
  for(const names of [['RF_Pivot'],['Dorsal','RF_Pivot']]){
    const selected=names.map(n=>model.getObjectByName(n));if(selected.some(v=>!v))throw Error('missing node');
    for(const pass of passes)pass.setObjects(selected);
    const changes=[];
    for(const angle of [.85,1.3,2.3,3.8,5.2]){
      move(angle);draw(null);const plain=read(1280*ratio,720*ratio);
      const [a,b]=passes.map(pass=>{draw(pass);return read(1280*ratio,720*ratio)});
      let diff=0,ink=0;
      for(let i=0;i<a.length;i++){if(a[i]!==b[i])diff++;if(a[i]!==plain[i])ink++;}
      changes.push([diff,ink]);if(angle===.85&&ratio===1)snap=renderer.domElement.toDataURL();
    }
    if(changes.some(([diff,ink])=>diff||!ink))throw Error('Selection contour mismatch or empty frame: '+JSON.stringify(changes));
    const times=[[],[]],fps=[[],[]],tick=()=>new Promise(requestAnimationFrame);
    for(let j=0;j<3;j++)for(const k of j%2?[1,0]:[0,1]){
      const pass=passes[k];
      move(0);draw(pass);read(1,1);
      const start=await tick();let t=start,n=0;
      do{
        move((t-start)*.002);draw(pass);n++;t=await tick();
      }while(t-start<800);
      read(1,1);fps[k].push(n*1000/(t-start));
      const begin=performance.now();
      for(let i=0;i<12;i++){move(i*.12);draw(pass);}
      read(1,1);times[k].push((performance.now()-begin)/12);
      if(gl.isContextLost()||gl.getError())throw Error('WebGL failure during selection timing');
    }
    log.push({ratio,names,times,fps,changes});
  }
 }
 return {log,snap,gpu:gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)};
 });
 if(process.argv[3])fs.writeFileSync(process.argv[3],Buffer.from(result.snap.split(',')[1],'base64'),{flag:'wx'});
 delete result.snap;
 console.log(JSON.stringify({ref,...result}));
}finally{await b?.close();server.close()}
