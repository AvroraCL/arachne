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
    await verifyTraceGeometry(page);
    await verifyTraceCancellation(page);
  }finally{await page.close();}
}

// Closing a wet viewport while the driver's async compiler is busy used to
// leave a Three timer polling an already disposed renderer.
async function verifyTraceCancellation(page){
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const result=await page.evaluate(async()=>{
    const {WebGLRenderer,Scene,Mesh,BoxGeometry,MeshStandardMaterial,PerspectiveCamera}=await import('three');
    const {createPathTracingEngine}=await import('/path-tracing-engine.mjs');
    const renderer=new WebGLRenderer();
    renderer.setSize(32,16);
    const {engine}=await createPathTracingEngine(renderer);
    const material=engine._pathTracer.material;
    let calls=0;
    const original=renderer.compile;
    renderer.compile=(...args)=>{calls++;return original.apply(renderer,args);};
    // The initial empty scene deliberately defers compilation. Only a real
    // scene should enqueue the final variant, even with several edits.
    material.setDefine('ARACHNE_TEST_SWITCH',0);
    await Promise.resolve();
    const emptyCalls=calls;
    const scene=new Scene(),mesh=new Mesh(new BoxGeometry(),new MeshStandardMaterial());
    scene.add(mesh);
    engine.setScene(scene,new PerspectiveCamera());
    for(let i=1;i<=3;i++)material.setDefine('ARACHNE_TEST_SWITCH',i);
    await Promise.resolve();
    const pending=engine.isCompiling;
    engine.dispose();mesh.geometry.dispose();mesh.material.dispose();renderer.dispose();
    const start=performance.now();
    do{
      await new Promise(r=>setTimeout(r,30));
    }while(engine.isCompiling&&performance.now()-start<2000);
    return {emptyCalls,calls,pending,finished:!engine.isCompiling};
  });
  assert.deepEqual(errors,[]);
  assert.deepEqual(result,{emptyCalls:0,calls:1,pending:true,finished:true});
}

