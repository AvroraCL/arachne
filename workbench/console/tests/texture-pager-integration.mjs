// Exercise real WebGL program reuse, including the transition back from a
// non-paged material. A stale texture unit samples the red overview instead.
import assert from 'node:assert/strict';
import sharp from 'sharp';

async function verifyTileValues(page,origin){
  const url=origin+'/api/projects/probe/paint/assets/test-scalar';
  const body=await sharp(Buffer.from([211,60,176,0,23,213,30,255]),{
    raw:{width:2,height:1,channels:4}
  }).png().toBuffer();
  const send=route=>route.fulfill({body,contentType:'image/png'});
  await page.route(url,send);
  try{
    const values=await page.evaluate(async()=>{
      const {loadStaticPages,tilePages}=await import('/texture-pager.mjs');
      const layout={tiles:[{number:1022,maps:{
        roughness:{asset:'test-scalar'},metallic:{color:'#7f0c22'}
      }}]};
      const page=await loadStaticPages('probe',layout,tilePages(layout),2,new AbortController().signal);
      try{return [...page.atlas.image.getContext('2d').getImageData(0,0,4,1).data];}
      finally{page.atlas.dispose();}
    });
    assert.deepEqual(values,[211,211,211,255,23,23,23,255,127,127,127,255,127,127,127,255]);
  }finally{await page.unroute(url,send);}
}

async function verifyRepaint(page,origin){
  const url=origin+'/api/projects/probe/paint/assets/slot-*';
  const images=await Promise.all(Array.from({length:9},(_,i)=>
    sharp({create:{width:512,height:512,channels:4,background:{r:20*i,g:30,b:40,alpha:1}}}).png().toBuffer()));
  // The replacement carries hidden RGB only inside a small transparent patch.
  // All other texels are empty and must not retain the previous page.
  const next=Buffer.alloc(512*512*4);
  for(let y=0;y<20;y++)for(let x=0;x<20;x++)next.set([180,30,40,0],4*(y*512+x));
  images.push(await sharp(next,{raw:{width:512,height:512,channels:4}}).png().toBuffer());
  const reads=[];
  const send=async route=>{
    const i=Number(route.request().url().split('-').at(-1));
    reads.push(i);
    await route.fulfill({body:images[i],contentType:'image/png'});
  };
  await page.route(url,send);
  try{
    const result=await page.evaluate(async()=>{
      const {materialPager}=await import('/texture-pager.mjs');
      const {MeshStandardMaterial}=await import('three');
      const material=new MeshStandardMaterial(),host=document.createElement('div');
      let picks=0;
      const pager=materialPager(host,()=>{},()=>{picks++;return null;});
      const tiles=Array.from({length:8},(_,i)=>({number:1001+i,asset:'slot-'+i}));
      async function draw(){
        const start=performance.now();
        pager.sync({id:'probe',source:{material:'trim'},paint:{textureLayout:{trim:{size:512,tiles}}}});
        pager.bind(material,'trim',true);
        pager.setExporting(true);
        await pager.ready(()=>false);
        pager.setExporting(false);
        const shader={uniforms:{},vertexShader:'',fragmentShader:''};
        material.onBeforeCompile(shader);
        const atlas=shader.uniforms.pageOverview.value,g=atlas.image.getContext('2d');
        const pixels=tiles.map((_,i)=>{
          const data=g.getImageData((i%3)*512+12,Math.floor(i/3)*512+12,1,1).data;
          return [data[0],data[3]];
        });
        const outside=[...g.getImageData(256,512+256,1,1).data];
        return {id:atlas.id,pixels,outside,ms:Math.round(performance.now()-start)};
      }
      try{
        const initial=await draw();
        tiles[3]={number:1004,asset:'slot-8'};
        const patch=await draw();
        tiles[3]={number:1004,asset:'slot-9'};
        const transparent=await draw();
        pager.camera('already-sharp',1200);
        await new Promise(resolve=>setTimeout(resolve,175));
        return {initial,patch,transparent,picks};
      }finally{pager.dispose();material.dispose();}
    });
    const {initial,patch,transparent}=result;
    console.log('UDIM 8 pages and two single-page edits',{reads:reads.length,ms:[initial.ms,patch.ms,transparent.ms]});
    assert.deepEqual(reads,[0,1,2,3,4,5,6,7,8,9]);
    assert.equal(result.picks,0,'full-size pages do not need a mesh hit test');
    assert.equal(initial.id,patch.id);
    assert.equal(patch.id,transparent.id);
    assert.deepEqual(initial.pixels,Array.from({length:8},(_,i)=>[20*i,255]));
    assert.deepEqual(patch.pixels,initial.pixels.with(3,[160,255]));
    assert.deepEqual(transparent.pixels,initial.pixels.with(3,[180,255]));
    assert.deepEqual(patch.outside,[160,30,40,255]);
    assert.deepEqual(transparent.outside,[0,0,0,255]);
  }finally{await page.unroute(url,send);}
}

