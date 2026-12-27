import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER});
try{
  const page=await browser.newPage({viewport:{width:1240,height:910}});
  await page.route('**/*',route=>{
    const name=new URL(route.request().url()).pathname.slice(1);
    if(!name)return route.fulfill({contentType:'text/html',body:`
      <script type="importmap">{"imports":{"three":"/three.module.js","three/addons/":"/addons/"}}</script>
      <style>#motion{position:absolute;left:860px;top:0}#motion main{width:330px;height:800px}header{height:32px}main{position:relative;width:840px;height:360px}#sequence main{height:180px}</style>
      <section id="composite" data-active-area><header></header><main></main></section>
      <section id="motion"><header></header><main></main></section>
      <section id="sequence"><header></header><main></main></section>`});
    if(name==='composition-studio.css')return route.fulfill({contentType:'text/css',
      path:fileURLToPath(new URL('../public/composition-studio.css',import.meta.url))});
    if(/^addons\/[\w/-]+\.js$/.test(name))return route.fulfill({contentType:'application/javascript',
      path:fileURLToPath(new URL('../node_modules/three/examples/jsm/'+name.slice(7),import.meta.url))});
    if(!/^[\w.-]+\.(m?js|wasm)$/.test(name))return route.abort();
    const base=name.startsWith('three.')?'../node_modules/three/build/':'../public/';
    return route.fulfill({path:fileURLToPath(new URL(base+name,import.meta.url)),
      contentType:name.endsWith('.wasm')?'application/wasm':'application/javascript'});
  });
  await page.goto('http://localhost/');
  await page.evaluate(async()=>{
    const {createStudio}=await import('/composition-studio.mjs');
    const {blankComposition}=await import('/composition-project.mjs');
    const data=blankComposition();
    window.project=data.project;
    project.length=100;
    project.layers=[{start:0,end:79,name:'字幕',text:'片段',color:'#ffffff',mask:'none',blend:'normal',keys:[]}];
    window.commits=[];
    window.studio=await createStudio(data,p=>commits.push(structuredClone(p)));
    for(const kind of ['sequence','composite','motion']){
      const root=document.getElementById(kind);
      window[kind+'Editor']=studio.mount({root,title:document.createElement('div'),host:root.querySelector('main'),
        tools:root.querySelector('header'),onChange(){},state:{}},kind);
    }
  });
  await page.waitForFunction(()=>document.querySelector('#composite .composition-area')?.shadowRoot.styleSheets.length>0);
  const drag=async(selector,delta)=>{
    const box=await page.locator(selector).first().boundingBox();
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+delta,y,{steps:4});
  };
  const restore=()=>page.evaluate(async()=>{
    const prior=structuredClone(project);
    prior.layers=[{...prior.layers[0],name:'还原的字幕',text:'原稿',keys:[]}];
    await studio.restoreProject(prior);
  });
  await drag('#stage .box',65);
  assert.equal(await page.evaluate(()=>project.layers[0].keys.length),1);
  await restore();
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(()=>commits),[]);
  assert.deepEqual(await page.evaluate(()=>project.layers[0].keys),[]);
  await drag('#timeline .trim.right',-84);
  await restore();await page.mouse.up();
  assert.deepEqual(await page.evaluate(()=>commits),[]);
  assert.equal(await page.evaluate(()=>project.layers[0].end),79);
  await drag('#stage .box',40);await page.mouse.up();
  assert.equal(await page.evaluate(()=>commits.length),1);
  const saved=await page.evaluate(()=>structuredClone(project.layers[0].keys));
  await drag('#stage .box',-50);
  await page.evaluate(()=>compositeEditor.dispose());
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(()=>project.layers[0].keys),saved);
  await drag('#timeline .trim.right',-84);await page.mouse.up();
  assert.equal(await page.evaluate(()=>commits.at(-1).layers[0].end),69);
  assert.deepEqual(await page.evaluate(()=>commits.at(-1).layers[0].keys),saved);
  console.log('PASS project restore cancels the old preview gesture before committing to another layer');
  const resetTrim=()=>page.evaluate(async()=>{
    const next=structuredClone(project);
    next.layers=[{name:'擦入',text:'标题',color:'#ffffff',start:0,end:79,blend:'normal',mask:'wipe',
      keys:[{frame:0,x:0},{frame:79,x:.5}],linear:true}];
    await studio.restoreProject(next);
  });
  await resetTrim();
  await drag('#timeline .trim.left',84);await page.mouse.up();
  await drag('#timeline .trim.right',-84);await page.mouse.up();
  const dragged=await page.evaluate(()=>structuredClone(project.layers[0]));
  assert.deepEqual([dragged.start,dragged.end],[10,69]);
  await resetTrim();
  for(const [name,value] of [['起始帧','11'],['结束帧','70']]){
    const field=page.locator('#motion').getByLabel(name,{exact:true});
    await field.fill(value);await field.press('Enter');
    await page.waitForFunction(()=>!studio.busy);
  }
  const typed=await page.evaluate(()=>structuredClone(project.layers[0]));
  assert.deepEqual(typed,dragged);
  console.log('PASS numeric trim preserves the same animated keys and mask progress as timeline handles');
  await page.evaluate(async()=>{
    const root=document.getElementById('composite');
    window.compositeEditor=studio.mount({root,title:document.createElement('div'),host:root.querySelector('main'),
      tools:root.querySelector('header'),onChange(){},state:{}},'composite');
    const next=structuredClone(project);
    next.layers=[{name:'旋转',text:'字幕',color:'#ffffff',start:0,end:99,blend:'normal',mask:'none',
      keys:[{frame:0,rotation:-80}],linear:true}];
    await studio.restoreProject(next);
  });
  await page.waitForFunction(()=>document.querySelector('#composite .composition-area')?.shadowRoot.styleSheets.length>0);
  const handle=await page.locator('#stage [data-handle=rot]').boundingBox();
  const stage=await page.locator('#stage').boundingBox();
  const x=handle.x+handle.width/2,y=handle.y+handle.height/2;
  await page.mouse.move(x,y);await page.mouse.down();
  await page.mouse.move(x,2*stage.y+stage.height-y,{steps:6});
  await page.mouse.up();
  const rotation=await page.evaluate(async()=>{
    const {sampleKeys}=await import('/composition-project.mjs'),layer=project.layers[0];
    return [sampleKeys(layer,studio.frame/2).rotation,sampleKeys(layer,studio.frame).rotation];
  });
  assert.ok(Math.abs(rotation[1]+100)<1,JSON.stringify(rotation));
  assert.ok(Math.abs(rotation[0]+90)<1);
  console.log('PASS crossing the angle boundary keeps the intended rotation and interpolated midpoint');
  const widths=await page.evaluate(async()=>{
    const {createComposition}=await import('/composition-engine.mjs');
    const {blankComposition}=await import('/composition-project.mjs');
    const {project:p,assets}=blankComposition();
    const title={name:'宽银幕',text:'Wide subtitle',color:'#ffffff',start:0,end:9,fontSize:.02,
      boxColor:'#ffffff',boxOpacity:1,blend:'normal',mask:'none',keys:[]};
    Object.assign(p,{width:3840,height:1080,layers:[title]});
    const engine=await createComposition(p,assets),widths=[];
    try{
      for(const scale of [.25,1]){
        const canvas=document.createElement('canvas');
        canvas.width=p.width*scale;canvas.height=p.height*scale;
        await engine.draw(1,canvas,scale===1);
        const ctx=canvas.getContext('2d');
        const row=ctx.getImageData(0,canvas.height/2,canvas.width,1).data;
        const bright=row.filter((value,i)=>i%4===0&&value>128).length;
        const box=engine.measureLayer(ctx,title,1,canvas.width,canvas.height);
        widths.push({pixels:bright/scale,box:box.width/scale});
      }
    }finally{engine.dispose();}
    return widths;
  });
  assert.ok(Math.abs(widths[0].pixels-widths[1].pixels)<=4,JSON.stringify(widths));
  assert.ok(Math.abs(widths[0].box-widths[1].box)<.01);
  console.log('PASS subtitle pixels and selection box match the full-resolution cover at preview scale');
  await page.evaluate(()=>{
    const other=document.createElement('section');
    other.className='app-toolbar';
    other.innerHTML='<button id="foreign">Other editor</button><input id="foreign-input">';
    document.body.append(other);
    for(const name of ['sequence','motion','composite']){
      const node=document.getElementById(name);
      node.classList.add('editor-area');node.tabIndex=0;
    }
  });
  await page.locator('#frame').fill('12');await page.locator('#frame').press('Enter');
  const before=await page.evaluate(()=>commits.length);
  await page.locator('#foreign').press('k');
  await page.waitForFunction(()=>!studio.busy);
  assert.equal(await page.evaluate(()=>commits.length),before);
  await page.locator('#foreign-input').press('Enter');
  assert.equal(await page.evaluate(()=>document.activeElement.id),'foreign-input');
  await page.locator('#composite').focus();
  await page.evaluate(()=>{
    for(const key of ['Process','k']){
      const event=new KeyboardEvent('keydown',{key,code:'KeyK',bubbles:true,cancelable:true});
      if(key==='k')event.preventDefault();
      document.activeElement.dispatchEvent(event);
    }
  });
  assert.equal(await page.evaluate(()=>commits.length),before);
  await page.locator('#composite').press('k');
  await page.waitForFunction(()=>!studio.busy);
  assert.equal(await page.evaluate(()=>commits.length),before+1);
  const snap=page.locator('#snap');
  const initialSnap=await snap.getAttribute('aria-pressed');
  await snap.press('Space');
  assert.notEqual(await snap.getAttribute('aria-pressed'),initialSnap);
  const prior=await page.evaluate(()=>{document.activeElement.blur();return studio.frame;});
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(()=>studio.frame),prior+1);
  console.log('PASS an active sequence leaves shortcuts in the focused app toolbar and Space activates the focused button');
}finally{await browser.close();}
