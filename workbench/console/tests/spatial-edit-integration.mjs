// Run from workbench/console after building the native kernel.
// Uses the real extension center, sandboxed panel, native CLI and GLB writer.
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {Box3,Plane,Vector3,Matrix4} from 'three';
import {createTestRun} from './test-run-directory.mjs';
import {savePluginSettings} from './plugin-settings-browser.mjs';
import {packDirectory} from '../extension-package.mjs';
import {meshWindow} from '../extension-mesh.mjs';
import {writer} from '../mesh-glb.mjs';
import {launchRenderBrowser} from '../render-browser.mjs';

// Indexed sloped panel with a UV split in the middle, a rear triangle and
// a second instance. Triangle pages continue beyond the last position row.
function fixture(){
  const doc={asset:{version:'2.0'},buffers:[{}],bufferViews:[],accessors:[],scene:0,
    scenes:[{nodes:[0,1]}],nodes:[
      {name:'Fold',mesh:0,rotation:[0,0,Math.sin(.12),Math.cos(.12)],scale:[1.3,.85,1.1]},
      {name:'Reference',mesh:0,translation:[.65,0,0]}],materials:[{name:'Ceramic'}]};
  const out=writer(doc,Buffer.alloc(0)),p=[],uv=[],groups=[],indices=[];
  for(let half=0;half<2;half++){
    const start=groups.length;
    for(let j=0;j<=30;j++)for(let i=0;i<=18;i++){
      const x=(i+half*18-18)/100,y=(j-15)/100;
      p.push(x,y,.22*x+.08*y+Math.max(0,Math.abs(x)-.12)*.9);
      uv.push(.01+half*.5+i*.48/18,.01+j*.89/30);
      groups.push(half&&i===0?j*19+18:groups.length);
      const k=start+j*19+i;
      if(i&&j)indices.push(k-20,k-19,k,k-20,k,k-1);
    }
  }
  const a=groups.length;
  p.push(-.08,-.08,-.12,.08,-.08,-.12,0,.08,-.12);
  uv.push(0,.91,.1,.91,.05,.99);
  indices.push(a,a+1,a+2);groups.push(a,a+1,a+2);
  doc.meshes=[{primitives:[{material:0,attributes:{
    POSITION:out.attribute(p,'VEC3',5126,{arachneVertexGroups:groups}),
    TEXCOORD_0:out.attribute(uv,'VEC2',5126)},indices:out.attribute(indices,'SCALAR',5125)}]}];
  return out.finish();
}

await using tmp=await createTestRun('spatial-edit-');
const data=tmp.path,env={...process.env,ARACHNE_SERVICE_STDIN:'1',ARACHNE_ALLOW_EXTERNAL_DATA:'1',
  ARACHNE_DATA_DIR:data,ARACHNE_USER_DATA_DIR:path.join(data,'user')};
const probe=net.createServer().listen(0,'127.0.0.1');
await once(probe,'listening');
const port=probe.address().port,base='http://127.0.0.1:'+port;
await new Promise(resolve=>probe.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  env,windowsHide:true,stdio:['pipe','inherit','inherit']});
const closed=once(server,'close');
const exe=path.resolve(process.platform==='win32'?'arachne.exe':'arachne');
const cli=async(...args)=>JSON.parse((await promisify(execFile)(exe,[...args,'--data-dir',data,'--json'],
  {env,windowsHide:true,timeout:120000,maxBuffer:8*1024**2})).stdout);