export async function verifyPager(page,origin){
  await page.goto(origin+'/paint.html');
  await verifyTileValues(page,origin);
  await verifyRepaint(page,origin);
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
    let picks=0;
    const pager=materialPager(host,()=>{},()=>{picks++;return {u,v:.25};});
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
    const start=performance.now();
    for(let i=0;i<12&&!host.dataset.texturePage;i++){
      pager.camera('orbit'+i,1000);
      await new Promise(r=>setTimeout(r,20));
    }
    const duringOrbit=!!host.dataset.texturePage;
    while(!host.dataset.texturePage&&performance.now()-start<3000)await new Promise(r=>setTimeout(r,10));
    const elapsed=Math.round(performance.now()-start);
    const first=draw(true),off=draw(false),again=draw(true);
    u=.25;
    await refine('left');
    const movedPage=host.dataset.texturePage;
    pager.camera('out',12);
    u=1.75;
    const uv=geo.attributes.uv;
    for(let i=0;i<uv.count;i++)uv.setX(i,uv.getX(i)+1);
    uv.needsUpdate=true;
    await refine('repeat');
    const repeated=draw(true);
    const before=picks;
    pager.camera('pending',1200);
    pager.source('Shared',{color:{image:{width:1024,height:1024}}},raw,1024);
    for(let i=0;i<10;i++)pager.camera('resident'+i,1200);
    await new Promise(r=>setTimeout(r,160));
    const extraPicks=picks-before;
    const {textureUsage}=await import('/texture-resources.mjs');
    const doc={id:'probe',source:{material:'Detached'},paint:{textureLayout:{
      Detached:{size:512,tiles:[{number:1002,color:'#00ff00'}]}
    }}};
    pager.sync(doc,new Map());
    const idle=textureUsage().gpu;
    pager.sync(doc,new Map([['Detached',true]]));
    const restored=textureUsage().gpu;
    pager.sync(doc,new Map());
    const detached=textureUsage().gpu;
    pager.dispose();material.dispose();geo.dispose();map.dispose();renderer.dispose();
    return {first,off,again,repeated,duringOrbit,elapsed,movedPage,extraPicks,idle,restored,detached};
  });
  console.log('WebGL page samples',results);
  assert.ok(results.duringOrbit,'camera motion must not starve local texture detail');
  assert.equal(results.movedPage,'1001/0/0');
  assert.equal(results.extraPicks,0,'native color must retire pending picks and avoid new ones');
  assert.equal(results.restored-results.idle,16,'a flat fill only needs a 2×2 RGBA cell');
  assert.equal(results.idle,results.detached);
  for(const key of ['first','again','repeated'])assert.ok(results[key][1]>200&&results[key][0]<60,key);
  assert.ok(results.off[0]>200&&results.off[1]<60);
}

export async function verifyResidentColor(page,origin,id){
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/paint.html?project='+id);
  await page.locator('[data-area-mode=material]').click();
  const view=page.locator('.editor-viewport[data-state=ready]').first();
  await view.waitFor();
  await page.waitForFunction(()=>document.querySelector('.editor-viewport[data-texture-color="4096"]'),null,{timeout:60000});
  const initial=await view.getAttribute('data-texture-proxy');
  assert.ok(Number(initial)<4096);
  await view.hover();
  await page.mouse.wheel(0,Number(initial)>512?1500:-1500);
  await page.waitForFunction(size=>document.querySelector('.editor-viewport[data-state=ready]').dataset.textureProxy!==size,initial,{timeout:10000});
  assert.equal(await view.getAttribute('data-texture-color'),'4096');
  assert.equal(await view.getAttribute('data-texture-page'),null);
  assert.deepEqual(errors,[]);
  console.log('PASS 4K color retained across PBR zoom',initial,'->',await view.getAttribute('data-texture-proxy'));
}
