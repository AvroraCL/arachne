// node tests/workspace-appearance-integration.mjs --drawing-transform-m01
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import sharp from 'sharp';

export async function checkDrawingTransform({browser,origin,api,id,evidence,until}){
  const base='/api/projects/'+id,initial=await api(base);
  const asset=initial.paint.layers.find(l=>l.name.includes('丝印与腿号')).mask;
  const documentId='transform8k',layerId='mark',width=8192,height=4608;
  const op=(action,patch)=>({op:'image',documentId,action,...patch});
  const seed=await api(base+'/paint/commands',{revision:initial.revision,operations:[
    op('create',{patch:{name:'8K 变换',width,height,bitDepth:16}}),
    op('addLayer',{layerId,kind:'image',patch:{asset,name:'机身丝印',x:.5,y:.5,scale:.21}})
  ]});
  const mod=process.platform==='darwin'?'Meta':'Control';
  const page=await browser.newPage({viewport:{width:1460,height:940}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.setDefaultTimeout(18000);
  const ed=page.locator('.editor-area[data-editor=image]:visible').first();
  const canvas=ed.getByLabel('图像文档画布',{exact:true});
  const button=name=>ed.getByRole('button',{name,exact:true});
  const stage=ed.locator('.document-image-stage');
  const layer=doc=>doc.paint.imageDocuments[documentId].layers[0];
  const saved=async old=>until(async()=>{const doc=await api(base);return doc.revision>old.revision&&doc;},'变换回执');
  let drafts=0;
  page.on('request',req=>{
    if(req.url().endsWith('/image-live')&&req.postDataJSON().operation?.action==='layoutLayers')drafts++;
  });
  async function ready(doc){
    await ed.locator('.document-image-stage[data-preview-size="4096"][data-preview-revision="'+doc.revision+'"]').waitFor({timeout:45000});
  }
  async function open(){
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=drawing]').click();
    await canvas.waitFor();
    await page.locator('[data-flow="image.select.mark"]').click();
    await canvas.focus();await page.keyboard.press('v');
  }
  async function drag(handle,dx,dy){
    const locator=stage.locator('circle[data-layout-handle='+handle+']');
    await locator.waitFor();
    const box=await locator.boundingBox(),x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.evaluate(()=>{
      const frames=new Set();
      const gl=WebGL2RenderingContext.prototype,draw=gl.drawArrays;
      gl.drawArrays=function(...args){
        if(this.canvas.dataset.preview==='webgl2')frames.add(window.step);
        return draw.apply(this,args);
      };
      window.finishMeasurement=()=>{gl.drawArrays=draw;return frames.size;};
    });
    const before=drafts,t=performance.now(),steps=12;let first;
    for(let i=1;i<=steps;i++){
      await page.evaluate(index=>{window.step=index;},i);
      await page.mouse.move(x+dx*i/steps,y+dy*i/steps);
      if(i===1)first=Math.round(performance.now()-t);
    }
    await page.mouse.up();
    const frames=await page.evaluate(async()=>{await new Promise(requestAnimationFrame);return window.finishMeasurement();});
    return {handle,steps,frames,drafts:drafts-before,first,ms:Math.round(performance.now()-t)};
  }
  async function exported(doc){
    const response=await fetch(origin+base+'/paint/image-export',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:doc.revision,documentId,pngDepth:16})});
    if(!response.ok)throw Error(await response.text());
    const data=Buffer.from(await response.arrayBuffer()),meta=await sharp(data).metadata();
    assert.deepEqual([meta.width,meta.height,meta.depth],[width,height,'ushort']);
    return createHash('sha256').update(data).digest('hex');
  }
  try{
    await open();await ready(seed);await page.keyboard.press(mod+'+t');
    const scale=await drag('se',34,26);
    const rotation=await drag('rotate',57,22);
    await page.screenshot({path:path.join(evidence,'drawing-transform-8k.png')});
    console.log('8K scale/rotate',JSON.stringify([scale,rotation]));
    const controls=ed.locator('.document-layout-options');
    const labels=controls.locator('.workspace-range-value');
    assert.equal(await labels.count(),5);
    assert.deepEqual(await labels.evaluateAll(values=>values.filter(v=>v.scrollWidth>v.clientWidth).map(v=>v.textContent)),[]);
    assert.ok(await controls.evaluate(toolbar=>{
      const strip=toolbar.closest('.document-tool-parameters');
      return strip.scrollWidth<=strip.clientWidth+1;
    }),'normal-width transform controls must expose Apply and Cancel without scrolling');
    await button('应用').click();const transformed=await saved(seed);
    console.log('Saved pose',JSON.stringify([layer(transformed).x,layer(transformed).y,layer(transformed).scale,layer(transformed).rotation]));
    const pose=layer(transformed);
    assert.ok(Math.abs(pose.rotation)>10&&pose.scale>.21);
    for(const axis of [pose.x,pose.y])assert.ok(Math.abs((axis-.5)*2-(pose.scale-.21))<1e-9);
    const hash=await exported(transformed);
    console.log('8K output',hash);
    await open();await ready(transformed);
    assert.equal(await exported(await api(base)),hash);
    await canvas.focus();await page.keyboard.press(mod+'+t');
    await button('参考点 中心').waitFor();
    // A display texel spans two output pixels. Check the actual submitted UVs,
    // not only the more precise value shown on the numeric input.
    await page.evaluate(()=>{
      const gl=WebGL2RenderingContext.prototype,upload=gl.bufferData;
      gl.bufferData=function(target,data,...rest){
        if(this.canvas.dataset.preview==='webgl2'&&data?.length===30){
          window.previewOffset=data[0]-data[2];gl.bufferData=upload;
        }
        return upload.call(this,target,data,...rest);
      };
    });
    await page.keyboard.press('ArrowRight');
    await stage.locator('.document-move-plane canvas[data-preview=webgl2]').waitFor();
    assert.equal(await page.evaluate(()=>window.previewOffset)*width,1);
    await button('应用').click();
    const moved=await saved(transformed);
    const pixels=(layer(moved).x-layer(transformed).x)*width;
    console.log('8K horizontal nudge',pixels);
    assert.equal(pixels,1);
    await ready(moved);await canvas.focus();await page.keyboard.press(mod+'+t');
    await button('参考点 中心').waitFor();
    await page.keyboard.press('ArrowLeft');await button('应用').click();
    const restored=await saved(moved);
    assert.equal(layer(restored).x,layer(transformed).x);
    assert.equal(await exported(restored),hash);
    for(const drag of [scale,rotation]){assert.equal(drag.frames,drag.steps);assert.equal(drag.drafts,0);}
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
}
