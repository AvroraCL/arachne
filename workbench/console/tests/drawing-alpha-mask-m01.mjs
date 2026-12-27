// node tests/workspace-appearance-integration.mjs --drawing-alpha-mask-m01
import path from 'node:path';
import assert from 'node:assert/strict';
import sharp from 'sharp';

export async function checkLargeSelection({browser,origin,api,until,id,evidence}){
  const url='/api/projects/'+id;
  const marks=(await api(url)).paint.layers.find(l=>l.name.includes('丝印与腿号')).mask;
  const documentId='alpha8k',width=8192,height=512,top=(1-height/width)/2;
  const cmd=process.platform==='darwin'?'Meta':'Control',x=777;
  const operation=(action,fields)=>({op:'image',documentId,action,...fields});
  const add=(layerId,kind,patch)=>operation('addLayer',{layerId,kind,patch});
  const post=async(...operations)=>api(url+'/paint/commands',{revision:(await api(url)).revision,operations});
  const write=async options=>{
    const response=await fetch(origin+url+'/paint/image-export',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await api(url)).revision,documentId,...options})});
    if(!response.ok)throw Error(await response.text());
    return Buffer.from(await response.arrayBuffer());
  };
  const samples=async (png,model)=>{
    const image=sharp(png,{ignoreIcc:true});
    assert.equal((await image.metadata()).depth,'ushort');
    const raw=await image.toColourspace(model).raw({depth:'ushort'}).toBuffer();
    return new Uint16Array(raw.buffer,raw.byteOffset,raw.byteLength/2);
  };
  const fill=(layerId,rect,erase=false,opacity=1)=>operation('stroke',{layerId,target:'pixels',
    stroke:{rect,uv:true,color:'#f56322',opacity,erase}});
  // Render a true 1 px line alongside M-01's reduced serials in Arachne.
  const span=height/width;
  await post(operation('create',{patch:{name:'细线校验',width,height,bitDepth:16}}),
    add('ink8','pixel',{name:'丝印',maskEnabled:true,maskBase:0,
      maskRaster:{asset:marks,rect:[top,top,top+span,top+span]}}),
    fill('ink8',[0,top,1,1-top]),
    add('line8','pixel',{name:'细线'}),fill('line8',[x/width,top,(x+4)/width,1-top]),
    fill('line8',[(x+1)/width,top,(x+5)/width,1-top],true),
    fill('line8',[.25,top,.26,1-top],false,.65));
  const bytes=await write({pngDepth:8});
  const alpha=await sharp(bytes).extractChannel('alpha').raw().toBuffer();
  const at=width*height/2+x;
  const probe=a=>Array.from(a.subarray(at-1,at+3));
  console.log('M-01 calibrated alpha',probe(alpha));
  assert.deepEqual(probe(alpha),[0,255,0,0]);
  assert.ok(alpha.filter(v=>v>0).length>height+300);
  const {asset}=await api(url+'/paint/assets',{revision:(await api(url)).revision,name:'丝印样张.png',data:bytes.toString('base64')});
  assert.equal(asset.width,width);
  const shifted=[.125,top+32/width,.875,1-top-64/width];
  await post(add('src8','image',{name:'透明度来源',asset:asset.id}),
    add('soft8','pixel',{name:'原生羽化参考',visible:false,maskEnabled:true,maskBase:0,maskFeather:2,
      maskRaster:{asset:asset.id,channel:'alpha',rect:[0,top,1,1-top]}}),
    add('gray8','pixel',{name:'停用蒙版',visible:false,maskEnabled:false,maskBase:1,
      maskRaster:{asset:asset.id,channel:'gray',rect:shifted}}),add('dst8','pixel',{name:'接收图层'}));
  const page=await browser.newPage({viewport:{width:1570,height:970}});
  const editor=page.locator('.editor-area[data-editor=image]:visible').first();
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png'),animations:'disabled'});
  await page.goto(origin+'/paint.html?project='+id);
  await page.locator('[data-area-mode=drawing]').click({timeout:35000});
  await editor.getByRole('tab',{name:'细线校验'}).click();
  const row=key=>page.locator('[data-image-layer-id='+key+']');
  const target=async()=> (await api(url)).paint.imageDocuments[documentId].layers.find(l=>l.id==='dst8');
  await row('dst8').locator('.document-layer-select').click();
  await row('src8').locator('.document-layer-thumb').click({modifiers:[cmd]});
  const button=page.getByRole('button',{name:'添加蒙版',exact:true});
  await button.click();
  await until(async()=>(await target()).maskEnabled,'高分辨率透明度创建蒙版',12000);
  const mask=async()=>sharp(await write({maskLayerId:'dst8'})).greyscale().raw().toBuffer();
  const gray=await mask();
  let bad=0,max=0;
  for(let i=0;i<alpha.length;i++){
    const delta=Math.abs(alpha[i]-gray[i]);
    if(delta){bad++;max=Math.max(max,delta);}
  }
  console.log('8K selection mask',probe(gray),{bad,max});
  assert.equal(bad,0);
  assert.equal((await target()).maskRaster.asset,asset.id);
  // The workbench sends only the mask, not the owning layer's full type,
  // visibility or blend settings. Zoom must still resolve single-pixel detail.
  const nativeRegion=[x-13,171,37,81];
  const live=await fetch(origin+url+'/paint/image-live',{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:(await api(url)).revision,documentId,inspectMask:'dst8',nativeRegion})});
  if(!live.ok)throw Error(await live.text());
  assert.equal(live.headers.get('X-Paint-Native-Region'),nativeRegion.join(','));
  const pixels=new Uint8Array(await live.arrayBuffer());
  const [left,y0,w,h]=nativeRegion;
  assert.equal(pixels.length,w*h*4);
  assert.ok(pixels.every((v,i)=>v===(i%4===3?255:gray[(y0+Math.floor(i/(w*4)))*width+left+(i>>2)%w])));
  console.log('PASS M-01 native 8K mask zoom matches the exported hairline');
  await shot('mask-alpha-8k');
  await editor.getByLabel('图像文档画布',{exact:true}).focus();
  await page.keyboard.press(cmd+'+z');
  await until(async()=>!(await target()).maskEnabled,'撤销高分辨率透明度蒙版');
  const toolbar=page.getByRole('toolbar',{name:'选区操作栏'});
  const feather=async value=>{
    const control=toolbar.locator('input[aria-label=羽化半径]');
    const wrapper=control.locator('..');
    await wrapper.dblclick({timeout:3000});
    const entry=wrapper.getByLabel('输入数值',{exact:true});
    await entry.fill(String(value),{timeout:3000});
    await entry.press('Enter');
    assert.equal(Number(await control.inputValue()),value);
  };
  await toolbar.getByRole('button',{name:'创建蒙版',exact:true}).waitFor();
  await feather(2);
  await toolbar.getByRole('button',{name:'创建蒙版',exact:true}).click();
  await until(async()=>(await target()).maskEnabled,'从羽化选区创建蒙版');
  const softened=await samples(await write({maskLayerId:'dst8'}),'grey16');
  const reference=await samples(await write({maskLayerId:'soft8'}),'grey16');
  const softDiff=softened.reduce((n,v,i)=>n+(v!==reference[i]),0);
  console.log('M-01 precise feather',{softDiff},probe(softened),probe(reference));
  assert.equal(softDiff,0);
  assert.equal((await target()).maskFeather,2);
  assert.equal((await target()).maskRaster.asset,asset.id);
  await editor.getByLabel('图像文档画布',{exact:true}).focus();
  await page.keyboard.press(cmd+'+z');
  await until(async()=>!(await target()).maskEnabled,'撤销羽化蒙版');
  await feather(0);
  await editor.getByRole('button',{name:'蒙版隐藏',exact:true}).click();
  await until(async()=>(await target()).maskRaster?.inverted,'从工具栏反向创建蒙版');
  const inverse=await mask();
  for(let i=0;i<alpha.length;i++)if(alpha[i]+inverse[i]!==255)assert.fail('反向透明度误差，位置 '+i);
  await editor.getByLabel('图像文档画布',{exact:true}).focus();
  await page.keyboard.press(cmd+'+z');
  await until(async()=>!(await target()).maskEnabled,'撤销隐藏选区蒙版');
  const actions=page.getByRole('toolbar',{name:'选区操作栏'});
  await actions.getByRole('button',{name:'反选',exact:true}).click();
  await actions.getByRole('button',{name:'创建蒙版',exact:true}).click();
  await until(async()=>(await target()).maskEnabled,'反选后创建蒙版');
  const invertedSelection=await mask();
  const differences=invertedSelection.reduce((n,v,i)=>n+(v!==inverse[i]),0);
  console.log('8K explicit inverse',probe(invertedSelection),{differences});
  assert.equal(differences,0);
  await editor.getByLabel('图像文档画布',{exact:true}).focus();
  await page.keyboard.press(cmd+'+z');
  await until(async()=>!(await target()).maskEnabled,'撤销反选结果');
  await row('gray8').locator('.document-layer-mask').click({modifiers:[cmd]});
  await button.click();
  await until(async()=>(await target()).maskEnabled,'从隐藏图层停用的灰度蒙版创建蒙版',12000);
  const shiftedMask=await target();
  assert.equal(shiftedMask.maskBase,1);
  assert.deepEqual(shiftedMask.maskRaster,{asset:asset.id,channel:'gray',rect:shifted});
  const output=await mask(),sourceMask=await sharp(await write({maskLayerId:'gray8'})).greyscale().raw().toBuffer();
  assert.ok(output.equals(sourceMask));
  assert.equal(output[0],255);
  assert.equal(output[at],255);
  assert.equal(output[width*height/2+1200],0);
  const rgba=await sharp(bytes).raw().toBuffer();
  const [r,g,b,a]=rgba.subarray(4*(width*height/2+2080));
  assert.ok(a>0&&a<255);
  const expected=Math.round(((19595*r+38470*g+7471*b+32768)>>16)*a/255);
  assert.equal(output[width*height/2+1024+2080*.75],expected);
  console.log('8K hidden disabled mask, offset, outside white and gray times alpha',{expected});
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  assert.ok((await mask()).equals(output));
  console.log('PASS M-01 full-resolution 8K mask, inverse, undo and reload');
  // The original serials are now rotated, mirrored and anisotropically
  // scaled. Compare the mask to what the renderer actually put on canvas.
  const update=(layerId,patch)=>operation('updateLayer',{layerId,patch});
  await post(operation('removeMask',{layerId:'dst8'}),
    update('ink8',{visible:false}),update('line8',{visible:false}),
    update('src8',{scale:.63,rotation:1.8,stretch:[-1,.78]}));
  const rgba16=await samples(await write({pngDepth:16}),'rgb16');
  const visible=rgba16.filter((_,i)=>i%4===3);
  assert.equal(visible.length,width*height);
  assert.ok(visible.some(v=>v>0&&v%257!==0));
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  await row('dst8').locator('.document-layer-select').click();
  await row('src8').locator('.document-layer-thumb').click({modifiers:[cmd]});
  await button.click();
  await until(async()=>(await target()).maskEnabled,'旋转后创建高精度蒙版',20000);
  const mask16=async()=>samples(await write({maskLayerId:'dst8'}),'grey16');
  const affine=await target(),sampled=await mask16();
  assert.equal(sampled.length,visible.length);
  const delta=sampled.reduce((n,v,i)=>n+(v!==visible[i]),0);
  console.log('M-01 rotated and mirrored 8K alpha',{delta,max:sampled.reduce((m,v,i)=>Math.max(m,Math.abs(v-visible[i])),0)});
  assert.equal(delta,0);
  assert.equal(affine.maskRaster.asset,asset.id);
  assert.equal(affine.maskTransform.length,6);
  await editor.getByLabel('图像文档画布',{exact:true}).focus();
  await page.keyboard.press(cmd+'+z');
  await until(async()=>!(await target()).maskRaster,'撤销旋转后创建的蒙版');
  await actions.getByRole('button',{name:'创建蒙版',exact:true}).click();
  await until(async()=>(await target()).maskTransform,'撤销后从保留的高精度选区创建蒙版');
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  assert.ok((await mask16()).every((v,i)=>v===visible[i]));
  console.log('PASS M-01 transformed 8K native alpha and reload');

  // Move a transformed source across the left edge, with our 1px stripe
  // just outside. Moving its new mask back in must never restore that stripe.
  await post(operation('removeMask',{layerId:'dst8'}),
    update('src8',{x:.18,scale:.68,rotation:1.8,stretch:[1,.78]}));
  const cropped=(await samples(await write({pngDepth:16}),'rgb16')).filter((_,i)=>i%4===3);
  assert.ok(cropped.some(v=>v>0&&v%257!==0));
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  await row('dst8').locator('.document-layer-select').click();
  await row('src8').locator('.document-layer-thumb').click({modifiers:[cmd]});
  const receipt=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/commands'));
  await button.click();
  const response=await receipt;
  if(!response.ok())throw Error(await response.text());
  await until(async()=>(await target()).maskRaster,'越界图层创建 16 位蒙版');
  const clipped=await target();
  const submitted=response.request().postDataJSON();
  const savedRevision=(await api(url)).revision;
  assert.equal(savedRevision,submitted.revision+1);
  assert.equal(submitted.operations.at(-1).action,'captureClippedMask');
  await assert.rejects(api(url+'/paint/commands',submitted),/修订/);
  await assert.rejects(api(url+'/paint/commands',{...submitted,revision:savedRevision,
    operations:[update('src8',{visible:false}),...submitted.operations]}),/单独/);
  assert.equal((await api(url)).revision,savedRevision);
  assert.equal(clipped.maskRaster.channel,'gray');
  assert.notEqual(clipped.maskRaster.asset,asset.id);
  assert.deepEqual(clipped.maskRaster.rect,[0,top,1,1-top]);
  const captured=await mask16();
  const badClip=captured.reduce((n,v,i)=>n+(v!==cropped[i]),0);
  console.log('M-01 clipped 8K alpha mismatches',badClip);
  assert.equal(badClip,0);
  await editor.getByLabel('图像文档画布',{exact:true}).focus();
  await page.keyboard.press(cmd+'+z');
  await until(async()=>!(await target()).maskRaster,'一次撤销越界蒙版');
  await page.keyboard.press(cmd+'+Shift+z');
  await until(async()=>(await target()).maskRaster?.asset===clipped.maskRaster.asset,'重做越界蒙版');
  await post(update('dst8',{maskLinked:false}),operation('transformMask',{layerId:'dst8',
    transform:{pivot:[.5,.5],offset:[.25,0],angle:0,scale:[1,1]}}));
  const moved=await mask16();
  assert.ok(moved.every((v,i)=>v===(i%width<width/4?0:cropped[i-width/4])));
  const doc=(await api(url)).paint.imageDocuments[documentId];
  assert.equal(doc.layers.find(l=>l.id==='src8').asset,asset.id);
  console.log('PASS M-01 move clipped 8K mask without exposing previously hidden image data');

  // A single thin stripe between the centres of two selection-grid samples.
  await post(operation('removeMask',{layerId:'dst8'}),update('src8',{visible:false}),
    update('line8',{visible:true}),fill('line8',[.22,top,.3,1-top],true));
  const isolated=await write({pngDepth:8});
  const stripe=await sharp(isolated).extractChannel('alpha').raw().toBuffer();
  assert.deepEqual(probe(stripe),[0,255,0,0]);
  assert.equal(stripe.filter(v=>v>0).length,height);
  const {asset:one}=await api(url+'/paint/assets',{revision:(await api(url)).revision,
    name:'一像素.png',data:isolated.toString('base64')});
  const placeX=(2100.5-(x+.5-width/2)*.5)/width;
  await post(update('line8',{visible:false}),update('src8',{asset:one.id,visible:true,
    x:placeX,y:.5,scale:.5,rotation:0,stretch:[1,1]}));
  const fine=(await samples(await write({pngDepth:16}),'rgb16')).filter((_,i)=>i%4===3);
  assert.equal(fine[width*height/2+2100],65535);
  assert.equal(fine.filter(v=>v>0).length,height/2);
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  await row('dst8').locator('.document-layer-select').click();
  const sample=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/image-select'));
  await row('src8').locator('.document-layer-thumb').click({modifiers:[cmd]});
  const reply=await (await sample).json();
  console.log('M-01 isolated 8K line',fine.filter(v=>v>0).length,reply.selection?.rect);
  assert.ok(reply.selection?.outline?.path);
  assert.deepEqual(reply.selection.rect,[2100/width,.484375,2102/width,.515625]);
  assert.deepEqual(reply.selection.nativeSize,[1,256]);
  const dimensions=editor.locator('output:visible').filter({hasText:/^1 × 256 px$/});
  await dimensions.waitFor({timeout:5000});
  await button.click();
  await until(async()=>(await target()).maskRaster?.asset===one.id,'从单像素细线创建蒙版');
  assert.ok((await mask16()).every((v,i)=>v===fine[i]));
  const loaded=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/image-select'));
  await row('dst8').locator('.document-layer-mask').click({modifiers:[cmd]});
  const again=await (await loaded).json();
  assert.deepEqual(again.selection,reply.selection);
  await dimensions.waitFor({timeout:5000});
  await shot('mask-alpha-8k-thin');
  console.log('PASS M-01 isolated 8K line selected from layer and mask, exact 16-bit alpha');

  await editor.getByRole('button',{name:'适应选区',exact:true}).click();
  const boardCanvas=editor.getByLabel('图像文档画布',{exact:true});
  const focusedX=()=>boardCanvas.evaluate((canvas,width)=>{
    const board=canvas.getBoundingClientRect(),stage=canvas.closest('.document-image-stage').getBoundingClientRect();
    return (stage.left+stage.width/2-board.left)*width/board.width;
  },width);
  const focused=await focusedX();
  assert.ok(Math.abs(focused-2100.5)<.25,'selection center at '+focused);
  const beforeSave=await api(url),checkpoint=page.waitForResponse(r=>r.request().method()==='POST'&&
    new URL(r.url()).pathname.endsWith('/paint/save-checkpoint'));
  await boardCanvas.focus();
  await page.keyboard.press(cmd+'+s');
  assert.ok((await checkpoint).ok());
  const saved=await api(url);
  assert.equal(saved.revision,beforeSave.revision);
  assert.deepEqual(saved.paint.imageDocuments[documentId],beforeSave.paint.imageDocuments[documentId]);
  await dimensions.waitFor({timeout:5000});
  assert.equal(await focusedX(),focused);
  assert.ok(await boardCanvas.evaluate(canvas=>canvas===document.activeElement));
  const alignRight=async label=>{
    await boardCanvas.focus();
    await page.keyboard.press('v');
    await editor.getByRole('button',{name:'对齐与分布',exact:true}).click();
    await page.getByRole('menuitem',{name:label,exact:true}).hover();
    await page.getByRole('menu',{name:label,exact:true}).getByRole('menuitem',{name:'右对齐',exact:true}).click();
  };
  // The editing proxy occupies two columns but the measured right edge
  // of the mask is at 2101. Align the half-width source and undo the move.
  const sourceX=async()=>(await api(url)).paint.imageDocuments[documentId].layers.find(l=>l.id==='src8').x;
  await row('src8').locator('.document-layer-select').click();
  await alignRight('对齐选区');
  await until(async()=>(await sourceX())!==placeX,'对齐单像素选区');
  const alignedRight=((await sourceX())+.25)*width;
  assert.equal(alignedRight,2101);
  await editor.getByLabel('图像文档画布',{exact:true}).focus();
  await page.keyboard.press(cmd+'+z');
  await until(async()=>(await sourceX())===placeX,'撤销单像素选区对齐');
  await editor.getByLabel('图像文档画布',{exact:true}).focus();
  await page.keyboard.press(cmd+'+0');
  await page.keyboard.press('m');
  console.log('PASS M-01 native selection zoom, alignment and undo',{focused,alignedRight});

  // A broad neighbour is visible at the ordinary grid centres. The fine
  // stripe still needs its own contour and its contribution to the bounds.
  await post(operation('removeMask',{layerId:'dst8'}),update('src8',{visible:false}),
    update('line8',{visible:true}),fill('line8',[.25,top,.26,1-top],false,.65));
  const mixed=await write({pngDepth:8});
  const {asset:pair}=await api(url+'/paint/assets',{revision:(await api(url)).revision,
    name:'粗细线.png',data:mixed.toString('base64')});
  await post(update('line8',{visible:false}),update('src8',{asset:pair.id,visible:true}));
  const both=(await samples(await write({pngDepth:16}),'rgb16')).filter((_,i)=>i%4===3);
  const scan=both.subarray(width*height/2,width*height/2+width);
  const bounds=[scan.findIndex(v=>v>0),scan.findLastIndex(v=>v>0)+1];
  assert.equal(bounds[0],2100);
  assert.ok(bounds[1]>2700);
  const expectedSize=[bounds[1]-bounds[0],height/2];
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  await row('dst8').locator('.document-layer-select').click();
  const select=async (key,mask=false,extra=[])=>{
    const result=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/image-select'));
    await row(key).locator(mask?'.document-layer-mask':'.document-layer-thumb').click({modifiers:[cmd,...extra]});
    const response=await result;
    if(!response.ok())throw Error(await response.text());
    await editor.getByText('正在计算选区…',{exact:true}).waitFor({state:'hidden'});
    return (await response.json()).selection;
  };
  const pairSelection=await select('src8');
  console.log('M-01 mixed 8K lines',{bounds,editingLeft:pairSelection.rect[0]*width,
    thinContour:pairSelection.outline.path.includes('M131 248V264')});
  assert.equal(pairSelection.rect[0]*width,2100);
  assert.ok(pairSelection.outline.path.includes('M131 248V264'));
  assert.deepEqual(pairSelection.nativeSize,expectedSize);
  await button.click();
  await until(async()=>(await target()).maskRaster?.asset===pair.id,'从粗细两条线创建蒙版');
  assert.ok((await mask16()).every((v,i)=>v===both[i]));
  assert.deepEqual(await select('dst8',true),pairSelection);
  await shot('mask-alpha-8k-mixed');
  console.log('PASS M-01 mixed 8K hairlines with the exact native alpha and width',expectedSize);

  const invert=async()=>{
    const result=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/image-select'));
    await actions.getByRole('button',{name:'反选',exact:true}).click();
    await result;
    await editor.getByText('正在计算选区…',{exact:true}).waitFor({state:'hidden'});
    return editor.locator('[data-pixel-outline]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('d')));
  };
  const inversePaths=await invert();
  assert.ok(inversePaths.some(p=>p.includes('M131 248V264')&&p.includes('M0 240H512')));
  const directPaths=await invert();
  assert.ok(directPaths.includes(pairSelection.outline.path));
  await editor.getByText(expectedSize.join(' × ')+' px',{exact:true}).waitFor({timeout:5000});
  await shot('mask-alpha-8k-reinverted');
  console.log('PASS M-01 inverse and restored native dimensions',expectedSize);

  // Put the inverse back on the source layer, then reload its real mask
  // rather than the transient selection. This also checks mask/full-image
  // independence when the original placement changes.
  await row('src8').locator('.document-layer-select').click();
  await select('dst8',true);
  await invert();
  await actions.getByRole('button',{name:'创建蒙版',exact:true}).click();
  const updated=async()=> (await api(url)).paint.imageDocuments[documentId].layers.find(l=>l.id==='src8');
  await until(async()=>(await updated()).maskRaster?.inverted,'给来源图层添加反向蒙版');
  const reverse=await samples(await write({maskLayerId:'src8'}),'grey16');
  assert.ok(reverse.every((v,i)=>v+both[i]===65535));
  await post(update('src8',{maskLinked:false}),update('src8',{x:placeX+128/width}));
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  const position=await select('src8');
  console.log('M-01 updated 8K source',position.rect[0]*width,position.nativeSize);
  assert.equal(position.rect[0]*width,2228);
  assert.ok((await mask16()).every((v,i)=>v===both[i]));
  const restored=await select('src8',true);
  console.log('M-01 inverted 8K mask after reload',restored.outline.path.slice(0,200));
  assert.ok(restored.outline.path.includes('M131 248V264'));
  assert.ok((await samples(await write({maskLayerId:'src8'}),'grey16')).every((v,i)=>v===reverse[i]));
  await shot('mask-alpha-8k-inverse-reload');
  console.log('PASS M-01 reloaded inverted mask, original layer moved independently');

  await post(operation('removeMask',{layerId:'dst8'}));
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  await row('dst8').locator('.document-layer-select').click();
  await select('src8');
  const moveLine=async key=>{
    const pending=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/image-select'),{timeout:5000});
    await editor.getByLabel('图像文档画布',{exact:true}).focus();
    await page.keyboard.press(key);
    const result=await pending;
    await editor.getByText('正在计算选区…',{exact:true}).waitFor({state:'hidden'});
    if(!result.ok())throw Error(await result.text());
    return {input:result.request().postDataJSON(),selection:(await result.json()).selection};
  };
  const right=await moveLine('ArrowRight');
  assert.deepEqual(right.selection.nativeSize,expectedSize);
  const {input}=right;
  const absent={...input.nativeMask.maskRaster,asset:'f'.repeat(64)};
  await assert.rejects(api(url+'/paint/image-select',{...input,nativeMask:{maskRaster:absent}}),/来源无效/);
  await assert.rejects(api(url+'/paint/image-select',{...input,nativeMask:{...input.nativeMask,opacity:.7}}),/不支持/);
  assert.equal((await api(url)).revision,input.revision);
  await moveLine('Shift+ArrowUp');
  await moveLine('Shift+ArrowDown');
  const back=await moveLine('ArrowLeft');
  assert.deepEqual(back.selection,position);
  const final=await moveLine('ArrowRight');
  assert.deepEqual(final.selection,right.selection);
  // Drag the broad area by an odd number of native pixels. Returning
  // along the same path must preserve the fine line as well.
  const canvas=await editor.getByLabel('图像文档画布',{exact:true}).boundingBox();
  const dx=Array.from({length:40},(_,n)=>n+10).find(n=>{
    const pixels=n*width/canvas.width;
    return Math.round(pixels)%2===1&&Math.abs(Math.round(pixels)-pixels)<.2;
  });
  assert.ok(dx);
  const start=Math.round(canvas.x+(bounds[1]+129-20)*canvas.width/width);
  const drag=async (from,to)=>{
    const pending=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/image-select'),{timeout:5000});
    const y=Math.round(canvas.y+canvas.height/2);
    await page.mouse.move(from,y);
    await page.mouse.down();
    await page.mouse.move(to,y,{steps:4});
    await page.mouse.up();
    const result=await pending;
    if(!result.ok())throw Error(await result.text());
    await editor.getByText('正在计算选区…',{exact:true}).waitFor({state:'hidden'});
    return {input:result.request().postDataJSON(),selection:(await result.json()).selection};
  };
  const movedByMouse=await drag(start,start+dx);
  const expectedDrag=Math.round(dx*width/canvas.width);
  const actualDrag=(movedByMouse.input.nativeMask.maskRaster.rect[0]-final.input.nativeMask.maskRaster.rect[0])*width;
  assert.equal(actualDrag,expectedDrag);
  console.log('M-01 drag by native pixels',{expectedDrag,actualDrag,size:movedByMouse.selection.nativeSize});
  assert.deepEqual(movedByMouse.selection.nativeSize,expectedSize);
  assert.deepEqual((await drag(start+dx,start)).selection,right.selection);
  await button.click();
  await until(async()=>(await target()).maskEnabled,'创建微移蒙版');
  const nudged=await mask16();
  console.log('M-01 ArrowRight mask',Array.from(nudged.subarray(width*height/2+2226,width*height/2+2233)));
  assert.ok(nudged.every((v,i)=>v===(i%width<129?0:both[i-129])));
  console.log('PASS M-01 8K one-pixel nudge, reverse, reapply and exact native mask');

  // Persisted brush coverage uses the 4K grid. A tiled 8K export must
  // neither read beyond that PNG nor sample only its top-left quarter.
  await post(update('src8',{visible:false}),operation('removeMask',{layerId:'dst8'}));
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  await row('dst8').locator('.document-layer-select').click();
  await select('src8');
  const fillReply=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/commands'));
  await actions.getByRole('button',{name:'填充',exact:true}).click();
  const reply6=await fillReply;
  if(!reply6.ok())throw Error(await reply6.text());
  const out=(await samples(await write({pngDepth:16}),'rgb16')).filter((_,i)=>i%4===3);
  const k=width*height/2+2228;
  assert.ok(out[k]>0&&out[k-2]===0&&out[k+2]===0);
  assert.equal(out[width*height/2+bounds[1]+128-20],both[width*height/2+bounds[1]-20]);
  assert.ok(out.subarray(0,width*height/4).every(v=>v===0));
  console.log('PASS M-01 tiled foreground fill export',Array.from(out.subarray(k-2,k+4)));

  const undo=async()=>{
    await editor.getByLabel('图像文档画布',{exact:true}).focus();
    await page.keyboard.press(cmd+'+z');
  };
  await undo();
  await until(async()=>!(await target()).strokes?.length,'撤销普通填充');
  const exact=async()=>{
    await editor.getByLabel('图像文档画布',{exact:true}).focus();
    await page.keyboard.press('m');
    await editor.locator('.document-selection-library>summary',{hasText:'修改选区'}).click();
    const precise=editor.getByRole('button',{name:'新建精确填充层',exact:true});
    await precise.waitFor({timeout:4000});
    await shot('mask-alpha-8k-exact-fill');
    const pending=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/commands'),{timeout:6000});
    await precise.click();
    const response=await pending;
    if(!response.ok())throw Error(await response.text());
    const {operations,revision}=response.request().postDataJSON();
    const board=await api(url);
    assert.equal(board.revision,revision+1);
    const shape=board.paint.imageDocuments[documentId].layers.find(l=>l.id===operations[0].layerId);
    assert.equal(shape.kind,'shape');
    assert.ok(shape.maskEnabled);
    return shape;
  };
  await select('src8');
  const prior=await target();
  const solid=await exact();
  assert.deepEqual(await target(),prior);
  assert.equal(solid.maskRaster.asset,pair.id);
  const exactOutput=(await samples(await write({pngDepth:16}),'rgb16')).filter((_,i)=>i%4===3);
  const diff=exactOutput.reduce((n,v,i)=>n+(v!==(i%width<128?0:both[i-128])),0);
  console.log('M-01 exact foreground fill',Array.from(exactOutput.subarray(k-2,k+4)),{diff});
  assert.equal(diff,0);
  await undo();
  await until(async()=>!(await api(url)).paint.imageDocuments[documentId].layers.some(l=>l.id===solid.id),'一次撤销精确填充');
  assert.deepEqual(await target(),prior);
  console.log('PASS M-01 exact fill layer and undo');

  await post(update('src8',{asset:asset.id,x:.18,scale:.68,rotation:1.8,stretch:[1,.78]}));
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  await row('dst8').locator('.document-layer-select').click();
  await select('src8');
  const croppedFill=await exact();
  assert.equal(croppedFill.maskRaster.channel,'gray');
  const applied=(await samples(await write({pngDepth:16}),'rgb16')).filter((_,i)=>i%4===3);
  assert.ok(applied.every((v,i)=>v===cropped[i]));
  await undo();
  await until(async()=>!(await api(url)).paint.imageDocuments[documentId].layers.some(l=>l.id===croppedFill.id),'撤销裁切精确填充层');
  console.log('PASS M-01 exact 16-bit fill from clipped artwork');

  // Both 1px lines occupy a single editing cell but distinct native pixels.
  await post(update('src8',{asset:pair.id,x:placeX,y:.5,scale:.5,rotation:0,stretch:[1,1]}),
    add('twin8','image',{name:'右移一像素',asset:pair.id,x:placeX+1/width,y:.5,scale:.5,visible:false}));
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  await row('dst8').locator('.document-layer-select').click();
  await select('src8');
  const combine=page.waitForRequest(r=>new URL(r.url()).pathname.endsWith('/paint/image-select'));
  const joined=await select('twin8',false,['Shift']);
  const joinInput=(await combine).postDataJSON();
  const invalid=structuredClone(joinInput);
  invalid.nativeStack[1].mask.maskRaster.asset='f'.repeat(64);
  await assert.rejects(api(url+'/paint/image-select',invalid),/来源无效/);
  invalid.nativeStack=structuredClone(joinInput.nativeStack);
  invalid.nativeStack[0].mask.opacity=.5;
  await assert.rejects(api(url+'/paint/image-select',invalid),/不支持/);
  assert.equal((await api(url)).revision,joinInput.revision);
  assert.deepEqual(joined.nativeSize,[expectedSize[0]+1,expectedSize[1]]);
  await shot('mask-alpha-8k-joined');
  await actions.getByRole('button',{name:'创建蒙版',exact:true}).click();
  await until(async()=>(await target()).maskEnabled,'合并选区创建蒙版');
  const joinedMask=await mask16();
  const joinDiff=joinedMask.reduce((n,v,i)=>n+(v!==Math.max(both[i],i%width?both[i-1]:0)),0);
  const px=width*height/2+2100;
  console.log('M-01 native union',joined?.nativeSize,Array.from(joinedMask.subarray(px-1,px+3)),{joinDiff});
  assert.equal(joinDiff,0);

  assert.equal((await api(url)).revision,joinInput.revision+1);
  await undo();
  await until(async()=>!(await target()).maskEnabled,'撤销合并选区蒙版');
  const offset=i=>i%width?both[i-1]:0;
  const checkCombined=async(modifiers,expected,tag)=>{
    await row('dst8').locator('.document-layer-select').click();
    await select('src8');
    await select('twin8',false,modifiers);
    await actions.getByRole('button',{name:'创建蒙版',exact:true}).click();
    await until(async()=>(await target()).maskEnabled,'创建选区蒙版 '+tag);
    const actual=await mask16();
    assert.ok(actual.every((v,i)=>v===expected(both[i],offset(i))),tag);
    await undo();
    await until(async()=>!(await target()).maskEnabled,'撤销蒙版 '+tag);
  };
  await checkCombined(['Alt'],(a,b)=>Math.min(a,65535-b),'减去');
  await checkCombined(['Shift','Alt'],Math.min,'交集');
  await row('dst8').locator('.document-layer-select').click();
  await select('src8');
  await select('twin8',false,['Shift']);
  await invert();
  await select('src8',false,['Shift','Alt']);
  const comboFill=await exact();
  const combined=(await samples(await write({pngDepth:16}),'rgb16')).filter((_,i)=>i%4===3);
  assert.ok(combined.some(v=>v>0));
  assert.ok(combined.every((v,i)=>v===Math.min(65535-Math.max(both[i],offset(i)),both[i])));
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  assert.ok((await samples(await write({maskLayerId:comboFill.id}),'grey16')).every((v,i)=>v===combined[i]));
  console.log('PASS M-01 8K native add, subtract, intersect, chained inverse fill, undo and reload');

  // Force the bounded spill path with a tall frame. Mix a 16-bit mask
  // containing fractional edge values with a shifted image's alpha.
  const spill='largeStack',tall=1536;
  await post(...[operation('create',{patch:{name:'跨块合并',width,height:tall,bitDepth:16}}),
    add('stackBase','pixel',{name:'原蒙版',maskEnabled:true,maskBase:0,maskRaster:croppedFill.maskRaster}),
    add('stackLine','image',{name:'细线',asset:pair.id,x:placeX,y:.5,scale:.5,visible:false}),
    add('stackTarget','pixel',{name:'合成蒙版'})].map(o=>({...o,documentId:spill})));
  await page.reload();
  await editor.getByRole('tab',{name:'跨块合并'}).click();
  await row('stackTarget').locator('.document-layer-select').click();
  await select('stackBase',true);
  await select('stackLine',false,['Shift']);
  const save=page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/paint/commands'));
  await actions.getByRole('button',{name:'创建蒙版',exact:true}).click();
  const responseStack=await save;
  if(!responseStack.ok())throw Error(await responseStack.text());
  const across=await samples(await write({documentId:spill,maskLayerId:'stackTarget'}),'grey16');
  const padding=(tall-height)*width/2;
  assert.ok(across.subarray(0,padding).every(v=>v===0)&&across.subarray(padding+both.length).every(v=>v===0));
  assert.ok(cropped.every((v,i)=>across[padding+i]===Math.max(v,both[i])));
  console.log('PASS M-01 streamed 8K 16-bit mask/alpha union on a 24 MiB plane');

  await post(add('clip8','image',{name:'局部可见',asset:asset.id,x:.18,scale:.68,rotation:1.8,stretch:[1,.78],visible:false}));
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  await row('dst8').locator('.document-layer-select').click();
  await select('src8');
  const initial=await select('twin8',false,['Shift']);
  const nudge=await moveLine('ArrowRight');
  assert.deepEqual(nudge.input.nativeStack.at(-1).offset,[1,0]);
  const malformed=structuredClone(nudge.input);
  malformed.nativeStack.at(-1).offset=[.5,0];
  await assert.rejects(api(url+'/paint/image-select',malformed),/偏移量/);
  await moveLine('Shift+ArrowUp');
  await moveLine('Shift+ArrowDown');
  assert.deepEqual((await moveLine('ArrowLeft')).selection,initial);
  assert.deepEqual((await moveLine('ArrowRight')).selection,nudge.selection);
  await actions.getByRole('button',{name:'创建蒙版',exact:true}).click();
  await until(async()=>(await target()).maskEnabled,'移动组合选区创建蒙版');
  const movedJoin=await mask16();
  const movedDiff=movedJoin.reduce((n,v,i)=>n+(v!==(i%width?joinedMask[i-1]:0)),0);
  console.log('M-01 moved native union',Array.from(movedJoin.subarray(px-1,px+5)),{movedDiff});
  await undo();
  await until(async()=>!(await target()).maskEnabled,'撤销平移组合选区蒙版');
  await row('dst8').locator('.document-layer-select').click();
  const clippedStart=await select('clip8');
  const shiftedClip=await moveLine('ArrowRight');
  assert.deepEqual(shiftedClip.input.nativeStack[0].offset,[1,0]);
  const restoredClip=await moveLine('ArrowLeft');
  assert.deepEqual(restoredClip.selection.nativeOrigin,clippedStart.nativeOrigin);
  assert.deepEqual(restoredClip.selection.nativeSize,clippedStart.nativeSize);
  assert.deepEqual((await moveLine('ArrowRight')).selection,shiftedClip.selection);
  await actions.getByRole('button',{name:'创建蒙版',exact:true}).click();
  await until(async()=>(await target()).maskEnabled,'移动已裁选区创建蒙版');
  const shiftedCrop=await mask16();
  const croppedDiff=shiftedCrop.reduce((n,v,i)=>n+(v!==(i%width?cropped[i-1]:0)),0);
  console.log('M-01 moved clipped pixels',{croppedDiff});
  assert.equal(movedDiff+croppedDiff,0);
  await undo();
  await until(async()=>!(await target()).maskEnabled,'撤销已裁切选区的平移蒙版');
  await row('dst8').locator('.document-layer-select').click();
  await select('src8');
  await select('twin8',false,['Shift']);
  await moveLine('ArrowLeft');
  await select('src8',false,['Alt']);
  await moveLine('ArrowDown');
  await actions.getByRole('button',{name:'创建蒙版',exact:true}).click();
  await until(async()=>(await target()).maskEnabled,'组合后平移再排除');
  const compositeMove=await mask16();
  assert.ok(compositeMove.every((v,i)=>{
    const j=i-width;
    return v===(j<0||j%width===width-1?0:Math.min(joinedMask[j+1],65535-both[j]));
  }));
  console.log('PASS M-01 shifted clipped and compound masks stay lossless across repeated moves and further edits');

  await post(...['left8','right8'].map((key,i)=>add(key,'image',{name:key,asset:pair.id,
    x:.375+i*.25,y:.5,scale:.25})));
  await page.reload();
  await editor.getByRole('tab',{name:'细线校验'}).click();
  const pairX=async()=>(await api(url)).paint.imageDocuments[documentId].layers.slice(-2).map(l=>l.x*width);
  const originalPair=await pairX();
  for(const reversed of [false,true]){
    await row('left8').locator('.document-layer-select').click();
    await row('right8').locator('.document-layer-select').click({modifiers:['Shift']});
    await select('src8');
    if(reversed)await invert();
    await alignRight('整体对齐选区');
    await until(async()=>(await pairX())[1]!==originalPair[1],'多选对齐');
    const [a,b]=await pairX();
    assert.equal(b-a,originalPair[1]-originalPair[0]);
    assert.equal(b+width/8,reversed?width:bounds[1]);
    await undo();
    await until(async()=>(await pairX())[1]===originalPair[1],'撤销多选对齐');
    assert.deepEqual(await pairX(),originalPair);
  }
  console.log('PASS M-01 multiple layers keep their spacing across direct and inverse selection alignment');
}
