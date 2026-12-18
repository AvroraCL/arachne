// Exercise the same production WebGL and Three.js code used by export.
// Supply a running local workbench URL. No project is opened or modified.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
const base=new URL(process.argv[2]);
assert.ok(['localhost','127.0.0.1'].includes(base.hostname));
const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,
  args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
try{
  const page=await browser.newPage();
  const errors=[];
  page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
  await page.route('**/toon-check',r=>r.fulfill({contentType:'text/html',body:
    '<link rel="icon" href="data:,"><script type="importmap">{"imports":{"three":"/vendor/three/build/three.module.js","three/addons/":"/vendor/three/examples/jsm/"}}</script>'}));
  await page.goto(new URL('/toon-check',base).href);
  const changes=await page.evaluate(async()=>{
    const T=await import('three');
    const {createToonPass}=await import('/toon-pass.mjs');
    const {toonLook}=await import('/toon-look.mjs');
    const renderer=new T.WebGLRenderer({preserveDrawingBuffer:true});
    renderer.setSize(180,128);
    const gl=renderer.getContext(),scene=new T.Scene(),camera=new T.PerspectiveCamera(42,180/128,.1,20);
    camera.position.z=4;
    const material=new T.MeshStandardMaterial({color:0xa57756});
    material.name='surface';
    const geometry=new T.SphereGeometry(1,64,32),mesh=new T.Mesh(geometry,material);
    const attr=new T.BufferAttribute(new Float32Array(geometry.attributes.position.count*2).fill(1),2);
    geometry.setAttribute('_arachne_edge',attr);
    scene.add(mesh);
    const parser={json:{materials:[]}},pass=await createToonPass(parser);
    const look={...toonLook('h',{surface:{role:'standard',width:1}}),focus:2,bloom:0,outline:0};
    function pixels(patch={},pose=[],drawPass=pass){
      drawPass.draw(renderer,scene,camera,scene,pose,{...look,...patch});
      if(mesh.children.length||mesh.material!==material||renderer.getRenderTarget())throw Error('draw leaked into scene');
      const bytes=new Uint8Array(180*128*4);
      gl.readPixels(0,0,180,128,gl.RGBA,gl.UNSIGNED_BYTE,bytes);
      return bytes;
    }
    const delta=(a,b)=>a.reduce((sum,v,i)=>sum+Number(Math.abs(v-b[i])>2),0);
    const out={},normal=pixels();
    out.bands=delta(normal,pixels({bands:5}));
    out.outline=delta(normal,pixels({outline:4}));
    out.distance=delta(pixels({outline:4,distanceFade:0}),pixels({outline:4,distanceFade:1}));
    attr.array.fill(0);attr.needsUpdate=true;
    out.suppressed=delta(normal,pixels({outline:4}));
    attr.array.fill(1);attr.needsUpdate=true;
    out.rim=delta(normal,pixels({rim:2}));
    for(const role of ['eye','hair','face']){
      look.materials.surface.role=role;
      out[role]=delta(pixels({[role]:0}),pixels({[role]:1}));
    }
    out.head=delta(pixels(),pixels({},[{kind:'bone',target:'h',matrix:[[0,-1,0,0],[1,0,0,0],[0,0,1,0]]}]));
    const control=pixels({bloom:.001,rim:2});
    for(const key of ['bloom','fringe','aperture'])out[key]=delta(control,pixels({bloom:.001,rim:2,[key]:2}));
    // Decode actual embedded glTF images through GLTFLoader, including maps
    // referenced only from the MMD extension and not the PBR base texture.
    const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
    const ramp=document.createElement('canvas');ramp.width=ramp.height=16;
    const ctx=ramp.getContext('2d');
    const gradient=ctx.createLinearGradient(0,0,16,16);
    gradient.addColorStop(0,'black');gradient.addColorStop(1,'white');
    ctx.fillStyle=gradient;ctx.fillRect(0,0,16,16);
    const uri=ramp.toDataURL(),byteLength=atob(uri.split(',')[1]).length;
    const basis=pixels();
    for(const map of ['faceMap','sphere','ramp']){
      const doc={asset:{version:'2.0'},scenes:[{nodes:[]}],scene:0,
        buffers:[{byteLength,uri}],bufferViews:[{buffer:0,byteLength}],
        images:[{mimeType:'image/png',bufferView:0}],textures:[{source:0}],
        materials:[{name:'surface',extras:{arachneToon:{[map]:0,mode:'multiply'}}}]};
      const gltf=await new GLTFLoader().parseAsync(JSON.stringify(doc),'');
      const mapped=await createToonPass(gltf.parser);
      out[map]=delta(basis,pixels({},[],mapped));
      mapped.dispose();
    }
    pass.dispose();geometry.dispose();material.dispose();renderer.dispose();
    return out;
  });
  console.log(changes);
  assert.deepEqual(errors,[]);
  for(const [key,n] of Object.entries(changes))assert.ok(key==='suppressed'?n===0:n>10,key);
}finally{await browser.close();}
