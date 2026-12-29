// Exercise actual pointer input, native undo, then replay and compare independent
// project reads. No fixed screen positions or special editor state injection.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export async function verifyGestures({page,invoke,doc,out}){
  const cases=[];
  const flow=key=>page.locator('[data-flow="'+key+'"]:visible');
  const scriptFile=path.join(out,'gesture-setup.json');
  async function run(...steps){
    await fs.writeFile(scriptFile,JSON.stringify({version:1,steps}));
    const r=await invoke('run','--from',scriptFile);
    assert.ok(r.passed,'第 '+r.step+' 步 '+r.error);
  }
  const undo=()=>run({op:'click',target:'history.undo',writes:1});
  const check=name=>run({op:'checkpoint',name});
  const start=async()=>assert.ok((await invoke('record')).passed);
  async function stop(name,op){
    const file=path.join(out,name+'.json');
    const stopped=await invoke('stop','--output',file);
    assert.ok(stopped.passed,stopped.error);
    const script=JSON.parse(await fs.readFile(file,'utf8'));
    assert.deepEqual(stopped.warnings,[]);
    const item=script.steps.find(s=>s.op===op);
    cases.push({name,op,target:item?.target});
    console.log('已录制',name,item?.target);
    assert.equal(script.steps.filter(s=>s.op===op).length,1);
    return async()=>{
      const r=await invoke('run','--from',file,'--teach','--speed','3');
      assert.ok(r.passed,'第 '+r.step+' 步 '+r.error);
    };
  }
  async function written(previous){
    const deadline=Date.now()+25000;
    for(;;){
      const d=await doc();
      if(d.revision!==previous){
        assert.equal(d.revision,previous+1);
        return d;
      }
      if(Date.now()>deadline)throw Error('操作未写入 r'+previous);
      await delay(100);
    }
  }
  async function pathOn(control,points){
    const r=await control.boundingBox();
    for(const [i,[u,v]] of points.entries()){
      await page.mouse.move(r.x+r.width*u,r.y+r.height*v,{steps:i?8:1});
      if(!i)await page.mouse.down();
    }
    await page.mouse.up();
  }
  let before=await doc(),saved;
  const frame=flow('timeline.frame');
  await run({op:'click',target:'workspace.animation'},
    {op:'set',target:'timeline.frame',value:60},{op:'click',target:'timeline.insert',writes:1});
  before=await doc();
  const sheet=flow('timeline.scrub'),size=await sheet.boundingBox();
  await start();
  await pathOn(sheet,[[.496,42/size.height],[.68,42/size.height]]);
  saved=await written(before.revision);
  const moveKey=await stop('move-key','drag');
  assert.notDeepEqual(saved.paint.animation,before.paint.animation);
  await undo();await moveKey();
  assert.deepEqual((await doc()).paint.animation,saved.paint.animation);
  await undo();
  await verifyCurves();
  async function verifyCurves(){
    let before,saved;
    // Recording a value-only drag must preserve the entire curve gesture.
    // Replay after leaving Graph view should return to the exact channel.
    const pick=async (label,name)=>{
      await page.locator('.custom-select:has(select[aria-label="'+label+'"]) .custom-select-button:visible').click();
      await page.getByRole('option',{name,exact:true}).click();
      await sheet.hover();
    };
    await pick('时间轴视图','曲线编辑器');
    await pick('曲线通道','视场角 °');
    before=await doc();
    const camera=d=>d.paint.animation.tracks.find(t=>t.kind==='camera').keys.find(k=>k.frame===60).values;
    const original=camera(before);
    const min=Math.min(original[9],original[10]),max=Math.max(original[9],original[10]);
    const pad=Math.max(.05,(max-min)*.17);
    const box=await sheet.boundingBox(),low=box.height-17;
    const u=(76+(box.width-76)*((60-1)/119+.06)/1.12)/box.width;
    const v=(low-(original[9]-min+pad)*(low-47)/(max-min+2*pad))/box.height;
    await start();
    await pathOn(sheet,[[u,v],[u,v+22/box.height]]);
    saved=await written(before.revision);
    const moveValue=await stop('move-value','drag');
    const keyDrag=JSON.parse(await fs.readFile(path.join(out,'move-value.json'),'utf8'))
      .steps.find(s=>s.target==='timeline.keys').value;
    assert.equal(keyDrag.index,9);
    assert.ok(keyDrag.path.length>2,'missing vertical samples');
    assert.ok(keyDrag.path.every(([,n])=>n===60));
    assert.equal(keyDrag.values.length,keyDrag.path.length);
    assert.equal(keyDrag.values[0],original[9]);
    assert.ok(keyDrag.value<original[9]);
    assert.deepEqual(camera(saved),original.with(9,keyDrag.value));
    const replayCurve=async (value,teach=false)=>{
      await fs.writeFile(scriptFile,JSON.stringify({version:1,steps:[
        {op:'drag',target:'timeline.keys',writes:1,value}
      ]}));
      return invoke('run','--from',scriptFile,...(teach?['--teach']:[]));
    };
    // Replaying after another edit must not silently replace the lens.
    assert.equal((await replayCurve(keyDrag)).passed,false);
    assert.equal((await doc()).revision,saved.revision);
    await undo();
    await pick('时间轴视图','摄影表');
    const checkpoint=await doc();
    const slow={...keyDrag,path:keyDrag.path.map(([,n],i)=>[i*500,n])};
    const moving=replayCurve(slow,true);
    const mouse=page.locator('.flow-pointer.flow-held');
    await mouse.waitFor({state:'visible'});
    await page.waitForFunction(y=>{
      const el=document.querySelector('.flow-pointer.flow-held');
      return el&&new DOMMatrix(el.style.transform).f>y;
    },box.y+v*box.height+5,{timeout:6000});
    await page.keyboard.press('Escape');
    assert.equal((await moving).passed,false);
    assert.equal((await doc()).revision,checkpoint.revision);
    assert.deepEqual((await doc()).paint.animation,checkpoint.paint.animation);
    await pick('时间轴视图','摄影表');
    await moveValue();
    assert.deepEqual((await doc()).paint.animation,saved.paint.animation);
    assert.equal(await page.locator('select[aria-label="时间轴视图"]').inputValue(),'graph');
    assert.equal(await page.locator('select[aria-label="曲线通道"]').inputValue(),'9');
    await undo();
    // Earlier recorders emitted one point and only the final value.
    const {values,view,...legacy}=keyDrag;
    assert.ok((await replayCurve({...legacy,path:[[0,60]]})).passed);
    assert.deepEqual((await doc()).paint.animation,saved.paint.animation);
    await undo();
    // Two curves at different starting values must not be flattened into one.
    await run({op:'set',target:'timeline.frame',value:90},{op:'click',target:'timeline.insert',writes:1});
    await moveValue();
    await sheet.hover();await sheet.focus();await page.keyboard.press('a');
    before=await doc();
    const lenses=d=>d.paint.animation.tracks.find(t=>t.kind==='camera').keys.map(k=>k.values[9]);
    const y2=(low-(keyDrag.value-min+pad)*(low-47)/(max-min+2*pad))/box.height;
    await start();
    await pathOn(sheet,[[u,y2],[u,y2+16/box.height]]);
    saved=await written(before.revision);
    const groupMove=await stop('move-group','drag');
    const [a,b]=lenses(before),[c,d]=lenses(saved);
    assert.ok(a!==b&&c<a&&Math.abs(a-b-(c-d))<1e-7);
    await undo();
    await pick('时间轴视图','摄影表');
    await groupMove();
    assert.deepEqual((await doc()).paint.animation,saved.paint.animation);
    await undo();await undo();await undo();
    await pick('时间轴视图','摄影表');
  }
  await undo();
  await start();
  await pathOn(flow('timeline.scrub'),[[.2,.04],[.55,.04],[.36,.04]]);
  const target=await frame.inputValue(),scrub=await stop('time-drag','drag');
  await run({op:'set',target:'timeline.frame',value:1});
  await scrub();assert.equal(await frame.inputValue(),target);assert.notEqual(target,'1');

  before=await doc();
  await run({op:'click',target:'workspace.modeling'},{op:'wait',path:'viewportReady',equals:true},{op:'view',value:'right'});
  const viewport=flow('viewport.brush');
  const canvas=viewport.locator('canvas:visible').first();
  const rect=await viewport.boundingBox();
  await page.mouse.click(rect.x+rect.width*.51,rect.y+rect.height*.40);
  await page.locator('.editor-viewport[data-active-object]:not([data-active-object=""])').waitFor();
  await start();
  await canvas.press('g');
  await page.mouse.move(rect.x+rect.width*.57,rect.y+rect.height*.36,{steps:7});
  await page.keyboard.press('Enter');
  saved=await written(before.revision);
  const moveModel=await stop('move-model','drag');
  await undo();await moveModel();
  assert.deepEqual((await doc()).modeling.steps,saved.modeling.steps);
  await undo();
  await run({op:'click',target:'workspace.drawing'});
  const editor=page.locator('.editor-area[data-editor="image"]:visible');
  before=await doc();
  await editor.getByRole('button',{name:'新建图像',exact:true}).click();
  await page.locator('dialog.image-size-dialog[open]').getByRole('button',{name:'创建',exact:true}).click();
  const created=await written(before.revision);
  await editor.getByRole('button',{name:'画笔',exact:true}).click();
  await start();
  const points=[[.3,.6,.2],[.4,.43,.4],[.5,.61,1],[.57,.45,.5],[.7,.6,.25]];
  async function pressureStroke(control,samples){
    const bounds=await control.boundingBox();
    const pen=await page.context().newCDPSession(page);
    try{
      for(const [i,[u,v,force]] of [...samples,samples.at(-1)].entries()){
        const end=i===samples.length;
        await pen.send('Input.dispatchMouseEvent',{type:end?'mouseReleased':i?'mouseMoved':'mousePressed',
          x:bounds.x+u*bounds.width,y:bounds.y+v*bounds.height,pointerType:'pen',button:'left',buttons:end?0:1,force:end?0:force});
      }
    }finally{await pen.detach();}
  }
  await pressureStroke(flow('image.brush'),points);
  saved=await written(created.revision);
  const draw=await stop('image-stroke','stroke');
  const ink=JSON.parse(await fs.readFile(path.join(out,'image-stroke.json'),'utf8')).steps.find(s=>s.op==='stroke');
  assert.ok(new Set(ink.value.brush.stamps.map(p=>p[2])).size>1,'保留压感变化');
  const image=d=>Object.values(d.paint.imageDocuments).at(-1).layers.at(-1);
  assert.ok(image(saved).strokes?.length);
  await check('image-original');await undo();
  const clean=await doc();
  // Slow down the same real stroke to interrupt its transient preview.
  const probe=path.join(out,'interrupt.json');
  await fs.writeFile(probe,JSON.stringify({version:1,steps:[{...ink,value:{...ink.value,duration:3500}}]}));
  const playing=invoke('run','--from',probe,'--teach');
  await page.locator('.flow-pointer.flow-held').waitFor({state:'visible'});
  await page.keyboard.press('Escape');
  assert.equal((await playing).passed,false);
  assert.equal((await doc()).revision,clean.revision);
  assert.deepEqual(image(await doc()),image(clean));
  await draw();
  assert.deepEqual(image(saved).strokes,image(await doc()).strokes);
  await check('image-replayed');

  await editor.getByRole('button',{name:'移动图层',exact:true}).click();
  before=await doc();await start();
  await pathOn(flow('image.brush'),[[.4,.43],[.43,.39],[.48,.34]]);
  saved=await written(before.revision);
  const moveImage=await stop('move-image','drag');
  await undo();await moveImage();
  assert.deepEqual(image(saved),image(await doc()));
  await check('move-replayed');
  await run({op:'click',target:'workspace.material'},{op:'wait',path:'viewportReady',equals:true},
    {op:'view',value:'right'},{op:'reveal',target:'texture.diameter'},
    {op:'set',target:'texture.size',value:'1024',writes:1});
  const layers=page.locator('#layers [data-layer-id]:visible');
  const layerId=await layers.first().getAttribute('data-layer-id');
  const field=layers.first().locator('.layer-inline-opacity');
  const opacity=d=>d.paint.layers.find(l=>l.id===layerId).opacity;
  before=await doc();
  await start();
  await field.locator('input:enabled').waitFor({state:'attached'});
  assert.equal(await field.evaluate(el=>{
    const {x,y,width,height}=el.getBoundingClientRect();
    return !!document.elementFromPoint(x+width/2,y+height/2)?.closest('.property-reset');
  }),false,'dragging from the middle must not reset opacity');
  await pathOn(field,[[.5,.5],[-.3,.5],[-.9,.5]]);
  saved=await written(before.revision);
  const slider=await stop('opacity-drag','drag');
  assert.notEqual(opacity(saved),opacity(before));await undo();
  await slider();assert.equal(opacity(await doc()),opacity(saved));await undo();

  const order=d=>d.paint.layers.map(l=>l.id);
  before=await doc();await start();
  const source=layers.first().locator('.layer-select'),dest=layers.nth(2);
  const b=await dest.boundingBox();
  await source.dragTo(dest,{targetPosition:{x:b.width*.42,y:b.height*.88}});
  saved=await written(before.revision);
  const drop=await stop('layer-drop','drag');
  assert.notDeepEqual(order(saved),order(before));await undo();
  await drop();assert.deepEqual(order(await doc()),order(saved));await undo();

  const surface=flow('viewport.brush');
  const curve=[[.484,.399],[.498,.391],[.513,.412],[.528,.397],[.54,.405]];
  before=await doc();
  await start();
  await flow('viewport.paintLayer').click();
  const withLayer=await written(before.revision);
  await flow('viewport.ink').waitFor();
  await flow('viewport.ink').evaluate(e=>{e.value='#007ac9';e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));});
  const radius=flow('viewport.radius');
  await radius.press('F2');
  const input=page.locator('.workspace-range-editor');
  if(await input.count()){await input.fill('0.02');await input.press('Enter');}
  else {await radius.fill('0.02');await radius.blur();}
  await pathOn(surface,curve);
  saved=await written(withLayer.revision);
  const paint=await stop('material-stroke','stroke');
  const last=d=>d.paint.layers.find(l=>!order(before).includes(l.id));
  assert.ok(last(saved).strokes?.length);
  await check('material-original');
  await undo();await undo();
  assert.deepEqual(order(await doc()),order(before));
  await paint();
  const replay=await doc();
  assert.notEqual(last(saved).id,last(replay).id);
  assert.deepEqual(last(saved).strokes,last(replay).strokes);
  await check('material-replayed');
  await undo();await undo();

  await run({op:'set',target:'texture.color',value:'#ea19dc'},{op:'set',target:'texture.diameter',value:13},
    {op:'set',target:'texture.opacity',value:62},{op:'set',target:'texture.hardness',value:35},
    {op:'set',target:'texture.brush',value:true});
  before=await doc();await start();await pathOn(surface,curve);
  saved=await written(before.revision);
  const udim=await stop('texture-stroke','stroke');
  const tile=d=>d.paint.textureLayout.Porcelain.tiles.find(t=>t.number===1001);
  assert.notDeepEqual(tile(before),tile(saved));await check('udim-original');
  await undo();
  await run({op:'set',target:'texture.opacity',value:100},{op:'set',target:'texture.hardness',value:100});
  await page.setViewportSize({width:1480,height:920});
  await udim();
  assert.deepEqual(tile(saved),tile(await doc()));
  await check('udim-replayed');
  await undo();await page.setViewportSize({width:1600,height:960});

  await run({op:'set',target:'texture.pressure',value:'both'},{op:'set',target:'texture.hardness',value:55});
  before=await doc();await start();
  await pressureStroke(surface,curve.map(([x,y],i)=>[x,y,points[i][2]]));
  saved=await written(before.revision);
  const repeatPen=await stop('texture-pen','stroke');
  const pressurePath=JSON.parse(await fs.readFile(path.join(out,'texture-pen.json'),'utf8')).steps.find(s=>s.op==='stroke').value;
  assert.equal(pressurePath.pressure,'both');
  assert.ok(new Set(pressurePath.path.map(p=>p[3])).size>=3);
  assert.ok(pressurePath.path.at(-1)[3]>0,'release must preserve the last contact pressure');
  await undo();
  await run({op:'set',target:'texture.pressure',value:'none'},{op:'set',target:'texture.hardness',value:100});
  await page.setViewportSize({width:1480,height:920});
  await repeatPen();
  assert.deepEqual(tile(saved),tile(await doc()));
  await check('texture-pen-replayed');
  const tools=page.locator('.texture-pages:visible').first();
  await page.setViewportSize({width:1600,height:960});
  await tools.locator('[data-stroke-index] label').first().click({button:'right'});
  await page.getByRole('menuitem',{name:'在视口编辑蒙版'}).click();
  before=await doc();await start();await pathOn(surface,curve);
  saved=await written(before.revision);
  await tools.locator('[data-surface]:enabled').waitFor();
  assert.ok(tile(saved).layers.at(-1).mask);
  const repeatMask=await stop('texture-mask','stroke');
  await page.keyboard.press('Escape');
  await undo();await page.setViewportSize({width:1480,height:920});
  await repeatMask();
  assert.deepEqual(tile(saved),tile(await doc()));
  await check('texture-mask-replayed');
  await undo();
  await run({op:'set',target:'texture.brush',value:true});
  await undo();await page.setViewportSize({width:1600,height:960});
  await run({op:'set',target:'texture.opacity',value:73},{op:'set',target:'texture.hardness',value:42});
  // Each repair must be self-contained: clear the selected tool and donor,
  // change the view dimensions, then verify the actual per-channel asset IDs.
  const tool=tools.locator('select[aria-label="三维笔刷"]');
  await run({op:'set',target:'texture.tool',value:'path'},
    {op:'set',target:'texture.pattern.shape',value:'rain'},
    {op:'set',target:'texture.pattern.gravity',value:42},
    {op:'set',target:'texture.pattern.seed',value:918},
    {op:'assert',target:'texture.pattern.gravity',path:'value',equals:42});
  await tools.locator('[data-path] button',{hasText:'添加节点'}).click();
  await tool.selectOption('paint',{force:true});
  for(const mode of ['clone','smear','path']){
    before=await doc();
    await start();
    await tool.selectOption(mode,{force:true});
    const sync=tools.locator('details[data-sync]');
    if(!await sync.evaluate(e=>e.open))await sync.locator('summary').click();
    const rough=sync.locator('input[value="roughness"]');
    await rough.check();
    if(mode==='path'){
      await tools.locator('select[aria-label="路径图案"]').selectOption('stitch',{force:true});
    }
    if(mode==='clone'){
      const r=await surface.boundingBox();
      await page.keyboard.down('Alt');
      try{await page.mouse.click(r.x+r.width*.50,r.y+r.height*.40);}
      finally{await page.keyboard.up('Alt');}
      await page.locator('.udim-clone-source:visible').waitFor();
    }
    await pathOn(surface,curve);
    saved=await written(before.revision);
    const repair=await stop('texture-'+mode,'stroke');
    assert.notDeepEqual(tile(saved),tile(before));
    await undo();
    await rough.uncheck();
    await sync.locator('summary').click();
    await tool.selectOption('paint',{force:true});
    await page.setViewportSize({width:1480,height:920});
    await repair();
    assert.equal(await tool.inputValue(),mode);
    assert.equal(await rough.isChecked(),true);
    assert.deepEqual((await doc()).paint.textureLayout,saved.paint.textureLayout);
    await check('texture-'+mode+'-replayed');
    await undo();
    await rough.uncheck();
    await tool.selectOption('paint',{force:true});
    await page.setViewportSize({width:1600,height:960});
  }
  await run({op:'set',target:'texture.brush',value:false});

  console.log('M-01 关键帧、时间轴、数值、图层排序、物体变换、图像移动、自由笔触、多通道仿制、涂抹、路径与 Esc 中断通过');
  return cases;
}
