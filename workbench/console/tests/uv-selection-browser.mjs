// Drive the real UV editor and apply its operations to a private three-instance mesh.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {unpack,writer} from '../mesh-glb.mjs';
import {evaluateMesh} from '../hard-surface.mjs';
import {readUVLayout} from '../mesh-uv.mjs';

const {doc,bin}=unpack(execFileSync(paintToolsExecutable(),['primitive-glb','cube','Box']));
doc.nodes.push({mesh:0,name:'Hidden'},{mesh:0,name:'Locked'});
doc.scenes[0].nodes.push(1,2);
const bytes=writer(doc,bin).finish(),material=doc.materials[0].name;
const read=(bytes,set=0)=>readUVLayout(unpack(bytes),material,set);
const copy=(await evaluateMesh(bytes,{operation:{type:'uvCopy',material,set:1}})).bytes;
const initial=read(copy);
const browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER});
try{
  const page=await browser.newPage();
  await page.route('**/*',route=>{
    const name=new URL(route.request().url()).pathname.slice(1);
    if(!name)return route.fulfill({contentType:'text/html',body:`
      <script type="importmap">{"imports":{"three":"/three.module.js"}}</script>
      <section class="editor-area" data-editor="uv" data-active-area>
        <header></header><main tabindex="0"><canvas></canvas></main><footer></footer><aside></aside>
      </section>`});
    if(!/^[\w.-]+\.(m?js|wasm)$/.test(name))return route.abort();
    const base=name.startsWith('three.')?'../node_modules/three/build/':'../public/';
    return route.fulfill({path:fileURLToPath(new URL(base+name,import.meta.url)),
      contentType:name.endsWith('.wasm')?'application/wasm':'application/javascript'});
  });
  await page.goto('http://localhost/');
  await page.evaluate(async({initial,material})=>{
    const {createUVEditor}=await import('/uv-editor.mjs');
    const get=s=>document.querySelector(s),stage=get('main'),signal=new AbortController().signal;
    // The modeler drops hidden and non-selectable objects before publishing its selection.
    window.scene={projectId:'uv',mode:'object',selectedIds:[],topologyState:'ready',
      selectMany(ids){this.selectedIds=ids.filter(i=>i===0);this.activeId=this.selectedIds[0];},
      selectComponents(){return false;}};
    const project={scene,document:{id:'uv',revision:1,paint:{},source:{format:'glb'}},origin:()=>({id:'uv',revision:1})};
    window.operations=[];
    const bridge={busy:()=>false,editMesh:async(_,request)=>{
      if(request.preview)return structuredClone({...initial,set:request.uvSet});
      operations.push(request.operation);
    }};
    const ctx={project,areaId:'uv',root:get('section'),state:{uvOptions:{link:true}},onChange(){},error(e){throw e;}};
    window.editor=createUVEditor({ctx,bridge,stage,canvas:get('canvas'),toolbar:get('header'),footer:get('footer'),
      hints:get('aside'),signal,material:()=>material,view:()=>({width:256,height:256,size:256,left:0,top:0}),
      handHeld:()=>false,showTiles:()=>false,resolution:()=>1024});
    stage.addEventListener('keydown',event=>{if(editor.keydown(event))event.preventDefault();});
    editor.sync();stage.focus();
  },{initial,material});
  const keys=async(...items)=>{for(const key of items)await page.keyboard.press(key);};
  await keys('a','g','1','Enter');
  const [operation]=await page.evaluate(()=>operations.splice(0));
  const moved=read((await evaluateMesh(copy,{operation})).bytes);
  assert.deepEqual(operation.changes.map(c=>c.node),[0]);
  assert.notDeepEqual(moved.layout[0],initial.layout[0]);
  assert.deepEqual(moved.layout.slice(1),initial.layout.slice(1));
  await page.evaluate(()=>{scene.mode='edit';scene.activeId=2;editor.sync();});
  await keys('a','g','1','Enter');
  assert.deepEqual(await page.evaluate(()=>operations.splice(0)),[]);
  console.log('PASS linked island transforms leave hidden, locked and rejected targets unchanged');
  await page.evaluate(async()=>{
    const {currentEditorCommands}=await import('/editor-commands.mjs');
    window.invoke=name=>currentEditorCommands().find(c=>c.name===name).invoke();
    scene.mode='object';
    invoke('移动 UV 时保持涂装');
    invoke('UV 2');
  });
  await keys('a','g','1','Enter');
  const [secondary]=await page.evaluate(()=>operations.splice(0));
  assert.equal(secondary?.set,1);
  const edited=await evaluateMesh(copy,{operation:secondary});
  assert.equal(edited.transfer,undefined);
  assert.deepEqual(read(edited.bytes),initial);
  assert.notDeepEqual(read(edited.bytes,1).layout[0],initial.layout[0]);
  assert.deepEqual(read(edited.bytes,1).layout.slice(1),initial.layout.slice(1));
  await page.evaluate(()=>invoke('UV 1（涂装）'));
  await keys('a','g','1','Enter','Escape');
  assert.deepEqual(await page.evaluate(()=>operations.splice(0)),[]);
  console.log('PASS secondary UDIM edits preserve the paint UV and the primary transfer preference');
}finally{await browser.close();}
