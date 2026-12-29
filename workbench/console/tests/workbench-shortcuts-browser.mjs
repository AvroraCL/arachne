// Exercise capture-phase listeners, native focus and default key actions without a user project.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER});
try{
  const page=await browser.newPage();
  await page.route('**/*',route=>{
    const name=new URL(route.request().url()).pathname.slice(1);
    if(!name)return route.fulfill({contentType:'text/html',body:`
      <script type="importmap">{"imports":{"three":"/three.module.js","three/addons/":"/addons/"}}</script>
      <div data-workspace="animation">
        <section class="editor-area" data-editor="timeline">
          <header class="area-header"><select><option>时间轴</option></select>
            <details class="area-menu"><summary>区域操作</summary></details></header>
          <canvas id="timeline" tabindex="0"></canvas>
        </section>
        <section class="editor-area" data-editor="scene"><button id="scene">场景</button></section>
        <section class="editor-area" data-editor="motion"><div role="toolbar"><button id="rig">绑定</button></div></section>
        <section class="editor-area" data-editor="viewport"><canvas id="view" tabindex="0"></canvas></section>
      </div>`});
    if(name==='composition-studio.css')return route.fulfill({contentType:'text/css',body:''});
    if(/^addons\/[\w/-]+\.js$/.test(name))return route.fulfill({contentType:'application/javascript',
      path:fileURLToPath(new URL('../node_modules/three/examples/jsm/'+name.slice(7),import.meta.url))});
    if(!/^[\w.-]+\.(m?js|wasm)$/.test(name))return route.abort();
    const base=name.startsWith('three.')?'../node_modules/three/build/':'../public/';
    return route.fulfill({path:fileURLToPath(new URL(base+name,import.meta.url)),
      contentType:name.endsWith('.wasm')?'application/wasm':'application/javascript'});
  });
  await page.goto('http://localhost/');
  await page.evaluate(async()=>{
    const {createSession}=await import('/animation-session.mjs');
    const {enhanceSelectMenu}=await import('/paint-select.mjs');
    const select=document.querySelector('select');
    enhanceSelectMenu(select);
    select.closest('.custom-select').classList.add('area-editor-picker');
    const animation={start:1,end:9,fps:24,tracks:[{kind:'object',target:'*',keys:[1,9].map(frame=>({
      frame,values:[frame,0,0,0,0,0,1,1,1],interpolation:'linear'
    }))}]};
    window.commands=[];
    const project={document:{id:'example',revision:1,paint:{animation}},subscribe:()=>()=>{},origin:()=>({}),
      commands:async items=>{commands.push(...items);}};
    window.project=project;
    window.session=createSession(project,()=>null,e=>{throw e;});
  });
  const press=async(selector,key)=>{
    await page.locator(selector).press(key);
    return page.evaluate(()=>commands.splice(0));
  };
  for(const [selector,key] of [['.custom-select-button','Delete'],['summary','Backspace'],['#scene','i']]){
    assert.deepEqual(await press(selector,key),[],selector+' must not edit timeline keys');
  }
  await press('#scene','ArrowRight');
  assert.equal(await page.evaluate(()=>session.frame),1);
  await press('summary','Space');
  assert.equal(await page.locator('details').evaluate(e=>e.open),true);
  assert.equal(await page.evaluate(()=>session.playing),false);
  await press('summary','Space');
  assert.equal((await press('#view','i')).length,1);
  assert.deepEqual(await press('#timeline','Delete'),[],'playhead alone cannot delete a key');
  await page.evaluate(()=>session.setSelection(new Set([JSON.stringify(['object','*',1,null])])));
  const [removed]=await press('#timeline','Delete');
  assert.deepEqual(removed.patch[0].remove,[1]);
  await page.locator('#view').focus();
  await page.locator('#timeline').hover();
  await page.keyboard.press('a');
  assert.equal(await page.evaluate(()=>session.selection.size),2);
  await page.keyboard.press('Alt+a');
  assert.equal(await page.evaluate(()=>session.selection.size),0);
  await page.locator('#timeline').focus();
  await page.locator('#scene').hover();
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.evaluate(()=>session.frame),1,'hovering the outliner should not seek');
  await page.locator('#rig').hover();
  await page.locator('#rig').press('ArrowDown');
  assert.equal(await page.evaluate(()=>session.frame),1,'property rail should keep its navigation keys');
  await page.mouse.move(0,0);
  console.log('PASS editor focus, area menus, timeline deletion and viewport insertion');
  await page.evaluate(async()=>{
    const {mountSheet}=await import('/animation-sheet.mjs');
    const host=document.createElement('div');
    document.getElementById('timeline').replaceWith(host);
    host.innerHTML='<style>.motion-side,.motion-wave{display:none}.motion-sheet{display:block;width:800px;height:240px}</style>';
    const sheet=mountSheet({host,tools:document.querySelector('header')},session,{object:[['X',0,-10,10]]});
    const detach=session.attach(sheet.sync);
    window.restoreKeys=()=>{
      const doc=structuredClone(project.document);
      doc.revision++;doc.paint.animation.tracks[0].keys[0].interpolation='bezier';
      project.document=doc;session.sync();session.seek(1);
    };
    restoreKeys();sheet.mode('ease');
    window.showKeys=()=>sheet.mode('sheet');
    window.closeSheet=()=>{sheet.dispose();detach();host.remove();};
  });
  const box=await page.locator('.motion-sheet').boundingBox();
  const startHandle=async()=>{
    const x=box.x+76+(box.width-76)*(.06+1/3)/1.12,y=box.y+box.height-16;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x,y-80,{steps:3});
  };
  for(const action of ['Shift+ArrowRight','restore','Escape','right','blur','commit']){
    await page.evaluate(()=>session.seek(1));
    await startHandle();
    if(action==='restore')await page.evaluate(()=>restoreKeys());
    else if(action==='right'){
      await page.mouse.down({button:'right'});
      await page.mouse.up({button:'right'});
    }
    else if(action==='blur')await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
    else if(action!=='commit')await page.keyboard.press(action);
    await page.mouse.up();
    const written=await page.evaluate(()=>commands.splice(0));
    if(action==='commit'){
      assert.equal(written.length,1);
      assert.equal(written[0].patch[0].keys[0].frame,1);
      assert.ok(written[0].patch[0].keys[0].ease[0]>.4);
    }else assert.deepEqual(written,[],action);
  }
  await page.evaluate(()=>showKeys());
  const selectBox=async(from,to,modifier)=>{
    const x=n=>box.x+box.width*(.06+(n-1)/8)/1.12;
    if(modifier)await page.keyboard.down(modifier);
    await page.mouse.move(x(from),box.y+31);await page.mouse.down();
    await page.mouse.move(x(to),box.y+55,{steps:3});await page.mouse.up();
    if(modifier)await page.keyboard.up(modifier);
    return page.evaluate(()=>[...session.selection].map(id=>JSON.parse(id)[2]));
  };
  assert.deepEqual(await selectBox(0.7,2),[1]);
  assert.deepEqual(await selectBox(8,9.3,'Shift'),[1,9]);
  assert.deepEqual(await selectBox(0.7,2,process.platform==='darwin'?'Meta':'Control'),[9]);
  await page.keyboard.press('Shift+d');
  await page.keyboard.press('3');
  assert.match(await page.locator('.motion-clock').textContent(),/复制.*\+3 帧/);
  await page.keyboard.press('Escape');
  assert.deepEqual(await page.evaluate(()=>[...session.selection].map(id=>JSON.parse(id)[2])),[9]);
  await page.keyboard.press('g');
  await page.keyboard.press('Delete');
  await page.mouse.click(box.x+160,box.y+60,{button:'right'});
  assert.deepEqual(await page.evaluate(()=>commands.splice(0)),[]);
  // Cancelling a drag must restore the old cursor and selection, even if
  // clicking a different diamond initially moved the cursor to its frame.
  const selected=await page.evaluate(()=>{
    session.seek(9);
    session.setSelection(new Set([JSON.stringify(['object','*',9,null])]));
    return [...session.selection];
  });
  await page.mouse.move(box.x+box.width*.06/1.12,box.y+42);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width*.3,box.y+42,{steps:3});
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(()=>[session.frame,[...session.selection],commands.splice(0)]),[9,selected,[]]);
  for(const key of ['a','i','x','Delete',null]){
    await page.evaluate(()=>{session.setSelection(new Set());session.seek(1);});
    const x=box.x+box.width*.06/1.12,y=box.y+42;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+box.width*.25/1.12,y,{steps:4});
    if(key)await page.keyboard.press(key);
    if(key&&key!=='a'){
      assert.deepEqual(await page.evaluate(()=>commands.splice(0)),[],key);
      await page.keyboard.press('Escape');
    }
    await page.mouse.up();
    const written=await page.evaluate(()=>commands.splice(0));
    if(key)assert.deepEqual(written,[],key);
    else{
      assert.equal(written.length,1);
      assert.deepEqual(written[0].patch[0].remove,[1]);
      assert.equal(written[0].patch[0].keys[0].frame,3);
    }
  }
  await page.evaluate(()=>closeSheet());
  console.log('PASS timeline drags cannot commit to a different key or selection after navigation, history restore or Escape');
  // Composition fields live in a shadow root. The document sees the transport div.
  await page.evaluate(async()=>{
    const {createStudio}=await import('/composition-studio.mjs');
    const {blankComposition}=await import('/composition-project.mjs');
    const {createNativeWorkbench}=await import('/native-workbench.mjs');
    const {installKeymap}=await import('/studio-keymap.mjs');
    const root=document.createElement('section');
    root.className='editor-area';root.dataset.editor='sequence';
    root.innerHTML='<header></header><main></main><button id="undo">撤销</button>';
    document.querySelector('[data-workspace]').append(root);
    root.querySelector('#undo').onclick=()=>commands.push('project undo');
    const studio=await createStudio(blankComposition(),()=>{});
    studio.mount({root,host:root.querySelector('main'),tools:root.querySelector('header'),state:{}},'sequence');
    window.native=createNativeWorkbench({window,document,status:()=>({state:'ready'})});
    const preferences={bindings:{},keymap:{'global.undo':'9'}};
    installKeymap(()=>preferences,()=>'animation');
  });
  const field=page.locator('.sequence-transport #frame');
  await field.focus();
  await field.selectText();
  await page.keyboard.press('9');
  const typed=await field.inputValue();
  const cut=await page.evaluate(()=>native.command('cut',{nativeEdit:true}));
  await page.evaluate(()=>native.command('undo'));
  const recorded=await page.evaluate(()=>commands.splice(0));
  assert.deepEqual(recorded,[]);
  assert.equal(cut,'native-text');
  assert.equal(typed,'9');
  assert.equal(await field.inputValue(),'1');
  await field.fill('0');
  assert.equal(await page.evaluate(()=>native.prepareToClose().state),'editing');
  await page.locator('#scene').focus();
  await page.evaluate(()=>native.command('undo'));
  assert.deepEqual(await page.evaluate(()=>commands.splice(0)),['project undo']);
  console.log('PASS native and remapped shortcuts preserve composition text editing');
  await page.reload();
  await page.evaluate(async()=>{
    const {createShaderEditor}=await import('/paint-shader-editor.mjs');
    const host=document.createElement('section');
    document.body.replaceChildren(host);
    const doc={id:'shader',revision:1,paint:{layers:[],base:{},assets:{}}};
    const editor=createShaderEditor({host,read:()=>doc,busy:()=>false,draft:()=>{}});
    editor.sync();
    host.querySelector('.shader-stage').style.cssText='width:600px;height:300px;overflow:hidden';
    window.historyKeys=[];
    host.addEventListener('keydown',e=>{
      if(!e.defaultPrevented&&(e.ctrlKey||e.metaKey)&&e.key==='z')historyKeys.push(e.shiftKey?'redo':'undo');
    });
  });
  const stage=page.locator('.shader-stage');
  await stage.focus();
  await stage.hover();
  await page.mouse.down({button:'middle'});
  assert.ok(await stage.evaluate(el=>el.hasAttribute('data-panning')));
  await page.keyboard.press('Control+z');
  assert.ok(!await stage.evaluate(el=>el.hasAttribute('data-panning')));
  await page.mouse.up({button:'middle'});
  assert.deepEqual(await page.evaluate(()=>historyKeys),[]);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await page.evaluate(()=>historyKeys),['undo']);
  console.log('PASS cancelling a shader gesture consumes only that undo');
}finally{await browser.close();}
