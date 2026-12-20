// A pixel test for the real worker and renderer, with no user project or GPU required.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
try{
  const page=await browser.newPage();
  const files=new Set(['viewport-overlap.mjs','viewport-overlap-worker.mjs','uv-selection-geometry.mjs',
    'material-frame.mjs','model-attribute.mjs','uv-selection-kernel.wasm','three.module.js','three.core.js']);
  await page.route('**/*',route=>{
    const name=new URL(route.request().url()).pathname.slice(1);
    if(!name)return route.fulfill({contentType:'text/html',
      body:'<script type="importmap">{"imports":{"three":"/three.module.js"}}</script>'});
    if(!files.has(name))return route.abort();
    const base=name.startsWith('three.')?'../node_modules/three/build/':'../public/';
    return route.fulfill({path:fileURLToPath(new URL(base+name,import.meta.url)),
      contentType:name.endsWith('.wasm')?'application/wasm':'application/javascript'});
  });
  await page.goto('http://localhost/');
  const frames=await page.evaluate(async()=>{
    const T=await import('three'),{createViewportOverlap}=await import('/viewport-overlap.mjs');
    const renderer=new T.WebGLRenderer();
    renderer.setSize(96,96);
    const scene=new T.Scene(),root=new T.Group(),camera=new T.OrthographicCamera(-1,1,1,-1,.1,10);
    scene.add(root);
    const plate=(color,order)=>{
      const mesh=new T.Mesh(new T.PlaneGeometry(1,1),new T.MeshBasicMaterial({color}));
      mesh.userData.modelingPrimitive=order+':0';mesh.renderOrder=order;root.add(mesh);
      return mesh;
    };
    // The later red draw would normally win a depth tie. Bias must retain blue.
    const red=plate(0xff0000,1),blue=plate(0x0000ff,0);
    blue.position.x=.25;
    const gl=renderer.getContext(),pixel=x=>{
      const buf=new Uint8Array(4);
      gl.readPixels(x,43,1,1,gl.RGBA,gl.UNSIGNED_BYTE,buf);return [...buf.slice(0,3)];
    };
    let ready;
    const overlay=createViewportOverlap(()=>ready.resolve(),msg=>{
      if(msg&&!msg.includes('正在')&&!msg.includes('同向')&&!msg.includes('未发现'))ready.reject(Error(msg));
    });
    function sample(x=0){
      camera.position.set(x,0,3);camera.lookAt(0,0,0);
      overlay.draw(root,scene,()=>renderer.render(scene,camera));
      return [pixel(50),pixel(28)];
    }
    async function settle(){
      ready=Promise.withResolvers();
      sample();
      const timeout=setTimeout(()=>ready.reject(Error('overlap worker timeout')),10000);
      try{await ready.promise;}finally{clearTimeout(timeout);}
      return sample();
    }
    const before=sample();
    overlay.set(false,true);
    const after=await settle(),left=sample(-1),right=sample(1);
    overlay.set(true,false);
    const marked=sample();
    blue.visible=false;const hidden=await settle();
    blue.visible=true;blue.position.z=-.1;
    const separated=await settle();
    blue.position.z=0;overlay.set(false,false);
    const restored=sample();
    renderer.dispose();
    return {before,after,left,right,marked,hidden,separated,restored};
  });
  const red=[255,0,0],blue=[0,0,255];
  assert.deepEqual(frames.before,[red,red]);
  for(const key of ['after','left','right'])assert.deepEqual(frames[key][0],blue,key);
  assert.deepEqual(frames.after[1],red);
  assert.notDeepEqual(frames.marked[0],red);assert.deepEqual(frames.marked[1],red);
  for(const key of ['hidden','separated','restored'])assert.deepEqual(frames[key],frames.before,key);
  console.log('PASS 视口交叠范围、三种视角的深度偏移、隐藏、移动和关闭后像素恢复');
}finally{await browser.close();}
