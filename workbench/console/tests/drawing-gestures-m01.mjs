// node tests/workspace-appearance-integration.mjs --drawing-gestures-m01
import assert from 'node:assert/strict';
import path from 'node:path';


export async function checkDrawingGestures({browser,origin,api,id,evidence,data,until}){
  const route='/api/projects/'+id,original=await api(route);
  const op=(action,args)=>({op:'image',action,documentId:'doc',...args});
  await api(route+'/paint/commands',{revision:original.revision,operations:[
    op('create',{patch:{width:4096,height:4096}}),
    ...['bottom','top'].flatMap((layerId,i)=>[
      op('addLayer',{layerId,kind:'pixel',patch:{name:i?'上层':'下层'}}),
      op('stroke',{layerId,target:'pixels',stroke:{uv:true,rect:[.25,.25,.6,.6],opacity:1,color:i?'#2277dd':'#000000',erase:false}})
    ])
  ]});
  const page=await browser.newPage({viewport:{width:1440,height:940}}),errors=[];
  page.setDefaultTimeout(8500);page.on('pageerror',e=>errors.push(e.message));
  const mod=process.platform==='darwin'?'Meta':'Control';
  const ed=page.locator('.editor-area[data-editor=image]:visible').first(),cv=ed.getByLabel('图像文档画布',{exact:true});
  const ctl=n=>ed.getByRole('button',{name:n,exact:true});
  const key=k=>page.keyboard.press(k);
  const bar=ed.locator('.document-tool-options');
  const hints=()=>ed.locator('.document-status-bar .editor-shortcut-item:visible').allTextContents();
  const shot=name=>page.screenshot({path:path.join(evidence,name+'.png')});
  const pick=async(label,value)=>{
    await ed.getByRole('button',{name:label,exact:true}).click();
    await page.getByRole('option',{name:value,exact:true}).click();
  };
  try{
    await page.goto(origin+'/paint.html?project='+id);
    await page.locator('[data-area-mode=drawing]').click({timeout:35000});
    await cv.waitFor();
    await page.locator('[data-flow="image.select.bottom"]').click();
    await cv.focus();await key('b');await key('5');await key('Shift+3');
    const params=()=>bar.innerText().then(s=>s.replace(/\s+/g,' '));
    assert.match(await params(),/不透明度 50%.*流量 30%/);
    await page.keyboard.down('e');await page.waitForTimeout(370);
    assert.match(await params(),/橡皮擦/);await page.keyboard.up('e');
    assert.match(await params(),/画笔.*不透明度 50%/);
    await cv.click({button:'right'});
    const panel=page.getByRole('dialog',{name:'快捷笔刷'});
    assert.match(await panel.innerText(),/流量[\s\S]*间距[\s\S]*平滑/);
    await shot('drawing-palette');await key('Escape');
    await cv.focus();
    const box=await cv.boundingBox(),x=box.x+box.width*.4,y=box.y+box.height*.4;
    await page.keyboard.down('z');
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+160,y,{steps:6});await page.mouse.up();
    await page.waitForTimeout(340);await page.keyboard.up('z');
    const zoom=await cv.boundingBox();
    assert.ok(Math.abs(zoom.width/box.width-2)<.02&&Math.abs(zoom.x+.4*zoom.width-x)<2);
    assert.match(await params(),/画笔/);
    console.log('PASS numeric opacity/flow, temporary tools, pointer zoom and palette');
    const revision=(await api(route)).revision;
    const wheel=async(deltaY,deltaMode)=>cv.evaluate((c,event)=>c.dispatchEvent(new WheelEvent('wheel',
      {bubbles:true,cancelable:true,...event})),{deltaY,deltaMode,clientX:x+65,clientY:y-39});
    const panStart=await cv.boundingBox();
    const middle={button:'middle'};
    await page.locator('[data-flow="image.select.bottom"]').focus();
    await page.mouse.move(x,y);await page.mouse.down(middle);
    assert.ok(await cv.evaluate(c=>document.activeElement===c.parentElement),'navigation must take focus from the layer list');
    await page.mouse.move(x+65,y-39,{steps:3});
    assert.match(await params(),/临时抓手/);
    assert.ok((await hints()).includes('Esc取消平移'));
    const panned=await cv.boundingBox();
    assert.ok(Math.abs(panned.x-panStart.x-65)<1&&Math.abs(panned.y-panStart.y+39)<1);
    await wheel(-160,0);
    const changed=await cv.boundingBox();
    assert.ok(changed.width>panned.width*1.1);
    assert.ok(Math.abs(changed.x+changed.width*.4-(x+65))<2&&Math.abs(changed.y+changed.height*.4-(y-39))<2);
    await page.mouse.up(middle);
    assert.match(await params(),/画笔/);
    assert.ok((await hints()).includes('Alt吸色'));
    const released=await cv.boundingBox();
    assert.ok(Math.abs(released.x-changed.x)<1&&Math.abs(released.y-changed.y)<1,
      'releasing the middle button must preserve the wheel anchor');
    await wheel(10,1);
    const restoredScale=await cv.boundingBox();
    assert.ok(Math.abs(restoredScale.width-panned.width)<1,'a ten-line wheel event should undo a 160px wheel event');
    await page.mouse.move(x,y);await page.mouse.down(middle);
    await page.mouse.move(x-65,y+39,{steps:3});
    await wheel(-1,2);
    assert.ok((await cv.boundingBox()).width>restoredScale.width*1.1);
    await key('Escape');await page.mouse.up(middle);
    assert.deepEqual(await cv.boundingBox(),restoredScale,'Escape must restore the view before a middle-button pan');
    await page.mouse.down(middle);await page.mouse.move(x,y,{steps:3});
    assert.ok(Math.abs((await cv.boundingBox()).x-restoredScale.x)>60);
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await page.mouse.up(middle);
    assert.deepEqual(await cv.boundingBox(),restoredScale,'focus loss must cancel navigation');
    assert.equal((await api(route)).revision,revision);
    console.log('PASS M-01 middle-button pan and Escape without moving artwork');
    await cv.focus();await page.keyboard.down('e');
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+14,y+10);
    assert.match(await params(),/橡皮擦/);
    // Focus can leave the window without another local pointer event.
    await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    assert.match(await params(),/画笔/,'interrupted temporary eraser must restore the brush before the next click');
    await page.mouse.up();await page.keyboard.up('e');
    assert.equal((await api(route)).revision,revision);
    console.log('PASS M-01 temporary eraser interrupted by focus loss restores brush and discards stroke');
    await cv.focus();await key(mod+'+0');await key('i');await cv.click();
    const front=ed.getByLabel('图像前景色',{exact:true});
    await page.waitForFunction(()=>document.querySelector('.document-tools .document-color-front')?.value==='#2277dd');
    await pick('取样大小','5 × 5 平均');await pick('取样来源','当前图层');
    const response=page.waitForResponse(r=>r.url().endsWith('/image-live')&&r.request().postData()?.includes('windowOnly'));
    await cv.click();
    const tile=await response;assert.ok(tile.ok(),await tile.text().catch(()=>''));assert.equal((await tile.body()).length,100);
    await page.waitForFunction(()=>document.querySelector('.document-tools .document-color-front')?.value==='#000000');
    assert.equal(await front.inputValue(),'#000000');
    await shot('drawing-sampling');
    console.log('PASS merged blue and isolated black, 5x5 region only');
    const before=await api(route);
    await cv.press(mod+'+a');await cv.press('i');
    const outline=ed.locator('.area-selection-overlay');
    async function slowSample(interrupt,expectColor){
      await front.fill('#112233');await cv.focus();
      const pattern='**/image-live';
      let release;
      const held=new Promise(resolve=>{release=resolve;});
      const matches=req=>req.postDataJSON()?.isolatedImageLayer==='bottom';
      const block=async route=>{
        if(matches(route.request()))await held;
        await route.continue().catch(error=>{if(!/already handled/i.test(error.message))throw error;});
      };
      const requested=page.waitForRequest(req=>req.url().endsWith('/image-live')&&matches(req));
      await page.route(pattern,block);
      try{
        await cv.click();await requested;
        assert.deepEqual(await hints(),['Esc取消取样']);
        await interrupt();
      }finally{release();await page.unroute(pattern,block);}
      const reply=await (await requested).response();
      if(expectColor){
        assert.equal(reply?.status(),200);
        await until(async()=>await front.inputValue()==='#000000','临时取样已完成');
      }else{
        assert.equal(reply,null);
        assert.equal(await front.inputValue(),'#112233');
      }
      assert.ok(await outline.isVisible());
      assert.ok(!(await hints()).includes('Esc取消取样'));
    }
    await slowSample(async()=>{await shot('drawing-sampling-pending');await key('Escape');});
    await slowSample(()=>page.evaluate(()=>window.dispatchEvent(new Event('blur'))));
    await slowSample(()=>key('b'));
    await cv.focus();await page.keyboard.down('i');await page.waitForTimeout(350);
    await slowSample(()=>page.keyboard.up('i'),true);
    assert.match(await params(),/画笔/);
    await cv.press(mod+'+d');
    assert.equal((await api(route)).revision,before.revision);
    console.log('PASS M-01 delayed eyedropper cancellation keeps selection and foreground, held I still samples');
    const mask=page.getByRole('dialog',{name:'快速蒙版'});
    await cv.focus();await key('q');await mask.waitFor();
    const plane=mask.locator('.drawing-overlay-surface');
    const bounds=await plane.boundingBox();
    assert.ok(Math.abs(bounds.x-box.x)<2&&Math.abs(bounds.width-box.width)<2);
    const maskUndo=mask.getByRole('button',{name:'撤销'}),maskRedo=mask.getByRole('button',{name:'重做'});
    const tint=()=>mask.locator('.drawing-mask-tint').evaluate(c=>c.toDataURL());
    async function interruptMask(interrupt){
      const before=await tint();
      await page.mouse.move(x,y+92);await page.mouse.down();
      await page.mouse.move(x+125,y+110,{steps:4});
      assert.ok(before!==await tint());
      await interrupt();await page.mouse.up();
      assert.ok(await mask.isVisible(),'cancelling a stroke must keep Quick Mask open');
      assert.ok(before===await tint(),'cancelled stroke must restore the previous mask');
    }
    await interruptMask(()=>page.evaluate(()=>window.dispatchEvent(new Event('blur'))));
    assert.ok(await maskUndo.isDisabled());
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+130,y+32,{steps:12});await page.mouse.up();
    await interruptMask(async()=>{await shot('drawing-mask-stroke');await key('Escape');});
    const finishedMask=await tint();
    await maskUndo.click();
    await interruptMask(()=>key(mod+'+z'));
    assert.ok(await maskUndo.isDisabled());
    await maskRedo.click();
    assert.ok(finishedMask===await tint(),'redo must keep the exact finished mask');
    await shot('drawing-mask');
    const sampled=page.waitForResponse(r=>r.url().endsWith('/image-select'));
    await key('q');const result=await sampled;
    assert.equal(result.request().postDataJSON().strokes.length,1);
    const output=await result.json();
    assert.ok(result.ok(),JSON.stringify(output).slice(0,180));
    assert.ok(output.selection.coverage);
    await mask.waitFor({state:'hidden'});
    await cv.focus();await key('q');await mask.waitFor();
    await mask.getByRole('button',{name:'保护',pressed:true}).waitFor();
    await page.waitForFunction(()=>!document.querySelector('dialog.drawing-overlay .primary')?.disabled);
    await shot('drawing-mask-return');
    await page.mouse.click(x+65,y+16);
    const revised=page.waitForResponse(r=>r.url().endsWith('/image-select'));
    await key('q');
    const second=await (await revised).json();
    assert.ok(second.selection.coverage&&second.selection.coverage!==output.selection.coverage);
    await mask.waitFor({state:'hidden'});
    await cv.focus();await key('q');await mask.waitFor();
    await key('Escape');await mask.waitFor({state:'hidden'});
    assert.equal((await api(route)).revision,before.revision);
    console.log('PASS Q, brush undo/redo, coverage, return and cancel without layer edits');
    await ctl('局部修边').click();
    const refine=page.waitForResponse(r=>r.url().endsWith('/image-select')&&r.request().postDataJSON()?.operation==='localEdge');
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+80,y+23,{steps:5});await page.mouse.up();
    const refined=await refine;
    if(!refined.ok())assert.fail(await refined.text());
    const undoEdge=ctl('撤销修边'),redoEdge=ctl('重做修边');
    await undoEdge.click();
    await until(()=>redoEdge.isEnabled(),'修边可重做');
    const history=[];
    const watch=r=>{if(/\/paint\/(undo|redo)$/.test(r.url()))history.push(r.url());};
    page.on('request',watch);
    await key(mod+'+z');
    await key(mod+'+Shift+z');
    await until(async()=>history.length||await undoEdge.isEnabled(),'重做修边');
    assert.deepEqual(history,[],'repeating local undo must not undo the project');
    await key(mod+'+Shift+z');
    await undoEdge.click();
    await until(async()=>history.length||await redoEdge.isEnabled(),'撤销修边');
    assert.deepEqual(history,[],'repeating local redo must not redo the project');
    page.off('request',watch);
    await pick('修边方式','颜色引导');
    await ctl('取样前景').click();
    assert.ok((await hints()).includes('Esc取消取样'));
    await key('Escape');
    assert.equal(await ctl('取样前景').getAttribute('aria-pressed'),'false');
    assert.ok(await redoEdge.isEnabled(),'cancel sampling without clearing the current selection');
    await ctl('取样背景').click();
    await pick('修边方式','调整覆盖');
    await pick('修边方式','颜色引导');
    assert.equal(await ctl('取样背景').getAttribute('aria-pressed'),'false');
    assert.equal((await api(route)).revision,before.revision);
    await cv.focus();await key(mod+'+d');
    console.log('PASS M-01 local edge undo and redo boundaries and sample cancellation');
    const crop=page.getByRole('dialog',{name:'裁剪',exact:true});
    await cv.focus();await key('c');await crop.waitFor();
    const ratio=async name=>{
      await crop.getByRole('button',{name:'裁剪比例'}).click();
      await page.getByRole('option',{name,exact:true}).click();
    };
    await ratio('16:9');await shot('drawing-crop');
    assert.match(await crop.innerText(),/4096 × 2304/);
    await key('Escape');await crop.waitFor({state:'hidden'});
    assert.equal((await api(route)).revision,before.revision);
    await cv.focus();await key('c');await crop.waitFor();
    const drag=async(dx,dy)=>{
      await page.mouse.move(x,y);await page.mouse.down();
      await page.mouse.move(x+dx,y+dy,{steps:6});await page.mouse.up();
    };
    await drag(130,80);await key('Enter');await crop.waitFor({state:'hidden'});
    const cropped=(await api(route)).paint.imageDocuments.doc;
    assert.ok(Math.abs(cropped.width-4096*130/box.width)<3);
    assert.ok(Math.abs(cropped.height-4096*80/box.height)<3);
    await cv.focus();await key(mod+'+z');
    await page.waitForFunction(()=>document.querySelector('.document-image-stage>canvas').getBoundingClientRect().width<650);
    assert.deepEqual((await api(route)).paint.imageDocuments.doc,before.paint.imageDocuments.doc);
    await cv.focus();await key('c');await crop.waitFor();
    await ratio('16:9');
    await crop.getByRole('button',{name:'拉直'}).click();
    await drag(180,30);await shot('drawing-straighten');
    assert.match(await crop.innerText(),/关联副本/);
    await crop.getByRole('button',{name:'应用'}).click();
    await crop.waitFor({state:'hidden'});
    const after=(await api(route)).paint.imageDocuments;
    assert.deepEqual(after.doc,before.paint.imageDocuments.doc);
    const copy=Object.values(after).find(d=>d.layers[0]?.embedded?.documentId==='doc');
    assert.ok(copy);
    assert.deepEqual([copy.width,copy.height],[4096,2304]);
    assert.ok(Math.abs(copy.layers[0].rotation+9.46)<.15);
    await page.waitForTimeout(650);await shot('drawing-straightened');
    await cv.focus();await key(mod+'+z');
    await page.waitForFunction(()=>document.querySelectorAll('.document-editor [role=tab]').length===1);
    assert.deepEqual((await api(route)).paint.imageDocuments,before.paint.imageDocuments);
    console.log('PASS crop ratio, cancel, freehand crop, undo and straightened linked copy');
    const source='automatic',layers=p=>p.paint.imageDocuments.doc.layers;
    const added=await api(route+'/paint/commands',{revision:(await api(route)).revision,operations:[
      op('addLayer',{layerId:source,kind:'adjustment',patch:{adjustment:{type:'invert'}}}),
      op('create',{documentId:'other',patch:{name:'备用画板',width:1024,height:1024}}),
      op('addLayer',{documentId:'other',layerId:'bottom',kind:'pixel'}),
      // Reuse the same layer ID in a different board. Its 64th mark
      // should compact the run without losing the Shift-click endpoint.
      ...Array.from({length:63},()=>op('stroke',{documentId:'other',layerId:'bottom',target:'pixels',stroke:{
        uv:true,stamps:[[.3,.3]],radius:.02,opacity:1,hardness:.5,color:'#000000',erase:false}}))
    ]});
    await page.reload();await page.locator('[data-area-mode=drawing]').click({timeout:35000});await cv.waitFor();
    await ed.locator('select[aria-label="图像文档"]').selectOption('doc',{force:true});
    await page.locator('[data-flow="image.select.'+source+'"]').click();
    await cv.focus();await key('b');
    assert.ok(await ctl('画笔').isEnabled(),'B should permit a brush above an adjustment');
    assert.ok(await ctl('橡皮擦').isDisabled());
    const surface=await cv.boundingBox();
    const point=x=>[surface.x+x*surface.width,surface.y+surface.height*.41];
    await page.mouse.move(...point(.31));await page.mouse.down();
    await page.mouse.move(...point(.4),{steps:4});await key('Escape');await page.mouse.up();
    assert.equal((await api(route)).revision,added.revision);
    const delay=Promise.withResolvers();
    await page.route('**/paint/commands*',async request=>{await delay.promise;await request.continue();},{times:1});
    try{
      for(const x of [.35,.4,.45])await page.mouse.click(...point(x));
      await ed.locator('.document-image-stage[data-pending-strokes="3"]').waitFor();
    }finally{delay.resolve();}
    await ed.locator('.document-image-stage[data-pending-strokes="0"]').waitFor();
    const painted=await api(route),overlay=layers(painted).at(-1);
    assert.deepEqual(layers(painted).slice(0,-1),layers(added));
    assert.equal(overlay.kind,'pixel');assert.equal(overlay.strokes.length,3);
    await until(()=>ctl('橡皮擦').isEnabled(),'选中新增的像素层');
    await page.keyboard.down('Shift');
    try{await page.mouse.click(...point(.58));}finally{await page.keyboard.up('Shift');}
    const line=await until(async()=>{const p=await api(route);return p.revision>painted.revision&&p;},'首层连续直线');
    assert.deepEqual(layers(line).at(-1).strokes.at(-1).stamps[0],overlay.strokes.at(-1).stamps.at(-1));
    await ed.locator('.document-image-stage[data-pending-strokes="0"]').waitFor();
    await shot('drawing-auto-layer');
    for(let i=3;i>=0;i--){
      const revision=(await api(route)).revision;
      await cv.focus();await key(mod+'+z');
      const saved=await until(async()=>{const p=await api(route);return p.revision>revision&&p;},'撤销首笔建层');
      if(i)assert.equal(layers(saved).at(-1).strokes.length,i);
      else assert.deepEqual(layers(saved),layers(added));
    }
    await page.locator('[data-flow="image.select.'+source+'"]').click();
    await cv.focus();await key('b');
    await page.route('**/paint/commands*',route=>route.abort('failed'),{times:1});
    await page.mouse.click(...point(.35));
    await ctl('重试保存笔触').waitFor();
    const failed=await api(route);
    assert.deepEqual(layers(failed),layers(added));
    await page.reload();await page.locator('[data-area-mode=drawing]').click({timeout:35000});await cv.waitFor();
    await ctl('重试保存笔触').click();
    await until(()=>ctl('橡皮擦').isEnabled(),'恢复后重新选中首笔');
    const recovered=await api(route);
    assert.equal(recovered.revision,failed.revision+1);
    assert.deepEqual(layers(recovered).slice(0,-1),layers(added));
    assert.equal(layers(recovered).at(-1).strokes.length,1);
    console.log('PASS adjustment stays editable, cancel, three quick dabs, Shift line, atomic undo and first dab recovery');
    const ink=p=>layers(p).at(-1).strokes,first=ink(recovered)[0].stamps.at(-1);
    const write=async previous=>until(async()=>{const p=await api(route);return p.revision>previous.revision&&p;},'直线锚点');
    await cv.focus();await key('b');
    await page.mouse.click(...point(.46));const dot=await write(recovered);
    await cv.focus();await key(mod+'+z');const undone=await write(dot);
    assert.deepEqual(ink(undone),ink(recovered));
    const guide=ed.locator('.document-brush-line');
    await page.mouse.move(...point(.64));await page.keyboard.down('Shift');
    try{
      await guide.waitFor();
      const box=await guide.boundingBox();
      assert.ok(Math.abs(box.x-point(.35)[0])<2&&Math.abs(box.x+box.width-point(.64)[0])<2);
      await shot('drawing-shift-preview');
      assert.equal((await api(route)).revision,undone.revision);
      await page.mouse.click(...point(.64));
    }finally{await page.keyboard.up('Shift');}
    await guide.waitFor({state:'hidden'});
    const corrected=await write(undone);
    assert.deepEqual(ink(corrected).at(-1).stamps[0],first,'Shift should start at the retained dab after undo');
    await ed.locator('.document-image-stage[data-pending-strokes="0"]').waitFor();
    await page.locator('[data-flow="image.select.bottom"]').click();
    const reply=Promise.withResolvers();
    await page.route('**/paint/commands*',async request=>{
      const response=await request.fetch();
      await reply.promise;await request.fulfill({response});
    },{times:1});
    await page.mouse.move(...point(.35));await page.keyboard.down('Shift');
    try{
      assert.equal(await guide.isVisible(),false);
      await page.mouse.click(...point(.35));
    }finally{await page.keyboard.up('Shift');}
    const picker=ed.locator('select[aria-label="图像文档"]'),other=ed.getByRole('tab',{name:'备用画板'});
    let separate;
    try{
      separate=await write(corrected);
      assert.equal(layers(separate)[0].strokes.at(-1).stamps.length,1);
      assert.deepEqual(ink(separate),ink(corrected));
      assert.ok(await picker.isDisabled()&&await other.isDisabled());
      assert.equal(await picker.inputValue(),'doc');
      assert.equal(await other.getAttribute('aria-selected'),'false');
      await ed.locator('.document-tabs[data-blocked]').evaluate(bar=>Promise.all(bar.getAnimations({subtree:true}).map(a=>a.finished)));
      await shot('drawing-tab-saving');
    }finally{reply.resolve();}
    await ed.locator('.document-image-stage[data-pending-strokes="0"]').waitFor();
    await picker.selectOption('other',{force:true});
    assert.equal(await picker.inputValue(),'other');
    assert.equal(await other.getAttribute('aria-selected'),'true');
    await page.locator('[data-flow="image.select.bottom"]').click();
    await cv.focus();await key('b');
    const board=await cv.boundingBox();
    await page.mouse.move(board.x+board.width*.45,board.y+board.height*.45);
    await page.keyboard.down('Shift');
    try{
      assert.equal(await guide.isVisible(),false);
      await cv.click({modifiers:['Shift']});
    }finally{await page.keyboard.up('Shift');}
    const switched=await write(separate);
    const compacted=switched.paint.imageDocuments.other.layers[0].strokes.at(-1);
    assert.ok(compacted.strokeBlock);assert.equal(compacted.count,64);
    assert.deepEqual(layers(switched),layers(separate));
    await ed.locator('.document-image-stage[data-pending-strokes="0"]').waitFor();
    await page.mouse.move(board.x+board.width*.7,board.y+board.height*.6);
    await page.keyboard.down('Shift');
    try{
      await guide.waitFor();
      await page.mouse.click(board.x+board.width*.7,board.y+board.height*.6);
    }finally{await page.keyboard.up('Shift');}
    const compactLine=await write(switched);
    const points=compactLine.paint.imageDocuments.other.layers[0].strokes.at(-1).stamps;
    assert.equal(points.length,2);
    assert.ok(points[0].slice(0,2).every(n=>Math.abs(n-.5)<.005));
    console.log('PASS Shift guide follows the remaining endpoint after undo and stays within the active layer and board');
    await cv.focus();await key('p');
    const anchors=ed.locator('.document-pen-anchor:visible');
    const addAnchor=(u,v)=>page.mouse.click(board.x+u*board.width,board.y+v*board.height);
    assert.deepEqual(await hints(),['单击添加锚点','拖动拉出曲线']);
    await addAnchor(.25,.25);
    assert.ok(!(await hints()).includes('Enter闭合路径'));
    await key(mod+'+z');await key(mod+'+z');
    assert.equal(await anchors.count(),0);
    await key(mod+'+Shift+z');await key(mod+'+Shift+z');
    assert.equal(await anchors.count(),1);
    await addAnchor(.65,.29);await addAnchor(.58,.7);
    const firstNode=anchors.first();
    await page.mouse.move(board.x+.25*board.width,board.y+.25*board.height);
    await page.mouse.down();
    assert.deepEqual(await hints(),['Esc取消本次操作']);
    async function holdKey(k){
      await page.keyboard.down(k);await page.keyboard.down(k);await page.keyboard.up(k);
    }
    await holdKey('Escape');await page.mouse.up();
    assert.deepEqual((await hints()).slice(0,2),['Enter闭合路径','Esc保留开放路径']);
    await page.mouse.move(board.x+board.width*.37,board.y+board.height*.6);
    assert.equal(await firstNode.getAttribute('data-close'),'','Escape must cancel closure');
    assert.equal((await api(route)).revision,compactLine.revision);
    await shot('drawing-pen-open');
    let conversions=0;
    const countConversion=req=>{
      if(req.url().endsWith('/image-select')&&req.postDataJSON()?.source==='path')conversions++;
    };
    page.on('request',countConversion);
    await holdKey('Enter');
    assert.ok((await hints()).includes('Enter转为选区'));
    await shot('drawing-pen-closed');
    assert.equal(conversions,0,'holding Enter must close once without converting to a selection');
    await key(mod+'+z');
    assert.equal(await firstNode.getAttribute('data-close'),'','one undo restores the open path');
    await addAnchor(.25,.25);
    await key('Enter');
    await until(async()=>conversions===1&&await ed.locator('.area-selection-overlay').isVisible(),'另按一次 Enter 转为选区');
    page.off('request',countConversion);
    await cv.press(mod+'+d');await cv.press('p');
    console.log('PASS held Enter and Escape perform only one pen action, a separate Enter converts the path');
    await ctl('转为选区').waitFor();
    await ed.getByLabel('路径名称',{exact:true}).fill('M-01 标志');
    await ctl('保存路径').click();
    const pathDoc=await write(compactLine);
    const paths=p=>p.paint.imageDocuments.other.paths;
    assert.equal(paths(pathDoc)[0].geometry.closed,true);
    await cv.focus();await key(mod+'+z');
    const noPath=await write(pathDoc);
    await until(async()=>await anchors.count()===0,'撤销保存路径');
    await cv.focus();await key(mod+'+Shift+z');
    const pathAgain=await write(noPath);
    assert.deepEqual(paths(pathAgain),paths(pathDoc));
    await until(async()=>await anchors.count()===3,'重做恢复钢笔路径');
    const pathName=ed.getByLabel('路径名称',{exact:true});
    await pathName.fill('逐野号');
    await pathName.dispatchEvent('keydown',{key:'Enter',code:'Enter',keyCode:229,isComposing:true});
    assert.ok(await pathName.evaluate(el=>document.activeElement===el));
    assert.deepEqual(await hints(),['Enter确认名称','Esc取消改名']);
    await pathName.press('Escape');
    assert.equal(await pathName.inputValue(),'M-01 标志');
    await pathName.fill('逐野号');await page.keyboard.insertText(' 徽标');
    await pathName.press('Enter');
    assert.equal(await pathName.inputValue(),'逐野号 徽标');
    await key(mod+'+z');await key(mod+'+z');
    assert.equal(await pathName.inputValue(),'M-01 标志');
    assert.equal(await anchors.count(),3);
    await key(mod+'+Shift+z');await key(mod+'+Shift+z');
    assert.equal(await pathName.inputValue(),'逐野号 徽标');
    assert.equal((await api(route)).revision,pathAgain.revision);
    await shot('drawing-pen-name');
    console.log('PASS pen rename undo, redo and IME confirmation stay local to the current path');
    await page.setViewportSize({width:1024,height:730});
    await shot('drawing-pen-narrow');
    assert.deepEqual(await hints(),['Enter转为选区','拖动调整锚点']);
    assert.ok(await ed.locator('.document-status-bar').evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    console.log('PASS M-01 local pen undo boundaries, cancellable closure and restored saved path');
    await cv.focus();await key(mod+'+a');await key('p');
    assert.equal(await anchors.count(),3);
    assert.equal(await anchors.and(ed.locator('[data-selected]')).count(),0);
    const writes=[];
    page.on('request',request=>{
      if(request.url().endsWith('/paint/commands'))writes.push(request.postDataJSON().operations);
    });
    await key('Delete');await key('Backspace');
    assert.equal(await anchors.count(),3);
    const narrow=await cv.boundingBox();
    await page.mouse.click(narrow.x+.65*narrow.width,narrow.y+.29*narrow.height);
    for(const k of ['Delete','Backspace','Delete','Delete'])await key(k);
    assert.equal(await anchors.count(),0);
    assert.deepEqual(writes,[],'the pen must not erase the pixel selection when no anchor is selected');
    assert.equal((await api(route)).revision,pathAgain.revision);
    await key('m');await key('Delete');
    const cleared=await write(pathAgain);
    assert.deepEqual(writes.map(operations=>operations.map(op=>op.action)),[['clear']]);
    assert.deepEqual(paths(cleared),paths(pathAgain));
    console.log('PASS M-01 pen deletion stays on anchors when the board has a pixel selection');
    const mainTab=ed.locator('.document-tab[data-document-id="doc"] [role=tab]');
    await mainTab.click();
    assert.equal(await picker.inputValue(),'doc');
    assert.equal(await mainTab.getAttribute('aria-selected'),'true');
    const row=page.locator('[data-flow="image.select.bottom"]');
    await row.click();await cv.press(mod+'+a');
    const frame=await cv.boundingBox();
    const hoverCanvas=()=>page.mouse.move(frame.x+frame.width*.5,frame.y+frame.height*.5);
    writes.length=0;
    await row.click();await hoverCanvas();
    assert.ok(await row.evaluate(el=>el===document.activeElement));
    await key('Delete');await key('Backspace');
    assert.deepEqual(writes,[],'leaving the layer panel must not delete a layer or clear a pixel selection');
    await cv.focus();await row.hover();
    assert.ok(await cv.evaluate(el=>el===document.activeElement));
    await key('Backspace');await key('Delete');
    assert.deepEqual(writes,[],'leaving the canvas must not clear the selection behind the layer panel');
    await row.press('F2');
    const field=page.locator('input.document-layer-rename');
    await field.fill('文字区');await hoverCanvas();
    await field.dispatchEvent('keydown',{key:'Enter',code:'Enter',keyCode:229,isComposing:true});
    await key('Backspace');await field.evaluate(el=>el.setSelectionRange(0,1));await key('Delete');
    assert.equal(await field.inputValue(),'字');
    await key('Escape');
    assert.equal((await api(route)).revision,cleared.revision);
    await row.hover();await cv.focus();await key('Backspace');
    const pixels=await write(cleared);
    assert.deepEqual(writes.map(ops=>ops.map(op=>op.action)),[['clear']]);
    assert.equal(writes[0][0].layerId,'bottom');
    assert.equal(writes[0][0].documentId,'doc');
    await row.click();await key('Delete');
    const removed=await write(pixels);
    assert.deepEqual(writes.map(ops=>ops.map(op=>op.action)),[['clear'],['removeLayers']]);
    assert.deepEqual(layers(removed),layers(pixels).filter(layer=>layer.id!=='bottom'));
    console.log('PASS M-01 stale canvas and layer deletes are blocked, explicit focus and text editing stay local');
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
}
