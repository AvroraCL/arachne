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
    const {samples,textures}=await page.evaluate(async()=>{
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
      let textures;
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
        plane.dispose();engine.dispose();
        textures=renderer.info.memory.textures;
        renderer.dispose();
      }
      return {samples:results,textures};
    });
    assert.equal(textures,0,'tracer should release GPU tables before the next material preview');
    for(const [x,u,red,green] of samples)
      assert.ok(green>.95&&red<.05,`backing under ${u===8?'blend':'mask'} at ${x} m has RG ${red},${green}`);
    await verifyTraceCancellation(page);
  }finally{await page.close();}
}

// Closing a wet viewport while the driver's async compiler is busy used to
// leave a Three timer polling an already disposed renderer.
async function verifyTraceCancellation(page){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const result=await page.evaluate(async()=>{
    const {WebGLRenderer}=await import('three');
    const {createPathTracingEngine}=await import('/path-tracing-engine.mjs');
    const renderer=new WebGLRenderer();
    renderer.setSize(32,16);
    const {engine}=await createPathTracingEngine(renderer);
    const material=engine._pathTracer.material;
    let calls=0;
    const original=renderer.compile;
    renderer.compile=(...args)=>{calls++;return original.apply(renderer,args);};
    for(let i=1;i<=3;i++)material.setDefine('ARACHNE_TEST_SWITCH',i);
    await Promise.resolve();
    const pending=engine.isCompiling;
    engine.dispose();renderer.dispose();
    const start=performance.now();
    do{
      await new Promise(r=>setTimeout(r,30));
    }while(engine.isCompiling&&performance.now()-start<2000);
    return {calls,pending,finished:!engine.isCompiling};
  });
  assert.deepEqual(errors,[]);
  assert.deepEqual(result,{calls:1,pending:true,finished:true});
}
