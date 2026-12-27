// node tests/workspace-appearance-integration.mjs --viewport-proof-m01
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import sharp from 'sharp';
import {makePackage} from '../extension-package.mjs';

export async function checkViewportProof({browser,origin,api,id,evidence}){
  const page=await browser.newPage({viewport:{width:1472,height:920}});
  page.setDefaultTimeout(18000);
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.log(e.message);});
  const before=await api('/api/projects/'+id);
  await page.addInitScript(()=>window===window.top&&localStorage.setItem('arachne-viewport-sampling-v1',
    JSON.stringify({maxSamples:2,denoise:false,adaptive:false})));
  const shot=name=>path.join(evidence,'proof-'+name+'.png');
  try{
    const preset=await installPreset(origin);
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
    await settings();
    await pop.getByRole('checkbox',{name:'左右对照'}).check();
    const divider=view.getByRole('slider',{name:'材质对照分隔线'});
    await divider.waitFor();
    const divided=await sample('split');
    const compare=(split,image,base=first,proof=rotated)=>{
      let sum=0,count=0;
      for(let i=0;i<image.length;i++){
        const x=Math.floor(i/3)%360;
        if(Math.abs(x-split)<8)continue;
        sum+=Math.abs(image[i]-(x<split?base:proof)[i]);count++;
      }
      console.log('M-01 split residual',split,sum/count);
      assert.ok(sum/count<.7);
    };
    compare(180,divided);
    const rect=await canvas.boundingBox();
    await divider.hover();
    await view.screenshot({path:shot('divider')});
    await page.mouse.down();
    await page.mouse.move(rect.x+rect.width*.3,rect.y+rect.height*.5,{steps:5});
    await page.mouse.up();
    assert.equal(await divider.getAttribute('aria-valuenow'),'30');
    compare(108,await sample('moved'));
    await divider.press('Shift+ArrowRight');
    assert.equal(await divider.getAttribute('aria-valuenow'),'40');
    await divider.dblclick();
    assert.equal(await divider.getAttribute('aria-valuenow'),'50');
    await settings();
    await pop.getByRole('checkbox',{name:'左侧使用路径追踪'}).check();
    await toggle.click();
    const ready=view.locator('xpath=self::*[@data-render-phase="ready"]');
    await ready.waitFor({timeout:90000});
    const tracedProof=await sample('traced-proof');
    assert.notEqual(await view.getAttribute('data-trace-reference'),null);
    await settings();
    await angle.fill('38');
    const relit=await sample('relit');
    assert.equal(await view.getAttribute('data-render-samples'),'2');
    await page.getByRole('button',{name:'暂停路径追踪',exact:true}).click();
    await view.locator('xpath=self::*[@data-render-phase="paused"]').waitFor();
    const paused=await sample('paused');
    assert.equal(await view.getAttribute('data-trace-reference'),null);
    compare(180,paused,first,lit);
    await page.getByRole('button',{name:'继续路径追踪',exact:true}).click();
    await ready.waitFor({timeout:90000});
    assert.notEqual(await view.getAttribute('data-trace-reference'),null);
    await choose('路径追踪');
    await ready.waitFor({timeout:90000});
    const traced=await sample('traced');
    compare(180,tracedProof,traced);
    compare(180,relit,traced,lit);
    assert.equal(await view.getAttribute('data-trace-reference'),null);
    await choose('实时材质');
    assert.equal(await divider.count(),0);
    const after=await sample('returned');
    const diff=(a,b)=>a.reduce((n,v,i)=>n+Math.abs(v-b[i]),0)/a.length;
    console.log('M-01 preview deltas',diff(lit,first),diff(lit,rotated),diff(after,first));
    assert.ok(diff(lit,rotated)>1);
    assert.ok(diff(first,after)<.7);
    assert.equal(await view.getAttribute('data-preview-backend'),null);
    await settings();
    const entry=pop.getByRole('button',{name:'低角度验漆'});
    await entry.click();
    const dialog=page.locator('dialog.extension-dialog[open]');
    const panel=dialog.frameLocator('iframe');
    const left=panel.getByRole('button',{name:'左侧掠光'});
    await left.waitFor();
    assert.match(await panel.locator('#note').textContent(),/8 \/ 8/);
    await dialog.screenshot({path:shot('plugin')});
    await left.click();
    await dialog.waitFor({state:'hidden'});
    await page.locator('[data-preview-backend="arachne.paint-proof"]:visible').first().waitFor();
    await settings();
    assert.equal(await angle.inputValue(),'270');
    assert.equal(await pop.locator('input[aria-label="太阳高度"]').inputValue(),'12');
    await page.evaluate(async plugin=>{
      const {toggleAep}=await import('/extension-center.mjs');
      await toggleAep(plugin,'disable');
    },preset);
    await entry.waitFor({state:'hidden'});
    assert.equal(await view.getAttribute('data-preview-backend'),null);
    assert.equal(await view.getAttribute('data-shading'),'material');
    console.log('PASS M-01 AEP catalog, isolated lighting preset, disable and restore');
    await verifyUploads(page);
    assert.equal((await api('/api/projects/'+id)).revision,before.revision);
    assert.deepEqual(errors,[]);
  }catch(error){
    await page.screenshot({path:shot('failure')}).catch(()=>{});
    throw error;
  }finally{await page.close();}
}

async function installPreset(origin){
  async function extensions(input){
    const res=await fetch(origin+'/api/extensions',{method:'POST',headers:{
      Origin:origin,'Content-Type':'application/json','X-Arachne-Panel':'extensions'},body:JSON.stringify(input)});
    const body=await res.json();
    assert.ok(res.ok,JSON.stringify(body));
    return body;
  }
  const folder=path.resolve(import.meta.dirname,'../../../examples/plugins/grazing');
  const m=JSON.parse(await readFile(path.join(folder,'manifest.json')));
  await extensions({action:'install',package:await makePackage(m,folder,[m.panel])});
  const {pending}=await extensions({action:'inspect',id:m.id});
  await extensions({action:'approve',id:m.id,token:pending.token});
  const installed=await extensions({action:'inspect',id:m.id});
  return {native_id:m.id,hash:installed.digest};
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