async function post(route,value){
  const binary=Buffer.isBuffer(value);
  const r=await fetch(base+route,{method:'POST',headers:{Origin:base,Connection:'close',
    'Content-Type':binary?'model/gltf-binary':'application/json'},body:binary?value:JSON.stringify(value)});
  if(!r.ok)throw Error(await r.text());
  return r;
}
const read=async id=>(await fetch(base+'/api/projects/'+id)).json();
async function geometry(id){
  const {revision}=await read(id);
  const r=await post('/api/projects/'+id+'/paint/model-glb',{revision});
  const file=path.join(data,'check.glb');
  await fs.writeFile(file,Buffer.from(await r.arrayBuffer()));
  return Promise.all([0,1].map(node=>meshWindow(file,{node,primitive:0},AbortSignal.timeout(10000))));
}
// Native edits may expand indexed rows. Compare ordered corners and their
// weld equivalence classes, independent of the numeric group IDs.
function topology(m){
  const ids=new Map();
  return m.triangles.flat().map(i=>{
    const id=m.groups?.[i]??i;
    if(!ids.has(id))ids.set(id,ids.size);
    return [ids.get(id),m.uv[i]];
  });
}
function verify([before,other],[after,reference],moves){
  assert.deepEqual(reference,other);
  assert.deepEqual(after.world,before.world);
  assert.deepEqual(topology(after),topology(before));
  const byRow=new Map(moves),matrix=new Matrix4().fromArray(before.world);
  const normal=new Vector3(-.22,-.08,1).transformDirection(matrix.clone().invert().transpose());
  const corners=before.triangles.flat(),result=after.triangles.flat();
  const point=(mesh,i)=>new Vector3(...mesh.positions[i]).applyMatrix4(matrix);
  // Independently intersect the center ray with the fixture's inclined plane.
  const center=new Box3().setFromPoints(before.positions.map((_,i)=>point(before,i))).getCenter(new Vector3());
  const eye=new Vector3().setFromSphericalCoords(1,Math.PI/2-.25,.32);
  const plane=new Plane(normal,0);
  center.addScaledVector(eye,-plane.distanceToPoint(center)/normal.dot(eye));
  const x=new Vector3(0,1,0).cross(normal).normalize().applyAxisAngle(normal,Math.PI/12);
  const y=normal.clone().cross(x);
  const inside=p=>{
    const d=p.sub(center);
    return Math.abs(d.dot(x))<=.085&&Math.abs(d.dot(y))<=.065&&Math.abs(d.dot(normal))<=.04;
  };
  let affected=0;
  before.triangles.forEach((t,j)=>{
    if(!t.some(i=>byRow.has(i)))return;
    affected++;
    assert.ok(t.every(i=>inside(point(before,i))));
    assert.ok(after.triangles[j].every(i=>inside(point(after,i))));
  });
  let copies=0;
  for(const [j,i] of corners.entries()){
    assert.deepEqual(after.positions[result[j]],byRow.get(i)?.map(Math.fround)??before.positions[i]);
    if(!byRow.has(i))continue;
    assert.ok(point(after,result[j]).sub(point(before,i)).distanceTo(normal.clone().multiplyScalar(.008))<1e-6);
    if(before.positions[i][0]===0)copies++;
  }
  assert.ok(copies>0&&moves.length<before.positions.length/2);
  assert.ok(before.triangles.at(-1).every(i=>!byRow.has(i)));
  const movedGroups=new Set(moves.map(([i])=>before.groups[i]));
  assert.ok(movedGroups.size<moves.length);
  assert.ok(before.groups.every((g,i)=>movedGroups.has(g)===byRow.has(i)));
  console.log('PASS',moves.length,'moves,',affected,'faces inside box, welded seam, ordered corners, UV, other instance, rear and untouched positions');
}

