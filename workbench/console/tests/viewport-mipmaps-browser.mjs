// Run with node tests/viewport-mipmaps-browser.mjs (Chrome or CHROME_PATH).
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const browser=await chromium.launch(process.env.CHROME_PATH?
  {executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
try{
  const page=await browser.newPage();
  const modules={
    '/preview.js':'../public/viewport-mipmaps.mjs',
    '/three.module.js':'../node_modules/three/build/three.module.js',
    '/three.core.js':'../node_modules/three/build/three.core.js'
  };
  await page.route('**/*',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/')return route.fulfill({contentType:'text/html',
      body:'<script type="importmap">{"imports":{"three":"/three.module.js"}}</script>'});
    if(!Object.hasOwn(modules,path))return route.abort();
    return route.fulfill({path:fileURLToPath(new URL(modules[path],import.meta.url)),contentType:'application/javascript'});
  });
  await page.goto('http://localhost/');
  const samples=await page.evaluate(async()=>{
    const T=await import('three'),{createMipPreview}=await import('/preview.js');
    const renderer=new T.WebGLRenderer();
    renderer.setSize(256,256);
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,0.1,10);
    camera.position.z=2;
    const mesh=new T.Mesh(new T.PlaneGeometry(2,2),new T.MeshBasicMaterial({name:'body',color:0x00ff00}));
    scene.add(mesh);
    const preview=createMipPreview();
    const levels=[[255,0,0],[255,0,0],[128,0,128],[0,0,255]].map((rgb,i)=>{
      const width=256>>i,data=new Uint8Array(width*width*4);
      for(let j=0;j<data.length;j+=4)data.set([...rgb,255],j);
      return {width,height:width,rgba:data.buffer};
    });
    preview.apply([{slot:'body',levels}],new Set(['body']),256);
    const gl=renderer.getContext();
    function sample(){
      renderer.render(scene,camera);
      const pixel=new Uint8Array(4);
      gl.readPixels(128,128,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
      return Array.from(pixel.slice(0,3));
    }
    const result=[];
    for(const size of [256,128,64,32,8]){
      mesh.scale.setScalar(size/256);
      preview.draw(scene,()=>result.push(sample()));
    }
    result.push(sample());
    preview.clear();
    return result;
  });
  console.log(samples);
  const expected=[[255,0,0],[255,0,0],[128,0,128],[0,0,255],[0,0,255],[0,255,0]];
  assert.ok(samples.every((rgb,i)=>rgb.every((v,j)=>Math.abs(v-expected[i][j])<=2)));
}finally{await browser.close();}
