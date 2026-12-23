// Light real-Chromium check for semantic UI Flow targets. The model state is
// deliberately mocked; no claim of geometry/UV equivalence is made here.
import assert from 'node:assert/strict';
import path from 'node:path';
import {launchRenderBrowser} from '../render-browser.mjs';

const browser=await launchRenderBrowser({executablePath:process.env.ARACHNE_BROWSER});
try{
  const page=await browser.newPage();
  const base='http://127.0.0.1',root=path.resolve(import.meta.dirname,'../public');
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==base)return route.abort();
    if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
    const file=path.resolve(root,u.pathname.slice(1));
    if(!file.startsWith(root+path.sep))return route.abort();
    return route.fulfill({path:file,contentType:file.endsWith('.wasm')?'application/wasm':'text/javascript'});
  });
  await page.goto(base);
  const r=await page.evaluate(async()=>{
    const {controls,recordFlow}=await import('/ui-controls.mjs');
    const {playFlow}=await import('/ui-flow.mjs');
    const {createContextActions}=await import('/area-chrome.mjs');
    const {createEditorSidebar}=await import('/editor-sidebar.mjs');
    const area=document.createElement('section');area.className='editor-area';area.dataset.editor='viewport';
    document.body.append(area);
    const ws=document.createElement('button');ws.dataset.areaMode='modeling';ws.textContent='modeling';area.append(ws);
    const modes=document.createElement('select');modes.dataset.flow='viewport.mode';
    for(const value of ['object','edit'])modes.add(new Option(value,value));
    area.append(modes);
    let revision=0,created=0,fieldWrites=0,focused=0,error=null;
    const model={id:'local-fixture',paint:{layers:[]},source:{material:null}};
    const project={document:model,scene:{selectedIds:[2]}};
    const menu=createContextActions('添加',e=>error=e.message);
    const add=document.createElement('button');add.dataset.flow='viewport.add';add.textContent='添加';
    add.onclick=()=>menu.open({clientX:100,clientY:100},null,[{label:'网格',flow:'viewport.add.mesh',children:[
      {label:'立方体',flow:'viewport.add.mesh.cube',run:()=>{created++;revision++;}}
    ]}]);
    menu.bindTrigger(add);area.append(add);
    let shown=false;
    const settings={tab:'tool',compact:false,width:280};
    const sidebar=createEditorSidebar({stage:area,id:'fixture-sidebar',label:'N panel',tabLabel:'Tabs',entries:[['item','项目'],['tool','工具']],
      settings,toggle:()=>{shown=!shown;refresh();},refresh,onChange:()=>{}});
    function refresh(){sidebar.sync(shown,true,false);}
    sidebar.pages.get('item').button.dataset.flow='viewport.sidebar.item';
    const details=document.createElement('details'),summary=document.createElement('summary');
    summary.textContent='变换';summary.dataset.flow='viewport.sidebar.transform';details.append(summary);sidebar.pages.get('item').body.append(details);
    const input=document.createElement('input');input.type='number';input.step='any';input.value='1';
    input.dataset.flow='viewport.item.2.position.x';details.append(input);
    input.onfocus=()=>{focused=project.scene.selectedIds[0];};
    input.onchange=()=>{if(focused===2&&project.scene.selectedIds[0]===2){fieldWrites++;revision++;}};
    refresh();
    const host=controls({areas:{name:'modeling'},read:()=>({...model,revision}),busy:()=>false,previewPending:()=>false,queue:()=>Promise.resolve(),
      project,layerSelection:()=>[]});
    const play=steps=>playFlow({version:1,steps},host,{signal:new AbortController().signal});
    const stop=recordFlow(host);
    const success=await play([{op:'click',target:'viewport.add.mesh.cube',writes:1},
      {op:'set',target:'viewport.item.2.position.x',value:.09,writes:1}]);
    const recording=stop();
    modes.value='edit';
    const wrongMode=await play([{op:'click',target:'viewport.add.mesh.cube',writes:1}]);
    modes.value='object';
    project.scene.selectedIds=[3];
    const wrongSelection=await play([{op:'set',target:'viewport.item.2.position.x',value:.12,writes:1}]);
    project.scene.selectedIds=[2];
    const changedAfterLocate=await playFlow({version:1,steps:[{op:'set',target:'viewport.item.2.position.x',value:.12,writes:1}]},host,
      {signal:new AbortController().signal,show:{before(){project.scene.selectedIds=[3];},after(){}}});
    return {success,recording,wrongMode,wrongSelection,changedAfterLocate,created,fieldWrites,focused,finalValue:input.value,error};
  });
  assert.equal(r.success.passed,true,JSON.stringify(r.success));
  assert.equal(r.created,1);
  assert.equal(r.fieldWrites,1);
  assert.equal(r.focused,2);
  assert.equal(r.finalValue,'0.09');
  assert.equal(r.error,null);
  assert.equal(r.wrongMode.passed,false);
  assert.match(r.wrongMode.error,/物体模式/);
  assert.equal(r.wrongSelection.passed,false);
  assert.match(r.wrongSelection.error,/单独选择/);
  assert.equal(r.changedAfterLocate.passed,false);
  assert.match(r.changedAfterLocate.error,/单独选择/);
  assert.ok(r.recording.script.steps.some(s=>s.op==='click'&&s.target==='viewport.add.mesh.cube'&&s.writes===1));
  assert.ok(r.recording.script.steps.some(s=>s.op==='set'&&s.target==='viewport.item.2.position.x'&&s.writes===1&&s.value===.09));
  console.log('PASS native context-action/flow routing, sidebar focus, wrong mode/selection, stale target and recorder (mock model)');
}finally{await browser.close();}
