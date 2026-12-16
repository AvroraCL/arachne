// Exercise real WebGL program reuse, including the transition back from a
// non-paged material. A stale texture unit samples the red overview instead.
import assert from 'node:assert/strict';
export async function verifyPager(page,origin){
  await page.goto(origin+'/paint.html');
  const results=await page.evaluate(async()=>{
    const T=await import('three');
    const {materialPager}=await import('/texture-pager.mjs');
    const host=document.createElement('div'),renderer=new T.WebGLRenderer();
    renderer.setSize(64,64);
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,0.1,10);
    camera.position.z=2;
    const map=new T.DataTexture(new Uint8Array([255,0,0,255]),1,1);
    map.needsUpdate=true;map.wrapS=map.wrapT=T.RepeatWrapping;
    const material=new T.MeshStandardMaterial({map});
    scene.add(new T.AmbientLight(0xffffff,Math.PI));
    const geo=new T.PlaneGeometry(2,2);
    scene.add(new T.Mesh(geo,material));
    const draw=enabled=>{
      pager.bind(material,'Shared',enabled);
      material.needsUpdate=true;
      renderer.render(scene,camera);
      const gl=renderer.getContext(),pixel=new Uint8Array(4);
      gl.readPixels(48,16,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
      return [...pixel];
    };
    let u=.75;
    const pager=materialPager(host,()=>{},()=>({u,v:.25}));
    const raw=new Uint8Array(1024*1024*4);
    for(let i=0;i<1024*1024;i++)raw[4*i+Number(i%1024>=512)]=255;
    pager.sync({id:'probe',source:{material:'Shared'},paint:{}});
    pager.source('Shared',{color:map},raw,1024);
    const refine=async key=>{
      host.removeAttribute('data-texture-page');
      pager.camera(key,1000);
      const until=performance.now()+3000;
      while(!host.dataset.texturePage&&performance.now()<until)await new Promise(r=>setTimeout(r,20));
    };
    draw(true);
    await refine('first');
    const first=draw(true),off=draw(false),again=draw(true);
    pager.camera('out',12);
    u+=1;
    const uv=geo.attributes.uv;
    for(let i=0;i<uv.count;i++)uv.setX(i,uv.getX(i)+1);
    uv.needsUpdate=true;
    await refine('repeat');
    const repeated=draw(true);
    pager.dispose();material.dispose();geo.dispose();map.dispose();renderer.dispose();
    return {first,off,again,repeated};
  });
  console.log('WebGL page samples',results);
  for(const key of ['first','again','repeated'])assert.ok(results[key][1]>200&&results[key][0]<60,key);
  assert.ok(results.off[0]>200&&results.off[1]<60);
}
