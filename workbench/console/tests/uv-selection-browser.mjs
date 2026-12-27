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
    window.normalTile=on=>{
      project.document.paint.textureLayout=on?{[material]:{size:1024,tiles:[{number:1001,maps:{normal:{asset:'f'.repeat(64)}}}]}}:{};
    };
    window.loadLayout=next=>{initial=next;project.document.source.reviewSource='point-contact';editor.sync();};
    const bridge={busy:()=>false,editMesh:async(_,request)=>{
      if(request.preview&&request.operation)return previewAtlas(request.operation);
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
  const model=unpack(bytes),out=writer(model.doc,model.bin);
  const vertices=[[.5,.5],[.1,.5],[.5,.1],[.9,.5],[.5,.9]];
  model.doc.scenes[0].nodes=[0];
  model.doc.meshes[0].primitives=[{material:0,attributes:{
    POSITION:out.attribute(vertices.flatMap(([u,v])=>[u,v,0]),'VEC3',5126),
    TEXCOORD_0:out.attribute(vertices.flat(),'VEC2',5126)
  },indices:out.attribute([0,1,2,0,3,4],'SCALAR',5125)}];
  const touching=out.finish(),layout=read(touching);
  let preview;
  await page.exposeFunction('previewAtlas',async operation=>preview=await evaluateMesh(touching,{operation,preview:true}));
  await page.evaluate(layout=>{
    Object.assign(scene,{mode:'edit',activeId:0,element:'edge',selectComponents:()=>true,
      readComponents:()=>({mode:'edge',node:0,parts:[{primitive:0,selected:[0,1]}]})});
    loadLayout(layout);
  },layout);
  const count=()=>page.locator('main').getAttribute('data-uv-count');
  assert.equal(await count(),'1');
  await keys('Control+p');
  await page.locator('.uv-atlas-dialog [type=submit]:enabled').click({timeout:4000});
  const [pack]=await page.evaluate(()=>operations.splice(0));
  assert.deepEqual(pack.selection,[[layout.layout[0].islands[0]]]);
  const part=read((await evaluateMesh(touching,{operation:pack})).bytes).layout[0];
  const corners=p=>p.corners.map(i=>p.vertices[i]);
  assert.deepEqual(corners(part),preview.coords[0].map(pair=>pair.map(Math.fround)));
  assert.deepEqual(corners(part).slice(3),corners(layout.layout[0]).slice(3));
  await page.evaluate(()=>normalTile(true));
  await keys('Control+p');
  const dialog=page.locator('.uv-atlas-dialog[open]'),transfer=dialog.locator('[name=transferTile]');
  const rotate=dialog.locator('[name=rotate]'),correct=dialog.locator('[name=correct]');
  assert.ok(await rotate.isDisabled()&&!await rotate.isChecked());
  assert.ok(await correct.isDisabled()&&!await correct.isChecked());
  assert.match(await dialog.textContent(),/保持法线方向/);
  await transfer.uncheck();
  assert.ok(await rotate.isEnabled()&&await rotate.isChecked());
  await correct.check();
  await transfer.check();
  assert.ok(!await correct.isChecked());
  await dialog.locator('[type=submit]:enabled').click({timeout:4000});
  const [safe]=await page.evaluate(()=>operations.splice(0));
  assert.deepEqual([safe.rotate,safe.correct,safe.transferTile],[false,false,true]);
  await page.evaluate(()=>normalTile(false));
  await keys('Control+p');
  assert.ok(await rotate.isEnabled()&&await rotate.isChecked());
  assert.ok(await correct.isEnabled()&&await correct.isChecked());
  await dialog.locator('footer [type=button]').click();
  console.log('PASS independent normal maps protect orientation without changing other tile preferences');
  await keys('Control+l');
  assert.equal(await count(),'3');
  for(const mode of ['3','4']){
    await keys(mode,'Control+l');
    assert.equal(await count(),'1');
  }
  console.log('PASS edge selection and atlas packing leave point-contact islands in place');
  await keys('g','0','.','1','Enter');
  const [slide]=await page.evaluate(()=>operations.splice(0));
  const shifted=await evaluateMesh(touching,{operation:slide});
  const actual=corners(read(shifted.bytes).layout[0]),before=corners(layout.layout[0]);
  assert.deepEqual(actual.slice(3),before.slice(3));
  assert.deepEqual(actual.slice(0,3),before.slice(0,3).map(([x,y])=>[Math.fround(x+.1),y]));
  console.log('PASS moving a whole island leaves the shared corner on the stationary island');
  const cancelled=await page.evaluate(async()=>{
    const {showArrangeDialog}=await import('/arrange-dialog.mjs');
    const host=document.querySelector('main'),uvSize=[8192,1024];
    const bounds=[[[.125,.25],[.1,.13]],[[.7,.8],[.4,.45]]];
    const checks=[];
    for(const axis of [0,1]){
      let current=null;
      showArrangeDialog({host,uv:true,uvSize,bounds,kind:'UV 岛',active:1,cursor:[0,0],snap:true,
        preview(k,moves){current=bounds[1][k][0]-(bounds[0][k][1]+moves[0]);},
        restore(){current=null;}});
      const dialog=document.querySelector('.arrange-dialog[open]');
      dialog.querySelector('[data-axis="'+axis+'"]').click();
      dialog.querySelector('[data-action=fixed]').click();
      checks.push(Math.round(current*uvSize[axis]*1000)/1000);
      dialog.querySelector('[name=cancel]').click();
      // Another dialog can open before the asynchronous close event fires.
      checks.push(current);
    }
    return checks;
  });
  assert.deepEqual(cancelled,[8,null,8,null]);
  console.log('PASS rectangular UV arrangement and immediate cancellation');
}finally{await browser.close();}
