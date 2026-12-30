import assert from 'node:assert/strict';

// Keep a single camera, engine and geometry alive through all edits. A cold
// render for each swatch would hide stale material tables and UV attributes.
export async function checkTraceEdits(page){
  const samples=await page.evaluate(async()=>{
    const T=await import('three'),{createViewportPathTracer}=await import('/viewport-path-tracer.mjs');
    const renderer=new T.WebGLRenderer({alpha:true,preserveDrawingBuffer:true});
    renderer.setSize(64,64,false);
    const camera=new T.OrthographicCamera(-1,1,1,-1,.01,5);
    camera.position.z=2;camera.updateMatrixWorld();
    const material=new T.MeshStandardMaterial({color:0,emissive:0xff0000});
    const mesh=new T.Mesh(new T.PlaneGeometry(2,2),material);
    const root=new T.Group();root.add(mesh);
    const bounds=new T.Box3().setFromObject(root),host=document.createElement('div');
    const trace=createViewportPathTracer({renderer,host,request(){},onStatus(){}});
    const sample=async()=>{
      for(let i=0;i<1500;i++){
        trace.render(root,camera,bounds,{resolution:1,bounces:1,samples:2,ground:false},[]);
        if(trace.state().phase==='error')throw Error(trace.state().text);
        if(trace.state().phase==='ready'){
          const gl=renderer.getContext(),pixel=new Uint8Array(4);
          gl.readPixels(32,32,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
          return [...pixel];
        }
        await new Promise(r=>setTimeout(r,2));
      }
      throw Error('Trace edit did not converge');
    };
    const uv=mesh.geometry.attributes.uv;
    const shift=x=>{for(let i=0;i<uv.count;i++)uv.setX(i,uv.getX(i)*.1+x);uv.needsUpdate=true;};
    const texture=new T.DataTexture(new Uint8Array(64*4),64,1);
    for(let i=0;i<64;i++)texture.image.data.set(i<32?[255,0,0,255]:[0,255,0,255],4*i);
    texture.needsUpdate=true;
    let compiles=0;
    const compile=renderer.compileAsync.bind(renderer);
    renderer.compileAsync=(...args)=>{compiles++;return compile(...args);};
    const options={enabled:true,project:{transparent:true,
      appearance:{viewTransform:'Raw',look:'None',exposure:0,gamma:1},
      lighting:{preset:'custom',lights:[],lightStrength:0,rotation:0,environmentStrength:.02,environmentColor:'#000000'}},
      sampling:{maxSamples:2,denoise:false}};
    try{
      await trace.prewarm(root,camera,{ground:false},options.project);
      if(trace.state().phase!=='off'||!compiles)throw Error('Expected silent shader preparation');
      trace.setOptions(options);
      const base=await sample(),firstCompiles=compiles;
      trace.setOptions({enabled:false});
      if(host.dataset.renderPhase)throw Error('Stale trace status');
      trace.setOptions(options);
      const again=await sample();
      if(compiles!==firstCompiles||String(again)!==String(base))throw Error('Warm switch recompiled or changed pixels');
      trace.setOptions({enabled:false});
      material.emissive.set(0x00ff00);
      trace.setOptions(options);
      const tint=await sample();
      trace.setOptions({enabled:false});
      trace.discardCache();
      trace.setOptions(options);
      if(String(await sample())!==String(tint)||compiles<=firstCompiles)throw Error('Cache eviction did not rebuild cleanly');
      material.emissive.set(0xffffff);
      material.emissiveMap=texture;
      shift(.2);
      const map=await sample();
      const uploads=trace.textureSampling().uploads;
      mesh.position.x=.1;
      const moved=await sample();
      if(trace.textureSampling().uploads!==uploads||String(moved)!==String(map))
        throw Error('Rigid motion changed the texture or uploaded it again');
      // Updating both transform and source in the same refit must not reuse
      // the old atlas or material table, even for the same texture identity.
      mesh.position.x=.2;
      texture.image.data.set(Array.from({length:32*4},(_,i)=>[0,0,255,255][i%4]));
      texture.needsUpdate=true;
      const blue=await sample();
      if(blue[2]<180||blue[0]>30||trace.textureSampling().uploads!==uploads+1)
        throw Error('Texture update lost during a refit');
      mesh.position.x=0;
      for(let i=0;i<32;i++)texture.image.data.set([255,0,0,255],4*i);
      texture.needsUpdate=true;
      texture.offset.x=.5;
      const offset=await sample();
      texture.offset.x=0;
      const back=await sample();
      shift(.7);
      const uvEdit=await sample();
      const replacement=uv.clone();
      for(let i=0;i<replacement.count;i++)replacement.setX(i,.25);
      replacement.version=uv.version;
      mesh.geometry.setAttribute('uv',replacement);
      const replaced=await sample();
      const data=new T.InterleavedBuffer(new Float32Array(4*3),3);
      const packed=new T.InterleavedBufferAttribute(data,2,0);
      for(let i=0;i<packed.count;i++)packed.setXY(i,.75,.5);
      mesh.geometry.setAttribute('uv',packed);
      const interleaved=await sample();
      for(let i=0;i<packed.count;i++)packed.setX(i,.25);
      packed.needsUpdate=true;
      const packedEdit=await sample();
      const {tracePages}=await import('/trace-tiles.mjs');
      const canvas=document.createElement('canvas');
      canvas.width=canvas.height=512;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle='#00ff00';ctx.fillRect(0,0,256,256);
      // A four-pixel stripe on the last valid UDIM page. Packing the entire
      // numerical span into 2048 px destroys the stripe before tracing.
      ctx.fillStyle='#fff';ctx.fillRect(256,0,256,256);
      ctx.fillStyle='#f00';ctx.fillRect(382,0,4,256);
      const atlas=new T.CanvasTexture(canvas);
      atlas.flipY=false;atlas.generateMipmaps=false;atlas.minFilter=T.LinearFilter;
      const pages=[1001,1999].map(number=>({number,channel:'emission'}));
      const at=async(x,y)=>{
        for(let i=0;i<packed.count;i++)packed.setXY(i,x+(.5-i%2)*.01,y+(.5-(i>>1))*.01);
        packed.needsUpdate=true;
        return sample();
      };
      try{
        material.emissiveMap=null;material.emissive.set(0x0000ff);
        tracePages(material,{pages,tiles:pages,cols:2,cell:256,atlas});
        const last=await at(8.5,-98.5),size=trace.textureSampling().sources;
        const missing=await at(4.5,-6.5),first=await at(.5,.5);
        ctx.fillStyle='#0f0';ctx.fillRect(382,0,4,256);atlas.needsUpdate=true;
        const repainted=await at(8.5,-98.5);
        tracePages(material,null);
        const cleared=await sample();
        return {base,tint,map,offset,back,uvEdit,replaced,interleaved,packedEdit,
          last,missing,first,repainted,cleared,size};
      }finally{atlas.dispose();}
    }finally{trace.dispose();texture.dispose();material.dispose();mesh.geometry.dispose();renderer.dispose();}
  });
  console.log('Live trace edits',samples);
  for(const key of ['base','map','back','replaced','packedEdit'])assert.ok(samples[key][0]-samples[key][1]>128,key);
  for(const key of ['tint','offset','uvEdit','interleaved'])assert.ok(samples[key][1]-samples[key][0]>128,key);
  assert.ok(samples.last[0]>180&&samples.last[1]<30&&samples.last[2]<30,'last tile stripe');
  assert.ok(samples.size.every(([w,h])=>w<=512&&h<=512),'unused rows must not consume atlas space');
  for(const key of ['first','repainted'])assert.ok(samples[key][1]>180&&samples[key][2]<30,key);
  for(const key of ['missing','cleared'])assert.ok(samples[key][2]>180&&samples[key][1]<30,key);
}
