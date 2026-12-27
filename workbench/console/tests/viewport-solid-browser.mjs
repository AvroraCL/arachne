// Render a neutral form against a real WebGL context without a project, GPU or server.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';

const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,
  args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
try{
  const page=await browser.newPage();
  const errors=[];
  page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),name=url.pathname.slice(1);
    if(url.origin!=='http://localhost')return route.abort();
    if(!name)return route.fulfill({contentType:'text/html',
      body:'<script type="importmap">{"imports":{"three":"/three.module.js"}}</script>'});
    if(!/^[\w-]+\.mjs$|^three\.(module|core)\.js$|^uv-selection-kernel\.wasm$/.test(name))return route.abort();
    const base=name.startsWith('three.')?'../node_modules/three/build/':'../public/';
    return route.fulfill({path:fileURLToPath(new URL(base+name,import.meta.url)),
      contentType:name.endsWith('.wasm')?'application/wasm':'application/javascript'});
  });
  await page.goto('http://localhost/');
  const samples=await page.evaluate(async()=>{
    const T=await import('three'),{createSolidMaterial,createSolidOutline}=await import('/viewport-solid.mjs');
    const {createSolidGroundMaterial,createInfiniteGround}=await import('/viewport-ground.mjs');
    const r=new T.WebGLRenderer({alpha:true}),s=new T.Scene();
    r.setSize(128,128);r.toneMapping=T.ACESFilmicToneMapping;
    const ball=new T.Mesh(new T.SphereGeometry(.8,48,32),createSolidMaterial());
    s.add(ball);
    const cam=new T.OrthographicCamera(-1,1,1,-1,.01,30);
    cam.position.z=4;
    const gl=r.getContext();
    function frame(){
      r.render(s,cam);
      const pixels=new Uint8Array(128*128*4);
      gl.readPixels(0,0,128,128,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
      return pixels;
    }
    const a=frame();
    s.add(new T.AmbientLight(0xff00ff,500));r.toneMappingExposure=18;
    const b=frame();
    const values=[];
    for(let i=0;i<a.length;i+=4)if(a[i+3])values.push(a[i]);
    ball.material=createSolidMaterial(true);ball.geometry.deleteAttribute('normal');
    ball.material.transparent=true;ball.material.opacity=.22;
    const flat=frame();
    s.remove(ball);
    const floor=createInfiniteGround();
    floor.material=createSolidGroundMaterial();s.add(floor);
    const eye=new T.PerspectiveCamera(50,1,.1,100);
    eye.position.set(0,3,4);eye.lookAt(0,0,0);
    r.render(s,eye);
    const ground=new Uint8Array(4);
    gl.readPixels(64,64,1,1,gl.RGBA,gl.UNSIGNED_BYTE,ground);
    s.remove(floor);
    const root=new T.Group(),plane=new T.PlaneGeometry(1,2),gray=createSolidMaterial();
    for(const x of [-.5,.5]){
      const panel=new T.Mesh(plane,gray);
      panel.position.x=x;root.add(panel);
    }
    s.add(root);
    const outline=createSolidOutline();
    function boundary(width){
      r.setSize(width,128);
      r.render(s,cam);
      outline.render(r,root,cam);
      const row=new Uint8Array(4*4);
      gl.readPixels(width/2-2,64,4,1,gl.RGBA,gl.UNSIGNED_BYTE,row);
      return [row[0],row[4],row[8],row[12]];
    }
    const edges=[boundary(128),boundary(192)];
    outline.dispose();
    return {same:a.every((v,i)=>v===b[i]),neutral:a.every((v,i)=>i%4===3||v===a[i-i%4]),
      edges,restored:r.autoClear&&r.getRenderTarget()===null&&root.parent===s&&r.getClearAlpha()===0,
      pixels:values.length,low:Math.min(...values),high:Math.max(...values),
      xray:flat[4*(64*128+64)+3],ground:Array.from(ground)};
  });
  assert.deepEqual(errors,[]);
  assert.ok(samples.restored);
  for(const [left,l,r,right] of samples.edges)assert.ok(left===right&&l===r&&l<left-15,JSON.stringify(samples));
  assert.ok(samples.same&&samples.neutral&&samples.pixels>7000);
  assert.ok(samples.low>=40&&samples.high<=210&&samples.high-samples.low>90);
  assert.ok(samples.xray>=55&&samples.xray<=57);
  const [r,g,b,a]=samples.ground;
  assert.ok(a===255&&r===g&&g===b&&r>50&&r<210);
  console.log('PASS studio, flat, X-ray and ground',samples);
}finally{await browser.close();}