let browser,page;
const shots=process.env.AEP_SHOTS;
const shot=async(name,locator=page)=>{if(shots)await locator.screenshot({path:path.join(shots,name+'.png')});};
try{
  for(let i=0;i<200;i++){
    if(await fetch(base+'/api/health').then(r=>r.ok,()=>false))break;
    assert.ok(i<199&&server.exitCode===null);await delay(100);
  }
  const {id,revision}=await (await post('/api/projects/model-import?name=Fold.glb&projectTemplate=texture',fixture())).json();
  const original=await geometry(id);
  assert.ok(original[0].triangles.length>2048);
  const file=path.join(data,'spatial-edit.arcplugin');
  await fs.writeFile(file,await packDirectory(path.resolve('../../examples/plugins/spatial-edit')));
  const pkg=await cli('plugin','validate',file);
  assert.equal(pkg.kind,'aep');assert.equal(pkg.code_executed,false);
  browser=await launchRenderBrowser({executablePath:process.env.ARACHNE_BROWSER,
    args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  console.log('Browser',browser.version());
  const timeout=20000;
  page=await browser.newPage({viewport:{width:1480,height:940},locale:'en-US'});
  page.setDefaultTimeout(timeout);
  const errors=[],runs=[];
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
  page.on('request',req=>{
    if(!req.url().endsWith('/api/extensions')||req.method()!=='POST')return;
    const body=req.postDataJSON();
    if(body.command?.startsWith('spatial-edit.'))runs.push(body);
  });
  const open=async project=>{
    await page.goto(base+'/paint.html?project='+project);
    await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor({timeout:45000});
  };
  const settings=async()=>{
    await page.locator('#open-settings:enabled').click();
    await page.locator('#settings-tab-plugins').click();
  };
  await open(id);await settings();
  await page.locator('#extension-center input[type=file]').setInputFiles(file);
  const entry=page.locator('#extension-center [data-plugin="spatial-edit"]');
  await entry.locator('.extension-review .primary').click();
  await entry.locator('[aria-pressed=true]').click();
  await entry.locator('[aria-pressed=false]').waitFor();
  await assert.rejects(cli('plugin','run','spatial-edit.objects','--project',id));
  await entry.locator('[aria-pressed=false]').click();
  await entry.locator('[aria-pressed=true]').waitFor();
  await savePluginSettings(page);
  console.log('PASS installation, approval, disabled command rejected, re-enabled');
  const viewport=page.locator('.editor-area[data-editor=viewport]:visible').first();
  const tab=viewport.locator('[data-plugin-tab="aep.spatial-edit"]:visible').first();
  const dialog=page.locator('.extension-dialog'),panel=dialog.frameLocator('iframe');
  const el=id=>panel.locator('#'+id),click=id=>el(id).click(),fill=(id,x)=>el(id).fill(String(x));
  const state=async name=>{
    await panel.locator('#status[data-state="'+name+'"]').waitFor();
  };
  const hoverLanguage=async()=>{
    // A newly attached sandbox can lose the first pointer move. Re-enter
    // from a sibling so Chromium gets a fresh move. Never retry the toggle.
    const hovered=panel.locator('#lang:hover');
    const deadline=performance.now()+timeout;
    const remaining=()=>Math.max(1,Math.ceil(deadline-performance.now()));
    for(let windowMs=500;;windowMs*=2){
      await el('lang').hover({timeout:remaining()});
      try{
        await hovered.waitFor({timeout:Math.min(windowMs,remaining())});
        return;
      }catch(error){
        if(error.name!=='TimeoutError'||performance.now()>=deadline)throw error;
      }
      await el('load').hover({timeout:remaining()});
    }
  };
  const begin=async()=>{
    if(!await tab.isVisible())await viewport.locator('.model-sidebar-handle:visible').click();
    await tab.click();
    await dialog.locator('iframe').waitFor();
    await panel.locator('#load:enabled').waitFor();
    console.log('Panel',await el('status').textContent(),await el('stats').textContent());
    assert.equal(await el('objects').inputValue(),'0');
    assert.equal(await el('status').getAttribute('data-state'),'');
    assert.equal(await el('lang').textContent(),'中文');
    await hoverLanguage();
    await click('lang');
    await panel.locator('html[lang="zh-CN"] #lang').waitFor();
  };
  // Measure the real modal on both sides of the panel fetch. This exercises
  // a slow host independently of the speed of the local plugin backend.
  let loading;
  const inspectPanel=async route=>{
    if(route.request().postDataJSON()?.action==='panel')loading=await dialog.boundingBox();
    await route.continue();
  };
  await page.route('**/api/extensions',inspectPanel);
  await begin();
  await page.unroute('**/api/extensions',inspectPanel);
  assert.deepEqual(await dialog.boundingBox(),loading,'the panel must not recenter after the sandbox loads');
  assert.ok(runs.filter(r=>r.command==='spatial-edit.page').length>=2);
  const view=el('view'),bounds=await view.boundingBox();
  const placeBox=async()=>{
    await view.click();
    await panel.locator('#cancel:enabled').waitFor();
  };
  const x=bounds.x+bounds.width/2,y=bounds.y+bounds.height/2;
  const pose=()=>view.evaluate(()=>({yaw,pitch,pan,zoom,dragging:!!drag}));
  const initial=await pose();
  for(const button of ['left','right']){
    await page.mouse.move(x,y);await page.mouse.down({button});
    await page.mouse.move(x+22,y-15,{steps:4});
    const during=await pose();
    assert.ok(during.dragging);
    assert.notDeepEqual(during,{...initial,dragging:true});
    if(button==='left')await page.keyboard.press('Escape');
    else await view.evaluate(()=>window.dispatchEvent(new Event('blur')));
    await page.mouse.up({button});
    assert.ok(await dialog.isVisible(),'cancelling navigation must not dismiss the panel');
    assert.deepEqual(await pose(),initial);
    assert.ok(await el('cancel').isDisabled(),'cancelled drag must not place a box');
  }
  for(const button of ['left','right']){
    await page.mouse.move(x,y);await page.mouse.down({button});
    await page.mouse.move(x+22,y-15,{steps:4});await page.mouse.up({button});
    const committed=await pose();
    assert.ok(!committed.dragging);
    if(button==='left')assert.notEqual(committed.yaw,initial.yaw);
    else assert.notDeepEqual(committed.pan,initial.pan);
  }
  await page.mouse.wheel(0,-80);await click('fit');
  await placeBox();await fill('sizeX',1);
  assert.match(await el('stats').textContent(),/^0 /);
  assert.ok(await el('preview').isDisabled());
  await click('reset');await fill('sizeX',170);await fill('sizeY',130);await fill('sizeZ',80);
  await fill('tiltZ',15);await click('show');await click('show');
  await shot('01-box-zh',dialog);
  await click('editTab');await fill('lift',500);await state('error');
  assert.ok(await el('preview').isDisabled());
  await fill('lift',8);await state('draft');
  assert.equal(runs.filter(r=>r.command==='spatial-edit.move').length,0);
  await click('preview');await state('ready');await fill('turnZ',2);
  assert.ok(await el('apply').isDisabled());
  await fill('turnZ',0);await click('preview');await state('ready');
  page.once('dialog',d=>d.dismiss());
  await click('apply');await state('cancelled');
  assert.equal((await read(id)).revision,revision);
  assert.ok(!runs.some(r=>!r.preview));
  console.log('PASS paging, orbit, pan, zoom, empty and outgoing selection, parameter invalidation, dismissed host confirmation');
  await click('preview');await state('ready');await click('cancel');
  assert.ok(await el('apply').isDisabled());
  await placeBox();await click('editTab');await fill('lift',8);
  await click('preview');await state('ready');
  await el('objects').selectOption('1');
  assert.ok(await el('apply').isDisabled());
  await click('load');await panel.locator('#load:enabled').waitFor();
  await placeBox();await click('editTab');await fill('lift',8);
  await click('preview');await state('ready');
  const other=await (await post('/api/projects/model-import?name=Other.glb&projectTemplate=texture',fixture())).json();
  await open(other.id);await begin();
  assert.ok(await el('apply').isDisabled());
  assert.equal((await read(other.id)).revision,other.revision);
  assert.equal((await read(id)).revision,revision);
  assert.ok(!runs.some(r=>!r.preview));
  console.log('PASS panel cancellation, model change and project switch invalidate approval');
  await open(id);await begin();
  await placeBox();await click('editTab');await fill('lift',8);
  await click('preview');await state('ready');
  await post('/api/projects/'+id+'/paint/commands',{revision,operations:[{op:'sceneCursor',position:[1,2,3]}]});
  page.once('dialog',d=>d.accept());
  await click('apply');await state('error');
  assert.equal((await read(id)).revision,revision+1);
  assert.deepEqual(await geometry(id),original);
  console.log('PASS native revision conflict, no mesh write');
  await dialog.locator('header button').click();
  await open(id);await begin();
  await placeBox();await fill('sizeX',170);await fill('sizeY',130);await fill('sizeZ',80);await fill('tiltZ',15);
  await click('editTab');await fill('lift',8);await click('preview');await state('ready');
  await shot('02-preview-zh',dialog);await shot('03-workbench');
  await click('lang');
  await panel.locator('html[lang="en"] #lang').waitFor();
  await shot('04-preview-en',dialog);
  const count=runs.length;
  page.once('dialog',d=>d.accept());
  await click('apply');await state('done');
  const writes=runs.slice(count).filter(r=>!r.preview);
  assert.equal(writes.length,1);assert.ok(writes[0].ifPreview);
  assert.deepEqual(writes[0].args,runs[count-1].args);
  assert.equal(writes[0].command,'spatial-edit.move');
  assert.equal((await read(id)).revision,revision+2);
  const edited=await geometry(id);
  verify(original,edited,writes[0].args.moves);
  await dialog.locator('header button').click();
  await cli('project','undo','--project',id);assert.deepEqual(await geometry(id),original);
  await cli('project','redo','--project',id);assert.deepEqual(await geometry(id),edited);
  const archive=path.join(data,'edited.arcd');
  await cli('project','save','--project',id,'--output',archive);
  await cli('plugin','remove','spatial-edit');
  await settings();
  await entry.getByRole('button',{name:/确认卸载|Confirm removal/}).click();
  await entry.waitFor({state:'detached'});
  assert.ok(!(await cli('plugin','list')).plugins.some(p=>p.id==='aep.spatial-edit'));
  const reopened=(await cli('project','open',archive)).project;
  assert.notEqual(reopened,id);
  await open(reopened);
  assert.deepEqual(await geometry(reopened),edited);
  assert.equal(await tab.count(),0);
  assert.deepEqual(errors,[]);
  console.log('PASS single token-bound commit, native undo/redo, save, uninstall and reopen without plugin');
}catch(error){
  if(page){
    const status=page.frameLocator('.extension-dialog iframe').locator('#status');
    if(await status.count())console.error(await status.textContent());
    await shot('failure');
  }
  throw error;
}finally{
  await browser?.close();server.stdin.end();await closed;
}
