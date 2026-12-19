// node tests/gpu-playback-browser.mjs http://127.0.0.1:<workbench port>
// Read back actual WebGL buffers only in this test, never in the viewport.
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
const base=new URL(process.argv[2]);
assert.ok(['localhost','127.0.0.1'].includes(base.hostname));
const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,
  args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
try{
  const page=await browser.newPage(),errors=[];
  page.on('console',m=>{if(['error','warning'].includes(m.type()))errors.push(m.text());});
  await page.route('**/rig-check',r=>r.fulfill({contentType:'text/html',body:
    '<link rel="icon" href="data:,"><script type="importmap">{"imports":{"three":"/vendor/three/build/three.module.js","three/addons/":"/vendor/three/examples/jsm/"}}</script>'}));
  await page.goto(new URL('/rig-check',base).href);
  const result=await page.evaluate(async()=>{
    const T=await import('three');
    const {createGpuPlayback}=await import('/animation-gpu.mjs');
    const {withSkin}=await import('/animation-skin.mjs');
    const {createMeshShading}=await import('/mesh-shading.mjs');
    const renderer=new T.WebGLRenderer(),gl=renderer.getContext(),gpu=createGpuPlayback(renderer);
    const base=new T.PlaneGeometry(2,2,3,3),mesh=new T.Mesh(base),shade=createMeshShading();
    mesh.userData.modelingId=0;mesh.name='plane';
    const bone={kind:'bone',binding:{object:'plane',weights:{0:.3,2:1.2,4:1,5:.4}},
      matrix:[[1,0,0,.2],[0,1,0,0],[0,0,1,.3]]};
    const shape={kind:'shape',binding:{object:'plane',deltas:{0:[0,.3,.1],4:[0,0,.4]}},values:[.6]};
    const camera=new T.PerspectiveCamera(40,1,.1,100);
    camera.position.z=4;
    function snapshot(settings,device){
      return withSkin(mesh,[bone,shape],()=>shade.draw(mesh,settings,()=>{
        renderer.render(mesh,camera);
        const g=mesh.geometry,rows=[];
        for(const name of ['position','normal','uv']){
          const a=g.attributes[name];
          let data;
          if(a.isGLBufferAttribute){
            data=new Float32Array(a.count*3);
            gl.bindBuffer(gl.COPY_READ_BUFFER,a.buffer);
            gl.getBufferSubData(gl.COPY_READ_BUFFER,0,data);
            gl.bindBuffer(gl.COPY_READ_BUFFER,null);
          }
          for(let j=0;j<(g.index?.count??a.count);j++){
            const i=g.index?g.index.getX(j):j;
            for(let k=0;k<a.itemSize;k++)rows.push(data?data[i*3+k]:a.getComponent(i,k));
          }
        }
        return rows;
      }),settings,device);
    }
    let max=0;
    for(const settings of [undefined,{0:{mode:'smooth'}},{0:{mode:'smooth',subdivision:1}}]){
      for(const d of [.25,.25,-.5]){
        bone.matrix[2][3]=d;shape.values[0]=d;
        const actual=snapshot(settings,gpu),reference=snapshot(settings);
        if(gpu.count!==1||actual.length!==reference.length||mesh.geometry!==base)throw Error('unexpected playback path');
        for(let i=0;i<actual.length;i++)max=Math.max(max,Math.abs(actual[i]-reference[i]));
      }
    }
    snapshot({0:{mode:'smooth',subdivision:2}},gpu);
    if(gpu.count)throw Error('unsupported refinement did not fall back');
    snapshot(undefined,gpu);
    const original=gl.getExtension.bind(gl);
    gl.getExtension=name=>name==='EXT_color_buffer_float'?null:original(name);
    const fallback=createGpuPlayback(renderer);
    snapshot(undefined,fallback);
    if(fallback.count)throw Error('missing float render targets did not fall back');
    fallback.dispose();gpu.dispose();shade.clear();renderer.dispose();
    return {max,error:gl.getError()};
  });
  assert.deepEqual(errors.filter(e=>!/GPU stall due to ReadPixels/.test(e)),[]);
  assert.equal(result.error,0);
  assert.ok(result.max<.0001,JSON.stringify(result));
  console.log('PASS GPU playback, pause, fallback and Rust reference',result);
}finally{await browser.close();}
