// node tests/workspace-appearance-integration.mjs --viewport-proof-m01
import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';

export async function checkViewportProof({browser,origin,api,id,evidence}){
  const page=await browser.newPage({viewport:{width:1472,height:920}});
  page.setDefaultTimeout(18000);
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.log(e.message);});
  const before=await api('/api/projects/'+id);
  const shot=name=>path.join(evidence,'proof-'+name+'.png');
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=material]:enabled').first().click();
    const view=page.locator('.editor-viewport[data-state=ready]:visible').first();
    await view.waitFor({timeout:60000});
    const canvas=view.locator(':scope > canvas').first();
    const toggle=page.locator('summary[aria-label="着色设置"]:visible').first();
    const pop=page.locator('.viewport-display-popover[aria-label="着色设置"]:visible').first();
    async function settings(){
      if(!await pop.isVisible())await toggle.click();
      await pop.waitFor();
    }
    async function choose(text){
      await settings();
      await pop.getByRole('button',{name:'预览后端'}).click();
      await page.getByRole('option',{name:text,exact:true}).click();
    }
    async function sample(name){
      if(await pop.isVisible())await toggle.click();
      await page.mouse.move(2,2);
      const bytes=await canvas.screenshot({path:shot(name)});
      return sharp(bytes).resize(360,216,{fit:'fill'}).removeAlpha().raw().toBuffer();
    }
    await page.locator('[data-flow="viewport.shading.material"]:visible').first().click();
    const first=await sample('base');
    await choose('漆面校对');
    await page.locator('[data-preview-backend="arachne.paint-proof"]:visible').first().waitFor();
    const lit=await sample('east');
    await settings();
    await pop.screenshot({path:shot('options')});
    const angle=pop.locator('input[aria-label="太阳方位"]');
    await angle.fill('265');
    const rotated=await sample('west');
    await choose('实时材质');
    const after=await sample('returned');
    const diff=(a,b)=>a.reduce((n,v,i)=>n+Math.abs(v-b[i]),0)/a.length;
    console.log('M-01 preview deltas',diff(lit,first),diff(lit,rotated),diff(after,first));
    assert.ok(diff(lit,rotated)>1);
    assert.ok(diff(first,after)<.7);
    assert.equal(await view.getAttribute('data-preview-backend'),null);
    await verifyUploads(page);
    assert.equal((await api('/api/projects/'+id)).revision,before.revision);
    assert.deepEqual(errors,[]);
  }catch(error){
    await page.screenshot({path:shot('failure')}).catch(()=>{});
    throw error;
  }finally{await page.close();}
}

async function verifyUploads(page){
  const result=await page.evaluate(async()=>{
    const T=await import('three');
    const {createViewportAdapters,viewportAdapters}=await import('./viewport-adapters.mjs');
    const renderer=new T.WebGLRenderer();
    renderer.setSize(128,128);
    const gl=renderer.getContext();
    const scene=new T.Scene(),camera=new T.OrthographicCamera(-1,1,1,-1,.01,8);
    camera.position.z=2;
    const uploads={color:0,normal:0,rough:0,geometry:0};
    function texture(key,n){
      const tex=new T.DataTexture(new Uint8Array(n*n*4).fill(230),n,n);
      tex.onUpdate=()=>uploads[key]++;
      tex.needsUpdate=true;
      return tex;
    }
    const map=texture('color',4096),normalMap=texture('normal',128),roughnessMap=texture('rough',128);
    map.colorSpace=T.SRGBColorSpace;
    for(let y=0;y<128;y++)for(let x=0;x<128;x++){
      const off=(y*128+x)*4;
      normalMap.image.data.set([128,2*y,220,255],off);
      roughnessMap.image.data[off+1]=x*2;
    }
    const mesh=new T.Mesh(new T.PlaneGeometry(2,2),new T.MeshStandardMaterial({map,normalMap,roughnessMap}));
    mesh.geometry.attributes.position.onUpload(()=>uploads.geometry++);
    scene.add(mesh);
    let ready,fail;
    const loaded=new Promise((r,j)=>{ready=r;fail=j;});
    const session=createViewportAdapters({request:ready,fallback:fail});
    const id=viewportAdapters[0].id;
    const frame={scene,root:mesh,camera,render:()=>renderer.render(scene,camera)};
    const read=y=>{
      const p=new Uint8Array(4);gl.readPixels(100,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);return p[0];
    };
    try{
      session.select(id,{azimuth:0,elevation:30});
      await loaded;
      if(!session.draw(frame))throw Error('First frame failed');
      const positive=[read(10),read(117)],initial={...uploads};
      session.select(id,{azimuth:0,elevation:30,invertY:true});
      session.draw(frame);
      const negative=[read(10),read(117)];
      camera.position.x=.03;
      renderer.setSize(192,128);
      session.select(id,{azimuth:210,elevation:10});
      session.draw(frame);
      const changedView={...uploads};
      roughnessMap.image.data.fill(0);roughnessMap.needsUpdate=true;
      session.draw(frame);
      return {initial,positive,negative,changedView,edit:{...uploads},restored:mesh.material.normalScale.y};
    }finally{
      session.clear();
      for(const item of [map,normalMap,roughnessMap,mesh.material,mesh.geometry,renderer])item.dispose();
    }
  });
  console.log('4K channel upload and normal check',result);
  const {positive:[a,b],negative:[c,d]}=result;
  assert.ok(Math.abs(a-b)>32&&(a-b)*(c-d)<0);
  assert.equal(result.restored,1);
  assert.deepEqual(result.initial,{color:1,normal:1,rough:1,geometry:1});
  assert.deepEqual(result.changedView,result.initial);
  assert.deepEqual(result.edit,{...result.initial,rough:2});
}
