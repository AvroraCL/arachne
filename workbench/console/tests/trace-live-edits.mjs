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
    trace.setOptions({enabled:true,project:{transparent:true,
      appearance:{viewTransform:'Raw',look:'None',exposure:0,gamma:1},
      lighting:{preset:'custom',lights:[],lightStrength:0,rotation:0,environmentStrength:.02,environmentColor:'#000000'}},
      sampling:{maxSamples:2,denoise:false}});
    try{
      const base=await sample();
      material.emissive.set(0x00ff00);
      const tint=await sample();
      material.emissive.set(0xffffff);
      material.emissiveMap=texture;
      shift(.2);
      const map=await sample();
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
      return {base,tint,map,offset,back,uvEdit,replaced,interleaved,packedEdit};
    }finally{trace.dispose();texture.dispose();material.dispose();mesh.geometry.dispose();renderer.dispose();}
  });
  console.log('Live trace edits',samples);
  for(const key of ['base','map','back','replaced','packedEdit'])assert.ok(samples[key][0]-samples[key][1]>128,key);
  for(const key of ['tint','offset','uvEdit','interleaved'])assert.ok(samples[key][1]-samples[key][0]>128,key);
}
