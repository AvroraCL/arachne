import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

// Exercise the actual GPU program. Checking the uniform table alone cannot
// detect a link error, which Three otherwise logs while exporting a dry scene.
export async function verifyOcean(browser,origin){
  const page=await browser.newPage();
  try{
    const html=await readFile(new URL('../public/paint.html',import.meta.url),'utf8');
    const map=html.match(/<script type="importmap">.*?<\/script>/s)[0];
    await page.route(origin+'/test-ocean',r=>r.fulfill({contentType:'text/html',body:map+'<body></body>'}));
    await page.goto(origin+'/test-ocean');
    const result=await page.evaluate(async()=>{
      const T=await import('three');
      const {createOcean}=await import('/ocean.mjs');
      const {oceanDefault,worldDefaults,worldSun}=await import('/world-texture.mjs');
      const renderer=new T.WebGLRenderer({preserveDrawingBuffer:true});
      renderer.setSize(128,80);
      const errors=[];
      renderer.debug.onShaderError=(gl,program,vertex,fragment)=>{
        errors.push([gl.getProgramInfoLog(program),gl.getShaderInfoLog(vertex),gl.getShaderInfoLog(fragment)].join(' '));
      };
      const scene=new T.Scene(),camera=new T.PerspectiveCamera(44,1.6,.1,4000);
      scene.background=new T.Color(0x000000);
      camera.position.set(2,8,12);
      camera.lookAt(0,0,0);
      const sun=worldSun(worldDefaults,new T.Vector3(),4);
      const sea=createOcean(oceanDefault,sun);
      scene.add(sea.mesh);
      const draw=t=>{
        sea.setTime(t);renderer.render(scene,camera);
        return renderer.domElement.toDataURL();
      };
      try{
        const a=draw(1),b=draw(2),c=draw(1);
        scene.add(sun,sun.target);
        sun.castShadow=true;
        renderer.shadowMap.enabled=true;
        const blocker=new T.Mesh(new T.BoxGeometry(5,10,5),new T.MeshBasicMaterial());
        blocker.castShadow=true;
        scene.add(blocker);
        const bright=draw(1);
        sea.mesh.receiveShadow=false;
        const unshadowed=draw(1);
        blocker.geometry.dispose();blocker.material.dispose();sun.shadow.dispose();
        return {errors,animated:a!==b,repeatable:a===c,shadow:bright!==unshadowed};
      }finally{sea.dispose();renderer.dispose();}
    });
    assert.deepEqual(result.errors,[]);
    assert.equal(result.shadow,true,'ocean receives shadows from real meshes');
    assert.ok(result.animated,'ocean must draw and animate');
    assert.ok(result.repeatable,'seeking must reproduce the same water');
  }finally{await page.close();}
}
