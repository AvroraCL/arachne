import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// A 4 mm gap, as on a deck with contact decals. Moving the entire scene by
// 120 m sideways must not send the continuation ray through the backing.
export async function verifyTraceDecals(browser,origin){
  const page=await browser.newPage();
  try{
    const html=await readFile(new URL('../public/paint.html',import.meta.url),'utf8');
    const map=html.match(/<script type="importmap">.*?<\/script>/s)[0];
    await page.route(origin+'/test-decals',r=>r.fulfill({contentType:'text/html',body:map+'<body></body>'}));
    await page.goto(origin+'/test-decals');
    const samples=await page.evaluate(async()=>{
      const T=await import('three');
      const {createPathTracingEngine}=await import('/path-tracing-engine.mjs');
      const renderer=new T.WebGLRenderer();
      renderer.setSize(32,16);
      const {engine}=await createPathTracingEngine(renderer);
      const scene=new T.Scene(),camera=new T.OrthographicCamera(-2,2,1,-1,.1,10);
      engine.renderToCanvas=false;engine.tiles.set(1,1);
      const plane=new T.PlaneGeometry(2,2);
      const add=(x,z,props)=>{
        const mesh=new T.Mesh(plane,new T.MeshStandardMaterial({color:0,roughness:1,...props}));
        mesh.position.set(x,0,z);
        scene.add(mesh);
      };
      for(const x of [-1,1]){
        add(x,0,{emissive:0x00ff00});
        add(x,-.1,{emissive:0xff0000});
        for(let i=0;i<3;i++)add(x,.004+i*.00032,x<0?{transparent:true,opacity:0}:{alphaTest:.5,opacity:0});
      }
      const results=[];
      try{
        for(const x of [0,120,-120]){
          camera.position.set(x,0,2);
          scene.position.x=x;
          scene.updateMatrixWorld();camera.updateMatrixWorld();
          engine.setScene(scene,camera);
          const start=performance.now();
          do{
            engine.renderSample();
            if(performance.now()-start>30000)throw Error('等待透明材质渲染超时');
            if(engine.isCompiling)await new Promise(r=>setTimeout(r,10));
          }while(engine.samples<1);
          for(const u of [8,24]){
            const pixel=new Float32Array(4);
            renderer.readRenderTargetPixels(engine.target,u,8,1,1,pixel);
            results.push([x,u,pixel[0],pixel[1]]);
          }
        }
      }finally{
        for(const mesh of scene.children)mesh.material.dispose();
        plane.dispose();engine.dispose();renderer.dispose();
      }
      return results;
    });
    for(const [x,u,red,green] of samples)
      assert.ok(green>.95&&red<.05,`backing under ${u===8?'blend':'mask'} at ${x} m has RG ${red},${green}`);
  }finally{await page.close();}
}
