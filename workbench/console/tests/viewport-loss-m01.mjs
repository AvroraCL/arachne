// node tests/workspace-appearance-integration.mjs --viewport-loss-m01
import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';

export async function checkViewportLoss({browser,origin,api,id,evidence}){
  const page=await browser.newPage({viewport:{width:1300,height:850}});
  page.setDefaultTimeout(18000);
  const before=await api('/api/projects/'+id);
  await page.addInitScript(()=>localStorage.setItem('arachne-viewport-sampling-v1',
    JSON.stringify({maxSamples:2,denoise:false,adaptive:false})));
  const errors=[];
  page.on('pageerror',e=>{errors.push(e.message);console.log(e.message);});
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=material]:enabled').first().click();
    const view=page.locator('.editor-viewport[data-state=ready]:visible').first();
    await view.waitFor({timeout:60000});
    const canvas=view.locator(':scope > canvas').first();
    const sample=async name=>{
      const bytes=await canvas.screenshot({path:path.join(evidence,'loss-'+name+'.png')});
      return sharp(bytes).resize(360,216,{fit:'fill'}).removeAlpha().raw().toBuffer();
    };
    await page.locator('[data-flow="viewport.shading.material"]:visible').first().click();
    await page.mouse.move(2,2);
    const first=await sample('base');
    await page.locator('summary[aria-label="着色设置"]:visible').first().click();
    await page.getByRole('button',{name:'预览后端'}).first().click();
    await page.getByRole('option',{name:'漆面校对',exact:true}).click();
    await page.locator('summary[aria-label="着色设置"]:visible').first().click();
    await page.locator('[data-preview-backend="arachne.paint-proof"]:visible').first().waitFor();
    const cycle=()=>canvas.evaluate(async el=>{
      const gl=el.getContext('webgl2');
      const loss=gl.getExtension('WEBGL_lose_context');
      if(!loss)throw Error('Requires WEBGL_lose_context');
      const event=name=>new Promise((resolve,reject)=>{
        const timeout=setTimeout(()=>reject(Error('No '+name)),15000);
        el.addEventListener(name,e=>{clearTimeout(timeout);resolve(e);},{once:true});
      });
      const lost=event('webglcontextlost');
      loss.loseContext();
      if(!(await lost).defaultPrevented)throw Error('context cannot be restored');
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const restored=event('webglcontextrestored');
      loss.restoreContext();
      await restored;
      const n=el.dataset.frames;
      for(let i=0;i<16&&el.dataset.frames===n;i++)await new Promise(requestAnimationFrame);
      return [n,el.dataset.frames];
    });
    const frames=await cycle();
    const result=await sample('restored');
    const delta=result.reduce((sum,v,i)=>sum+Math.abs(v-first[i]),0)/first.length;
    console.log('M-01 restored frames',frames,'pixel delta',delta);
    assert.deepEqual(errors,[]);
    assert.notEqual(frames[0],frames[1]);
    assert.ok(delta<.7);
    assert.equal(await view.getAttribute('data-preview-backend'),null);
    assert.equal(await view.getAttribute('data-shading'),'material');
    await page.setViewportSize({width:960,height:670});
    await page.locator('[data-flow="viewport.shading.path-traced"]:visible').first().click();
    const done=view.locator('xpath=self::*[@data-render-phase="ready"]');
    await done.waitFor({timeout:90000});
    assert.equal(await view.getAttribute('data-render-samples'),'2');
    const traced=await sample('traced');
    const retraced=await cycle();
    await done.waitFor({timeout:90000});
    const recovered=await sample('retraced');
    const traceDelta=recovered.reduce((sum,v,i)=>sum+Math.abs(v-traced[i]),0)/traced.length;
    console.log('M-01 retraced frames',retraced,'pixel delta',traceDelta);
    assert.notEqual(retraced[0],retraced[1]);
    assert.ok(traceDelta<2);
    assert.equal(await view.getAttribute('data-render-samples'),'2');
    assert.deepEqual(errors,[]);
    assert.equal((await api('/api/projects/'+id)).revision,before.revision);
  }finally{await page.close();}
}