// Compare the actual traced pixel with the object ID in the EXR geometry payload.
async function verifyTraceGeometry(page){
  const results=await page.evaluate(async()=>{
    const T=await import('three');
    const {createPathTracingEngine}=await import('/path-tracing-engine.mjs');
    const {useRenderTextureAtlas}=await import('/render-texture-atlas.mjs');
    const {downloadGeometryPasses}=await import('/render-geometry-passes.mjs');
    const {renderBands}=await import('/render-bands.mjs');
    const renderer=new T.WebGLRenderer(),h=16;
    const meshes=[],textures=[];
    function texture(offset=0,channel=0){
      const t=new T.DataTexture(Uint8Array.from([0,0,0,0,255,255,255,255]),2,1);
      t.offset.x=offset;t.channel=channel;t.needsUpdate=true;
      textures.push(t);
      return t;
    }
    const {fillLivePaintTextures}=await import('/viewport-materials.mjs');
    function detail(height,alpha){
      const pixels=new Uint8Array(15);
      pixels[9]=height;pixels[13]=alpha;
      const map=()=>new T.DataTexture(new Uint8Array(4),1,1);
      const maps={color:map(),scalar:map(),detail:map()};
      fillLivePaintTextures(pixels,1,maps);
      maps.detail.needsUpdate=true;
      textures.push(...Object.values(maps));
      return maps.detail;
    }
    const cases=[
      ['cutout',{map:texture(),alphaTest:.5}],
      ['shifted colour alpha',{map:texture(.5),alphaTest:.5}],
      ['shifted opacity mask',{alphaMap:texture(.5),alphaTest:.5}],
      ['opaque',{map:texture()}],
      ['opaque opacity',{opacity:.1}],
      ['mask',{alphaMap:texture(),alphaTest:.5}],
      ['uv1',{map:texture(0,1),alphaTest:.5}],
      ['uv1 mask',{alphaMap:texture(0,1),alphaTest:.5}],
      ['uv1 mixed solid',{map:texture(.5),alphaMap:texture(0,1),alphaTest:.5}],
      ['uv1 mixed clear',{map:texture(0,1),alphaMap:texture(),alphaTest:.5}],
      ['uv1 shifted clear',{map:texture(-.5,1),alphaMap:texture(0,1),alphaTest:.5}],
      ['unlit UV1 solid',{map:texture(0,1),alphaTest:.5}],
      ['unlit UV0 clear',{map:texture(),alphaTest:.5}],
      ['unlit vertex clear',{map:texture(0,1),vertexColors:true,alphaTest:.5}],
      ['vertex',{vertexColors:true,alphaTest:.5}],
      ['painted clear',{alphaMap:detail(255,0),alphaTest:.5}],
      ['painted solid',{alphaMap:detail(0,255),alphaTest:.5}],
      ['painted blend clear',{alphaMap:detail(255,0),transparent:true}],
      ['painted blend solid',{alphaMap:detail(0,255),transparent:true}],
      ['independent transforms',{map:texture(.5),alphaMap:texture(),alphaTest:.5}],
      ['transparent',{map:texture(),transparent:true}],
      ['opaque vertex',{vertexColors:true}],
      ['hidden back',{side:T.FrontSide},true],
      ['hidden front',{side:T.BackSide}],
      ['visible back',{side:T.BackSide},true],
      ['double-sided',{side:T.DoubleSide},true]
    ];
    const n=cases.length,w=n*16;
    renderer.setSize(w,h);
    const {engine}=await createPathTracingEngine(renderer);
    engine.renderToCanvas=false;engine.tiles.set(1,1);
    const atlas=useRenderTextureAtlas(engine,renderer,{fileFormat:'OPEN_EXR'});
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-n,n,1,-1,.1,20);
    camera.position.z=3;
    try{
      cases.forEach(([name,props,reverse],i)=>{
        for(const front of [false,true]){
          const plane=new T.PlaneGeometry(2,2);
          for(const [key,u] of [['uv',.25],['uv1',.75]]){
            const uv=plane.attributes.uv.clone();
            for(let j=0;j<uv.count;j++)uv.setXY(j,u,.5);
            plane.setAttribute(key,uv);
          }
          plane.setAttribute('color',new T.Float32BufferAttribute(Array.from({length:4},()=>[1,1,1,0]).flat(),4));
          const material=front&&name.startsWith('unlit')?new T.MeshBasicMaterial({color:0x00ff00,...props}):
            new T.MeshStandardMaterial({color:0,roughness:1,emissive:front?0x00ff00:0xff0000,...(front?props:{})});
          const mesh=new T.Mesh(plane,material);
          if(front&&reverse)mesh.rotation.y=Math.PI;
          mesh.position.set(i*2+1-n,0,front ? .2 : 0);
          mesh.userData.passObject={index:front?0:1,name:front?'front':'back'};
          meshes.push(mesh);scene.add(mesh);
        }
      });
      scene.updateMatrixWorld();camera.updateMatrixWorld();
      const raster=new T.WebGLRenderTarget(w,h),reference=new Uint8Array(w*h*4);
      try{
        renderer.setRenderTarget(raster);
        renderer.render(scene,camera);
        renderer.readRenderTargetPixels(raster,0,0,w,h,reference);
      }finally{renderer.setRenderTarget(null);raster.dispose();}
      engine.setScene(scene,camera);
      const sample=async()=>{
        const start=performance.now();
        do{
          engine.renderSample();
          if(performance.now()-start>30000)throw Error('等待透明材质渲染超时');
          if(engine.isCompiling)await new Promise(r=>setTimeout(r,10));
        }while(engine.samples<1);
      };
      await sample();
      const [band]=renderBands({width:w,height:h}),{state}=band;
      await downloadGeometryPasses(renderer,engine,scene,camera,null,10,{...band,last:false});
      const pixels=new Float32Array(await new Blob(state.geometry).arrayBuffer());
      const initial=cases.map(([name],i)=>{
        const x=i*16+8,y=8,pixel=new Float32Array(4);
        renderer.readRenderTargetPixels(engine.target,x,y,1,1,pixel);
        const id=pixels[((2*(h-1-y)+1)*w+x)*4];
        const at=(y*w+x)*4;
        return [name,pixel[0],pixel[1],id,reference[at],reference[at+1]];
      });
      // Reuse an already uploaded texture. The atlas size does not change
      // when this material starts and then stops reading an emissive map.
      const i=cases.findIndex(([name])=>name==='opaque'),front=meshes[2*i+1].material;
      const green=[];
      for(const map of [front.map,null]){
        front.emissiveMap=map;
        engine.updateMaterials();
        await sample();
        const pixel=new Float32Array(4);
        renderer.readRenderTargetPixels(engine.target,i*16+8,8,1,1,pixel);
        green.push(pixel[1]);
      }
      return {initial,green};
    }finally{
      for(const mesh of meshes){mesh.geometry.dispose();mesh.material.dispose();}
      atlas.dispose();
      for(const t of textures)t.dispose();
      engine.dispose();renderer.dispose();
    }
  });
  assert.ok(results.green[0]<.05&&results.green[1]>.95,'changing map usage must refresh the traced material '+results.green);
  for(const [name,red,green,id,r,g] of results.initial){
    if(name.startsWith('uv1')||name.startsWith('unlit')){
      assert.equal(g>r,!name.endsWith('clear'),name+' raster');
      assert.equal(green>red,g>r,name+' should match the rasterized foreground');
    }
    if(name.startsWith('painted')){
      assert.equal(g>r,name.endsWith('solid'),name+' raster');
      assert.equal(green>red,g>r,name+' should match live paint');
    }
    assert.ok(Math.max(red,green)>.95&&Math.min(red,green)<.05,name);
    assert.equal(id,green>red?1:2,name);
  }
}
