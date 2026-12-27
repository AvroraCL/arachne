import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import {createTestRun} from './test-run-directory.mjs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {nativeDemoProjectId} from '../demo-source.mjs';
import {defaultLibraryMaterial} from '../public/paint-library.mjs';
import {nativeModelSteps} from '../model-binding.mjs';
import {pythonExecutable} from './python-runtime.mjs';
import {findNode,workspaceNames} from '../public/workspace-state.mjs';
import {captureRenderPreset,updateDeliveryOptions} from '../public/paint-delivery-options.mjs';

const root=path.resolve(import.meta.dirname,'..');
await using runDirectory=await createTestRun('arachne-public-test-');
const data=runDirectory.path;
const env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
const windows=process.platform==='win32';
const python=pythonExecutable();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
let server,browser,base,log='';
async function waitFor(read,description){
  for(let i=0;i<600;i++){
    const value=await read();
    if(value)return value;
    await delay(200);
  }
  throw Error('等待超时：'+description);
}
async function start(blender){
  const socket=net.createServer();
  socket.listen(0,'127.0.0.1');
  await once(socket,'listening');
  const {port}=socket.address();
  await new Promise((resolve,reject)=>socket.close(error=>error?reject(error):resolve()));
  base='http://127.0.0.1:'+port;
  const entry=windows?['scripts/windows-workbench.mjs','start']:['server.mjs'];
  server=spawn(process.execPath,[...entry,'--port',String(port)],{
    cwd:root,env:{...env,ARACHNE_PYTHON:python,ARACHNE_BLENDER:blender},windowsHide:true
  });
  for(const stream of [server.stdout,server.stderr])stream.on('data',bytes=>{log=(log+bytes).slice(-8000);});
  await waitFor(async()=>await fetch(base+'/api/health').then(r=>r.ok,()=>{if(server.exitCode!==null)throw Error('本机服务提前退出：'+server.exitCode);return false;}),'本机服务');
}
async function stop(){
  if(!server||server.exitCode!==null||server.signalCode!==null)return;
  const done=once(server,'exit');
  if(windows){
    try{execFileSync('taskkill.exe',['/PID',String(server.pid),'/T','/F'],{windowsHide:true,stdio:'ignore',timeout:10000});}
    catch{server.kill();}
  }else server.kill('SIGTERM');
  await done;
}
async function api(route,input,expected=200){
  const r=await fetch(base+route,input===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','Origin':base},body:JSON.stringify(input)});
  const value=await r.json();
  assert.equal(r.status,expected,JSON.stringify(value));
  return value;
}
const project=id=>'/api/projects/'+id;
const paint=id=>project(id)+'/paint';
function snapshot(doc,tag){
  return fetch(base+paint(doc.id)+'?knownRevision='+doc.revision,{headers:tag?{'If-None-Match':tag}:{}});
}
const result=(id,job)=>waitFor(async()=>{
  const value=await api(project(id)+'/jobs/'+job.id);
  if(['failed','cancelled','interrupted'].includes(value.status)){
    const details=await fetch(base+project(id)+'/jobs/'+job.id+'/files/run.log').then(r=>r.text());
    throw Error((value.error||value.stage)+'\n'+details);
  }
  return value.status==='completed'&&value;
},job.type);
const preview=async doc=>result(doc.id,await api(paint(doc.id)+'/preview',{revision:doc.revision,requestId:randomUUID()},202));
try{
  execFileSync(process.execPath,['scripts/seed-native-demo.mjs'],{cwd:root,env,stdio:'inherit',timeout:180_000});
  const noBlender=path.join(data,'blender-unavailable'),blenderMarker=path.join(data,'blender-invoked');
  if(!windows)await fs.writeFile(noBlender,'#!/bin/sh\ntouch "$(dirname "$0")/blender-invoked"\nexit 42\n',{mode:0o700});
  const projectFolders=path.join(data,'projects');
  for(const id of ['broken-project','incomplete-project','invalid name'])
    await fs.mkdir(path.join(projectFolders,id));
  await fs.writeFile(path.join(projectFolders,'broken-project','project.json'),'{broken');
  await start(noBlender);
  const demo=await api(project(nativeDemoProjectId));
  const initialSnapshot=await snapshot(demo);
  const initialTag=initialSnapshot.headers.get('etag');
  assert.equal(initialSnapshot.status,200);
  assert.deepEqual(await initialSnapshot.json(),{document:null,jobs:[]});
  assert.ok(initialTag);
  const idleSnapshot=await snapshot(demo,initialTag);
  assert.equal(idleSnapshot.status,304);
  assert.equal(await idleSnapshot.text(),'');
  assert.deepEqual((await api('/api/projects')).map(item=>item.id),[demo.id]);
  assert.deepEqual(await api(project('broken-project'),undefined,422),{error:'工程文件损坏，无法打开'});
  assert.deepEqual(await api(project('incomplete-project'),undefined,404),{error:'找不到该工程'});
  const manifest=await api(project(demo.id)+'/viewport');
  assert.equal(manifest.status,'ready');
  assert.equal(manifest.metadata.uv_before,manifest.metadata.uv_after);
  assert.ok(manifest.metadata.mesh_count>=2);
  const errors=[],blenderRequests=[];
  async function browserPage(){
    browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    page.on('pageerror',error=>errors.push(error.message));
    page.on('request',request=>{
      if(/\/(?:render-view|render-session|cycles-session|cycles-devices)(?:\/|$)/.test(new URL(request.url()).pathname))blenderRequests.push(request.url());
    });
    page.on('console',message=>{if(message.type()==='error'&&message.text().includes('Shader Error'))errors.push(message.text());});
    return page;
  }
  let page=await browserPage();
  await page.goto(base+'/?project=broken-project');
  const welcome=page.locator('.project-welcome');
  await welcome.getByText('工程文件损坏，无法打开').waitFor();
  const recent=welcome.getByRole('button',{name:new RegExp(demo.name)});
  await recent.waitFor();
  await page.screenshot({path:path.join(data,'project-welcome.png')});
  await welcome.getByRole('button',{name:'全部工程',exact:true}).click();
  await page.locator('#open-project-dialog').waitFor();
  await page.keyboard.press('Escape');
  await recent.click();
  await page.waitForURL(url=>url.searchParams.get('project')===demo.id);
  await welcome.waitFor({state:'hidden'});
  console.log('PASS startup recovery and recent projects with an incomplete folder and a damaged project');
  try{await page.locator('.editor-viewport[data-state=ready]').first().waitFor({timeout:30000});}
  catch(error){throw Error(error.message+'\n'+errors.join('\n')+'\n'+(await page.locator('body').innerText()).slice(0,1800));}
  const viewport=page.locator('.editor-viewport[data-state=ready]').first();
  const render=page.getByRole('button',{name:'渲染预览',exact:true}).first();
  await page.getByRole('button',{name:'显示叠加层',exact:true}).first().click();
  await render.click();
  const canvas=viewport.locator('canvas').first();
  // The axis gizmo is a sibling of the viewport and still tracks navigation
  // when tracing is paused. Compare the frozen WebGL image, not the tool UI.
  const imageOptions={style:`
    .editor-viewport-stage > :not(.editor-viewport),
    .editor-viewport > :not(canvas) { opacity:0 !important; }
  `};
  const phase=value=>viewport.locator('xpath=self::*[@data-render-phase="'+value+'"]');
  try{
    await phase('ready').waitFor({timeout:90000});
  }catch(error){
    throw Error(error.message+'\n'+(await page.locator('.editor-preview-status').allTextContents()).join('\n')+'\n'+errors.join('\n'));
  }
  assert.ok(Number(await viewport.getAttribute('data-render-samples'))>1);
  const detailWidth=Number((await viewport.getAttribute('data-render-resolution')).split(' × ')[0]);
  const before=await canvas.screenshot(imageOptions);
  await page.getByRole('button',{name:'暂停路径追踪',exact:true}).first().click();
  await phase('paused').waitFor();
  const bounds=await canvas.boundingBox();
  await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
  await page.mouse.down({button:'middle'});
  await page.mouse.move(bounds.x+bounds.width*.61,bounds.y+bounds.height*.52,{steps:4});
  await page.mouse.up({button:'middle'});
  assert.deepEqual(await canvas.screenshot(imageOptions),before,'A paused trace must retain the previous image even when the camera moves');
  await page.getByRole('button',{name:'继续路径追踪',exact:true}).first().click();
  await phase('ready').waitFor({timeout:90000});
  let settled=await canvas.screenshot(imageOptions);
  assert.notDeepEqual(settled,before,'Resuming must trace the current camera');
  await viewport.evaluate(element=>{
    const frames=[];
    window.renderPhases=frames;
    new MutationObserver(()=>{
      const {renderPhase,renderResolution,renderSamples}=element.dataset;
      frames.push({phase:renderPhase,width:Number(renderResolution?.split(' × ')[0]),samples:Number(renderSamples)});
    }).observe(element,{attributes:true,attributeFilter:['data-render-phase','data-render-samples','data-render-resolution']});
  });
  for(const kind of ['orbit','pan','wheel']){
    await page.evaluate(()=>{window.renderPhases.length=0;});
    await page.mouse.move(bounds.x+bounds.width*.5,bounds.y+bounds.height*.5);
    if(kind==='wheel'){
      for(let i=0;i<3;i++)await page.mouse.wheel(0,-80);
      await page.waitForFunction(()=>window.renderPhases.some(f=>f.phase==='navigating'&&f.samples===0));
    }else{
      if(kind==='pan')await page.keyboard.down('Shift');
      await page.mouse.down({button:'middle'});
      await page.mouse.move(bounds.x+bounds.width*.58,bounds.y+bounds.height*.57,{steps:4});
      await phase('navigating').waitFor();
      assert.equal(Number(await viewport.getAttribute('data-render-samples')),0);
      assert.notDeepEqual(await canvas.screenshot(imageOptions),settled,`${kind} must display the changed camera before the mouse is released`);
      await page.mouse.up({button:'middle'});
      if(kind==='pan')await page.keyboard.up('Shift');
    }
    await phase('ready').waitFor({timeout:90000});
    const frames=await page.evaluate(()=>window.renderPhases.slice());
    assert.ok(frames.some(f=>f.phase==='navigating'&&f.width>0&&f.width<detailWidth&&f.samples===0),kind);
    assert.ok(frames.some(f=>f.phase==='sampling'&&f.width===detailWidth&&f.samples>1),kind);
    assert.ok(!frames.some(f=>f.phase==='waiting'||f.phase==='loading'),kind);
    const updated=await canvas.screenshot({...imageOptions,...(kind==='wheel'?{path:path.join(data,'path-traced-viewport.png')}:{})});
    assert.notDeepEqual(updated,settled,`${kind} must update the full-resolution trace`);
    settled=updated;
  }
  assert.deepEqual(blenderRequests,[]);
  await assert.rejects(fs.stat(blenderMarker),{code:'ENOENT'});
  assert.deepEqual(errors,[]);
  console.log('PASS progressive path tracing, orbit, pan, wheel zoom and pause/resume without starting Blender');
  // Finish the preview exercise before opening a different project. Otherwise
  // SwiftShader compiles a new scene while we measure dialog responsiveness.
  await page.getByRole('button',{name:'材质预览',exact:true}).first().click();
  await viewport.locator('xpath=self::*[@data-shading="material"]').waitFor();
  let doc=await api('/api/projects',{workflowType:'pbr_paint',name:'公开示例验收'},201);
  await page.keyboard.press('F3');
  const commands=page.locator('#command-picker');
  await commands.waitFor();
  await page.locator('#command-search').fill('open project');
  assert.equal(await commands.getByRole('option').count(),1);
  await page.screenshot({path:path.join(data,'command-picker.png')});
  await page.keyboard.press('Enter');
  const picker=page.locator('#open-project-dialog');
  const projectSearch=picker.locator('#project-search');
  await projectSearch.locator('xpath=self::*[not(@disabled)]').waitFor();
  assert.equal(await picker.getByRole('option').count(),2);
  assert.match(await picker.getByRole('option').first().textContent(),/公开示例验收/);
  assert.match(await picker.getByRole('option').last().textContent(),/当前工程/);
  assert.ok(await projectSearch.evaluate(node=>node===document.activeElement));
  await page.keyboard.press('ArrowDown');
  assert.match(await picker.locator('[aria-selected=true]').textContent(),/当前工程/);
  await projectSearch.fill('找不到的工程');
  assert.equal(await picker.getByRole('option').count(),0);
  assert.equal(await picker.getByRole('button',{name:'打开工程'}).isDisabled(),true);
  await projectSearch.fill(doc.id.slice(0,8).toUpperCase());
  assert.equal(await picker.getByRole('option').count(),1);
  await page.screenshot({path:path.join(data,'project-picker.png')});
  await page.keyboard.press('Enter');
  await page.waitForURL(url=>url.searchParams.get('project')===doc.id);
  await picker.waitFor({state:'hidden'});
  await page.keyboard.press('Control+o');
  await projectSearch.locator('xpath=self::*[not(@disabled)]').waitFor();
  await page.keyboard.press('Escape');
  await picker.waitFor({state:'hidden'});
  assert.equal(new URL(page.url()).searchParams.get('project'),doc.id);
  await page.keyboard.press('Control+k');
  await page.locator('#command-search').fill('修订号');
  await page.keyboard.press('Enter');
  const details=page.locator('#project-dialog');
  await details.waitFor();
  assert.equal(await details.locator('#project-detail-name').textContent(),doc.name);
  assert.equal(await details.locator('select').count(),0);
  await page.keyboard.press('Escape');
  console.log('PASS keyboard command search, recent project sorting, ID filtering, project switch and separate project details');
  await page.keyboard.press('F3');
  await page.locator('#command-search').fill('workspace layout');
  await page.keyboard.press('Enter');
  const layouts=page.locator('#workspace-layouts');
  await layouts.waitFor();
  assert.equal(await layouts.getByRole('img').count(),Object.keys(workspaceNames).length);
  assert.deepEqual(await layouts.locator('.workspace-layout-caption strong').allTextContents(),Object.values(workspaceNames));
  const [layoutDownload]=await Promise.all([page.waitForEvent('download'),layouts.locator('#export-workspace-layouts').click()]);
  const layoutFile=JSON.parse(await fs.readFile(await layoutDownload.path(),'utf8'));
  assert.equal(layoutFile.format,'arachne-workspaces');
  assert.deepEqual(Object.keys(layoutFile.layouts).sort(),Object.keys(workspaceNames).sort());
  const modeling=layoutFile.layouts.modeling;
  modeling.ratio=.67;
  modeling.second.first.editor='console';
  const layoutInput=layouts.locator('#workspace-layout-file');
  await layoutInput.setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from('{}')});
  await layouts.getByText('请选择受支持的阿拉克涅工作区布局文件').waitFor();
  assert.equal(await layouts.locator('#apply-workspace-layouts').isVisible(),false);
  await layoutInput.setInputFiles({name:'test-layout.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(layoutFile))});
  await layouts.getByText('预览 · test-layout.json').waitFor();
  assert.equal(await page.locator('.editor-area[data-editor=console]').count(),0);
  await page.screenshot({path:path.join(data,'workspace-layouts.png')});
  await layouts.locator('#apply-workspace-layouts').click();
  await layouts.waitFor({state:'hidden'});
  await page.locator('[data-area-id=side-top][data-editor=console]').waitFor();
  const workspaceRoot=page.locator('.area-layout > .area-split').first();
  assert.equal(await workspaceRoot.evaluate(node=>node.style.getPropertyValue('--area-ratio')),'0.67');
  await page.reload();
  await page.locator('[data-area-id=side-top][data-editor=console]').waitFor();
  assert.equal(await workspaceRoot.evaluate(node=>node.style.getPropertyValue('--area-ratio')),'0.67');
  assert.equal((await api(project(doc.id))).revision,doc.revision);
  console.log('PASS portable workspace layouts, validated import, explicit apply and persistence without changing the project');
  await page.locator('[data-area-mode=modeling]').click();
  await page.locator('.editor-viewport[data-state=ready]').first().waitFor();
  await page.keyboard.press('F3');
  await page.locator('#command-search').fill('渲染设置');
  await page.keyboard.press('Enter');
  const renderProperties=page.locator('.editor-area[data-editor=renderSettings]').first();
  await renderProperties.getByRole('tab',{name:'输出属性'}).click();
  const bookmarkPanel=renderProperties.locator('details').filter({has:page.locator('summary').getByText('相机书签',{exact:true})});
  await bookmarkPanel.locator('summary').click();
  const addShot=bookmarkPanel.getByRole('button',{name:'保存视口为新镜头'});
  await addShot.click();
  const firstShot=await waitFor(async()=>{
    const state=await api(project(doc.id));
    return state.paint.renderBookmarks?.[0];
  },'保存当前镜头');
  const shotName=bookmarkPanel.getByLabel('镜头名称');
  await shotName.fill('透视构图');
  await shotName.press('Enter');
  await waitFor(async()=>(await api(project(doc.id))).paint.renderBookmarks?.[0].name==='透视构图','重命名镜头');
  await page.locator('.editor-area[data-editor=viewport]').first().getByRole('button',{name:/顶视/}).click();
  await addShot.click();
  const secondShot=await waitFor(async()=>{
    const state=await api(project(doc.id));
    return state.paint.renderBookmarks?.[1];
  },'保存第二个镜头');
  assert.notDeepEqual(secondShot.camera,firstShot.camera);
  await bookmarkPanel.getByRole('button',{name:'相机书签',exact:true}).click();
  await page.getByRole('option',{name:'透视构图',exact:true}).click();
  const beforeLook=await api(project(doc.id));
  const inspectView=page.locator('.editor-area[data-editor=viewport]').first();
  await bookmarkPanel.getByRole('button',{name:'在视口查看',exact:true}).click();
  await inspectView.locator('[data-camera-frame]').waitFor();
  const seen=inspectView.locator('.editor-viewport canvas').first();
  const firstView=await seen.screenshot();
  // Viewing a bookmark leaves the output camera alone. Explicitly
  // activating a different camera in the viewport changes it once.
  const afterLook=await api(project(doc.id));
  assert.equal(afterLook.revision,beforeLook.revision);assert.deepEqual(afterLook.paint,beforeLook.paint);
  await inspectView.getByRole('button',{name:'视图',exact:true}).click();
  await page.getByRole('menuitem',{name:'摄像机'}).hover();
  await page.getByRole('menuitem',{name:secondShot.name,exact:true}).click();
  await waitFor(async()=>!(await seen.screenshot()).equals(firstView),'从视口切换已存机位');
  const activated=await waitFor(async()=>{
    const state=await api(project(doc.id));
    return state.revision>afterLook.revision&&state;
  },'从视图菜单激活第二个镜头');
  assert.equal(activated.revision,afterLook.revision+1);
  assert.deepEqual(activated.paint.renderCamera,secondShot.camera);
  assert.deepEqual(activated.paint.renderBookmarks,afterLook.paint.renderBookmarks);
  await renderProperties.getByRole('tab',{name:'摄像机属性',selected:true}).waitFor();
  await renderProperties.getByRole('tab',{name:'输出属性'}).click();
  await bookmarkPanel.getByRole('button',{name:'用作出图相机',exact:true}).click();
  doc=await waitFor(async()=>{
    const state=await api(project(doc.id));
    return JSON.stringify(state.paint.renderCamera)===JSON.stringify(firstShot.camera)&&state;
  },'应用工程出图相机');
  await bookmarkPanel.getByRole('button',{name:'当前出图相机',exact:true}).waitFor();
  await page.reload();
  const restoredProperties=page.locator('.editor-area[data-editor=renderSettings]').first();
  await restoredProperties.getByRole('button',{name:'当前出图相机',exact:true}).waitFor();
  assert.deepEqual((await api(project(doc.id))).paint.renderBookmarks,doc.paint.renderBookmarks);
  console.log('PASS multiple camera bookmarks, rename, render-camera activation and project reload');

  const beforeBaseEdit=doc;
  const baseSnapshot=await snapshot(beforeBaseEdit);
  const baseTag=baseSnapshot.headers.get('etag');
  await baseSnapshot.json();
  assert.equal((await snapshot(beforeBaseEdit,baseTag)).status,304);
  doc=await api(paint(doc.id)+'/commands',{revision:doc.revision,operations:[
    {op:'base',patch:{color:'#386d87',metallic:.2,roughness:.6,alpha:.8,emission:'#000000'}},
    {op:'baseChannels',patch:{normal:true,ao:true}},
    {op:'sceneCursor',position:[1,-.5,.25]},
    {op:'add',kind:'fill',patch:{name:'示例填充',values:{color:'#386d87',metallic:.2,roughness:.6}}}
  ]});
  const changedSnapshot=await snapshot(beforeBaseEdit,baseTag);
  assert.equal(changedSnapshot.status,200);
  assert.equal((await changedSnapshot.json()).document.revision,doc.revision);
  const baked=await preview(doc);
  assert.equal(Object.keys(baked.paintReport.files).length,8);
  assert.equal(baked.paintReport.protectedTexelsWritten,0);
  const archive=await result(doc.id,await api(paint(doc.id)+'/export-textures',{
    revision:doc.revision,previewId:baked.id,confirmed:true,requestId:randomUUID()
  },202));
  const zip=Buffer.from(await (await fetch(base+archive.packageUrl)).arrayBuffer());
  const zipPath=path.join(data,'textures.zip');
  await fs.writeFile(zipPath,zip);
  execFileSync(python,['-c',[
    'import hashlib,json,struct,sys,zipfile',
    'with zipfile.ZipFile(sys.argv[1]) as z:',
    ' r=json.loads(z.read("project-report.json"))',
    ' assert len(r["bake"]["files"]) == 8',
    ' for name,digest in r["fileSha256"].items():',
    '  data=z.read(name)',
    '  assert hashlib.sha256(data).hexdigest()==digest',
    '  if name.startswith("textures/"): assert struct.unpack(">II",data[16:24])==(4096,4096)'
  ].join('\n'),zipPath],{stdio:'inherit'});
  const reopened=await fetch(base+'/api/projects/paint-import',{method:'POST',headers:{'Content-Type':'application/zip'},body:zip});
  const restored=await reopened.json();
  assert.equal(reopened.status,201,JSON.stringify(restored));
  assert.deepEqual(restored.paint,doc.paint);
  const glb=Buffer.from(await (await fetch(base+manifest.modelUrl)).arrayBuffer());
  assert.equal(hash(glb),manifest.modelSha256);
  const exported=await result(doc.id,await api(paint(doc.id)+'/export-glb',{
    revision:doc.revision,previewId:baked.id,confirmed:true,requestId:randomUUID()
  },202));
  const response=await fetch(base+exported.glbUrl);
  assert.equal(response.headers.get('content-type'),'model/gltf-binary');
  const paintedGlb=Buffer.from(await response.arrayBuffer());
  assert.equal(hash(paintedGlb),exported.glbSha256);
  const originalJsonSize=glb.readUInt32LE(12),paintedJsonSize=paintedGlb.readUInt32LE(12);
  const original=JSON.parse(glb.subarray(20,20+originalJsonSize));
  const painted=JSON.parse(paintedGlb.subarray(20,20+paintedJsonSize));
  assert.deepEqual(painted.meshes,original.meshes);
  assert.deepEqual(painted.accessors,original.accessors);
  const originalBinary=glb.subarray(28+originalJsonSize);
  assert.deepEqual(paintedGlb.subarray(28+paintedJsonSize,28+paintedJsonSize+originalBinary.length),originalBinary);
  assert.equal(painted.asset.extras.arachne.uvSha256,manifest.metadata.uv_before);
  const maps=await page.evaluate(async url=>{
    const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
    const model=await new GLTFLoader().loadAsync(url);
    const material=model.scene.getObjectByName('Housing').material;
    return {
      transparent:material.transparent,
      color:material.color.getHexString(),opacity:material.opacity,
      metal:material.metalness,rough:material.roughness,emission:material.emissive.getHexString(),
      maps:[material.map,material.roughnessMap,material.metalnessMap,material.normalMap,material.aoMap,material.emissiveMap].map(Boolean)
    };
  },exported.glbUrl);
  // The eight baked channels above are uniform. glTF keeps their values as
  // factors and the neutral normal/AO channels cost no texture allocation.
  assert.deepEqual(maps,{transparent:true,color:'386d87',opacity:.8,metal:.2,rough:.6,
    emission:'000000',maps:Array(6).fill(false)});
  const lighting={preset:'soft',lightStrength:1.5,environmentStrength:1.1,rotation:33,environmentColor:'#a1a8bb'};
  const camera={projection:'orthographic',eye:[4,3,5],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:5};
  const preset=captureRenderPreset(updateDeliveryOptions({},{
    framing:'saved',width:384,height:272,samples:8,maxBounces:4,transparent:true
  }));
  doc=await api(paint(doc.id)+'/commands',{revision:doc.revision,operations:[
    {op:'renderCamera',camera},{op:'renderLighting',lighting},{op:'renderPreset',preset}
  ]});
  await page.goto(base+'/?project='+doc.id);
  await page.locator('.editor-viewport[data-state=ready]').first().waitFor();
  await page.getByText('渲染',{exact:true}).filter({visible:true}).first().click();
  await page.locator('#open-paint-render').click();
  await page.locator('#start-paint-render').click();
  const submitted=await waitFor(async()=>(
    await api(project(doc.id)+'/jobs')).find(job=>job.type==='paint-render'),'正式出图任务');
  const rendered=await result(doc.id,submitted);
  assert.equal(rendered.render.engine,'PATH_TRACING');
  assert.deepEqual(rendered.render.camera,camera);
  assert.deepEqual(rendered.render.lighting,lighting);
  assert.equal(rendered.render.revision,doc.revision);
  assert.equal(rendered.render.samples,8);
  assert.deepEqual(rendered.render.resolution,[384,272]);
  assert.equal(rendered.render.uvSha256,manifest.metadata.uv_before);
  assert.equal(rendered.render.textures.color,baked.paintReport.files['f_16xl_BaseColor.png']);
  await page.locator('#paint-render-download').waitFor();
  const download=await page.locator('#paint-render-download').getAttribute('href');
  assert.equal(download,rendered.renderUrl);
  const [file]=await Promise.all([page.waitForEvent('download'),page.locator('#paint-render-download').click()]);
  const imagePath=path.join(data,'formal-render.png');
  await file.saveAs(imagePath);
  const png=await fs.readFile(imagePath);
  assert.equal(hash(png),rendered.render.sha256);
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20),png[24],png[25]],[384,272,8,6]);
  execFileSync(python,['-c',[
    'from PIL import Image',
    'import sys',
    'im=Image.open(sys.argv[1])',
    'assert im.getchannel("A").getextrema() == (0,255)',
    'assert len({p[:3] for p in im.get_flattened_data() if p[3] == 255}) > 20'
  ].join('\n'),imagePath],{stdio:'inherit'});
  const dimmed={...lighting,lightStrength:0,environmentStrength:0};
  const changed=await api(paint(doc.id)+'/commands',{revision:doc.revision,operations:[
    {op:'update',id:doc.paint.layers[0].id,patch:{values:{color:'#913813',metallic:.2,roughness:.6}}},
    {op:'renderLighting',lighting:dimmed}
  ]});
  const cold=await result(doc.id,await api(paint(doc.id)+'/render',{
    revision:changed.revision,requestId:randomUUID(),useProjectCamera:true,
    settings:{width:384,height:272,samples:8,transparent:false}
  },202));
  assert.equal(cold.reusedPaintBake,undefined);
  assert.notEqual(cold.render.textures.color,rendered.render.textures.color);
  const dimmedPath=path.join(data,'formal-render-lights-off.png');
  const dimmedPng=Buffer.from(await (await fetch(base+cold.renderUrl)).arrayBuffer());
  assert.equal(dimmedPng[24],8);
  await fs.writeFile(dimmedPath,dimmedPng);
  execFileSync(python,['-c',[
    'from PIL import Image',
    'import sys',
    'a,b=(Image.open(p).convert("RGBA") for p in sys.argv[1:])',
    'assert b.getchannel("A").getextrema() == (255,255)',
    'lit=[p[:3] for p in a.get_flattened_data() if p[3]==255]',
    'dark=[q[:3] for p,q in zip(a.get_flattened_data(),b.get_flattened_data()) if p[3]==255]',
    'assert sum(map(sum,lit)) > sum(map(sum,dark))*2'
  ].join('\n'),imagePath,dimmedPath],{stdio:'inherit'});
  assert.deepEqual(blenderRequests,[]);
  await assert.rejects(fs.stat(blenderMarker),{code:'ENOENT'});
  console.log('PASS formal PNG from saved camera, project lighting and both fresh and reused 4K textures without starting Blender');
  doc=changed;
  await browser.close();
  browser=null;
  console.log('PASS web viewport, eight 4K textures and editable ZIP round trip without Blender');
  console.log('PASS Blender-free GLB with compact PBR factors and byte-identical mesh/UV buffers');

  const json=JSON.parse(glb.toString('utf8',20,20+glb.readUInt32LE(12)));
  const index=json.nodes.findIndex(node=>node.name==='Housing');
  assert.ok(index>=0);
  const steps=[{matrix:[1,0,0,0,0,1,0,0,0,0,1,0,.25,0,0,1],targets:[{id:index}]}];
  doc=await api(paint(doc.id)+'/model',{revision:doc.revision,modeling:{
    version:1,binding:manifest.key,modelSha256:manifest.modelSha256,steps,nativeSteps:nativeModelSteps(json,steps)
  }});
  assert.deepEqual((await api(project(doc.id))).modeling.steps,steps);
  const modeledCopy=await api(paint(doc.id)+'/save-copy',{revision:doc.revision,name:'建模副本'},201);
  assert.deepEqual(modeledCopy.modeling,doc.modeling);
  assert.deepEqual(modeledCopy.paint,doc.paint);
  assert.equal(modeledCopy.revision,0);

  const modeled=await preview(doc);
  assert.ok(modeled.paintReport.modelFingerprint);
  assert.equal(modeled.paintReport.uv_unchanged,true);
  const delivery=await result(doc.id,await api(paint(doc.id)+'/export',{
    revision:doc.revision,previewId:modeled.id,confirmed:true,requestId:randomUUID(),
    settings:{width:320,height:256,samples:2,device:'cpu'}
  },202));
  const delivered=Buffer.from(await (await fetch(base+delivery.packageUrl)).arrayBuffer());
  const deliveryPath=path.join(data,'delivery.zip');
  await fs.writeFile(deliveryPath,delivered);
  execFileSync(python,['-c',[
    'import hashlib,json,sys,zipfile',
    'with zipfile.ZipFile(sys.argv[1]) as z:',
    ' r=json.loads(z.read("project-report.json"))',
    ' assert {"model.glb", "materials.json", "render.png", "render-report.json", "projection-report.json"} <= set(r["fileSha256"])',
    ' assert r["delivery"]["render"]["engine"] == "PATH_TRACING"',
    ' assert not any(name.endswith(".blend") for name in z.namelist())',
    ' assert r["delivery"]["model"]["uvSha256"] == json.loads(z.read("materials.json"))["uvSha256"]',
    ' for name,digest in r["fileSha256"].items():',
    '  assert hashlib.sha256(z.read(name)).hexdigest()==digest'
  ].join('\n'),deliveryPath],{stdio:'inherit'});
  await assert.rejects(fs.stat(blenderMarker),{code:'ENOENT'});
  console.log('PASS native delivery of edited model with verified hashes and Blender unavailable');
  const libraryOrigin=await api('/api/projects',{workflowType:'pbr_paint',name:'资源库原始工程'},201);
  const resources=[['aluminum','Aluminum 7075','#627b90'],['primer','Matte Primer','#929171']];
  const librarySource=await api(paint(libraryOrigin.id)+'/commands',{revision:libraryOrigin.revision,operations:resources.map(([id,name,color])=>({
    op:'library',library:'materials',id,action:'create',patch:{name,graph:defaultLibraryMaterial({color,metallic:.7,roughness:.32})}
  }))});
  let personal=await api('/api/personal-library');
  for(const [id] of resources){
    const saved=await api('/api/personal-library/save',{revision:personal.revision,projectId:libraryOrigin.id,
      projectRevision:librarySource.revision,kind:'materials',resourceId:id});
    personal=saved.state;
  }
  const libraryTarget=await api('/api/projects',{workflowType:'pbr_paint',name:'资源库导入工程'},201);
  page=await browserPage();
  await page.goto(base+'/?project='+libraryTarget.id);
  await page.locator('.area-switch [data-area-mode=material]:enabled').click();
  const primary=page.locator('.editor-area[data-editor=library]').first();
  await primary.getByRole('button',{name:'资源库范围',exact:true}).click();
  await page.getByRole('option',{name:'个人',exact:true}).click();
  const shelf=primary.locator('.personal-shelf');
  const aluminum=shelf.getByRole('button',{name:'Aluminum 7075',exact:true});
  const primer=shelf.getByRole('button',{name:'Matte Primer',exact:true});
  await aluminum.waitFor();
  await aluminum.click();
  assert.equal(await aluminum.getAttribute('aria-pressed'),'true');
  await page.keyboard.press('End');
  assert.equal(await primer.evaluate(node=>document.activeElement===node),true);
  await aluminum.click();
  await shelf.getByRole('button',{name:'收藏资源',exact:true}).click();
  await shelf.getByRole('button',{name:'取消收藏',exact:true}).waitFor();
  const onlyFavorites=shelf.getByRole('button',{name:'仅显示收藏',exact:true});
  await onlyFavorites.click();
  assert.equal(await onlyFavorites.getAttribute('aria-pressed'),'true');
  await primer.waitFor({state:'hidden'});
  assert.equal(await shelf.locator('.personal-favorite-badge').count(),1);
  await onlyFavorites.click();
  await primer.waitFor();
  await shelf.getByRole('button',{name:'编辑个人资源',exact:true}).click();
  const resourceEditor=page.getByRole('dialog',{name:'编辑个人资源',exact:true});
  await resourceEditor.getByLabel('资源标签').fill('航空，金属，Metal，ＭＥＴＡＬ');
  await resourceEditor.getByRole('button',{name:'保存',exact:true}).click();
  await resourceEditor.waitFor({state:'hidden'});
  personal=await api('/api/personal-library');
  const tagged=Object.values(personal.items).find(item=>item.name==='Aluminum 7075');
  assert.deepEqual(tagged.tags,['航空','金属','Metal']);
  assert.equal(tagged.favorite,true);
  await primary.getByRole('searchbox',{name:'搜索资源'}).fill('航空 metal');
  await primer.waitFor({state:'hidden'});
  await aluminum.waitFor();

  await primary.getByRole('searchbox',{name:'搜索资源'}).fill('ＡＬＵ  7075');
  assert.equal(await shelf.locator('.library-tile').count(),1);
  await aluminum.dblclick();
  const imported=await waitFor(async()=>{
    const value=await api(project(libraryTarget.id));
    return Object.keys(value.paint.materials||{}).length===1&&value;
  },'从个人库双击导入');
  const [materialId]=Object.keys(imported.paint.materials);
  assert.notEqual(materialId,'aluminum');
  await shelf.waitFor({state:'hidden'});
  await primary.locator('[data-resource-id='+JSON.stringify(materialId)+']').dblclick();
  const applied=await waitFor(async()=>{
    const value=await api(project(libraryTarget.id));
    return value.paint.layers.some(layer=>layer.materialId===materialId)&&value;
  },'从项目库双击创建填充层');
  assert.equal(applied.paint.layers.length,1);
  assert.deepEqual((await api(project(libraryOrigin.id))).paint.materials,librarySource.paint.materials);
  assert.deepEqual(await api('/api/personal-library'),personal);
  console.log('PASS personal library favorites, tag search, keyboard focus and independent double-click import');
  await page.locator('.area-switch [data-area-mode=material]:enabled').waitFor();
  await page.keyboard.press('F3');
  await page.locator('#command-search').fill('后台任务');
  await page.keyboard.press('Enter');
  const monitor=page.locator('#task-monitor');
  await monitor.waitFor();
  await monitor.getByRole('button',{name:'进行中',exact:true}).click();
  const editedSnapshot=await snapshot(libraryTarget);
  assert.equal((await editedSnapshot.json()).document.revision,applied.revision);
  const beforeJob=await snapshot(applied);
  const jobsTag=beforeJob.headers.get('etag');
  assert.deepEqual(await beforeJob.json(),{document:null,jobs:[]});
  const running=await api(paint(libraryTarget.id)+'/render',{revision:applied.revision,requestId:randomUUID(),
    settings:{width:320,height:256,samples:128,device:'cpu'}},202);
  const taskPath=project(libraryTarget.id)+'/jobs/';
  const jobSnapshot=await snapshot(applied,jobsTag);
  assert.equal(jobSnapshot.status,200);
  const update=await jobSnapshot.json();
  assert.equal(update.document,null);
  assert.equal(update.jobs[0].id,running.id);
  const taskRow=monitor.locator('[data-job-id='+JSON.stringify(running.id)+']');
  await taskRow.waitFor();
  assert.deepEqual(await page.evaluate(()=>window.arachneNativeHost.prepareToCloseAsync()),{state:'jobs'});
  await monitor.getByRole('button',{name:'取消任务',exact:true}).click();
  await waitFor(async()=>(await api(taskPath+running.id)).status==='cancelled','取消后台出图');
  await monitor.getByRole('button',{name:'已中止',exact:true}).click();
  await taskRow.getByText('已取消').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.arachneNativeHost.prepareToCloseAsync()),{state:'ready'});
  const jobLog=path.join(data,'projects',libraryTarget.id,'jobs',running.id,'run.log');
  await fs.appendFile(jobLog,'TEST OLDEST\n'+'过程\n'.repeat(7000)+'TEST END\n');
  const tail=await api(taskPath+running.id+'/log');
  assert.equal(tail.truncated,true);
  assert.ok(Buffer.byteLength(tail.text)<=32768);
  assert.doesNotMatch(tail.text,/TEST OLDEST/);
  assert.match(tail.text,/TEST END/);
  await monitor.getByText('运行日志',{exact:true}).click();
  await monitor.getByText('显示日志末尾 32 KiB').waitFor();
  assert.match(await monitor.locator('pre').textContent(),/TEST END/);
  await page.screenshot({path:path.join(data,'task-monitor.png')});
  await monitor.getByRole('button',{name:'重试任务',exact:true}).click();
  const retried=await waitFor(async()=>(await api(project(libraryTarget.id)+'/jobs')).find(job=>job.retryOf===running.id),'重试后台出图');
  await monitor.locator('[data-job-id='+JSON.stringify(retried.id)+'][aria-pressed=true]').waitFor();
  await monitor.getByRole('button',{name:'取消任务',exact:true}).click();
  await waitFor(async()=>(await api(taskPath+retried.id)).status==='cancelled','取消验收任务');
  await page.keyboard.press('Escape');
  await monitor.waitFor({state:'hidden'});
  assert.deepEqual(errors,[]);
  console.log('PASS background task filters, bounded inline logs, cancellation and retry selection');
  const clipboardDocument='clipboard-source',clipboardLayer='clipboard-pixels',clipboardTarget='clipboard-target';
  const currentProject=await api(project(libraryTarget.id));
  const clipRect=[.125,.125,.625,.625],color='#248acf';
  const imageProject=await api(paint(libraryTarget.id)+'/commands',{revision:currentProject.revision,operations:[
    {op:'image',action:'create',documentId:clipboardDocument,patch:{name:'剪贴板来源'}},
    {op:'image',action:'addLayer',documentId:clipboardDocument,layerId:clipboardLayer,kind:'pixel'},
    {op:'image',action:'stroke',documentId:clipboardDocument,layerId:clipboardLayer,target:'pixels',
      stroke:{uv:true,rect:clipRect,opacity:1,color,erase:false}},
    {op:'image',action:'stroke',documentId:clipboardDocument,layerId:clipboardLayer,target:'mask',
      stroke:{uv:true,rect:[.25,.125,.3,.625],opacity:1,value:0}},
    {op:'image',action:'create',documentId:clipboardTarget,patch:{name:'剪贴板目标'}}
  ]});
  const clipResponse=await fetch(base+paint(libraryTarget.id)+'/image-clipboard',{method:'POST',
    headers:{Origin:base,'Content-Type':'application/json'},
    body:JSON.stringify({revision:imageProject.revision,documentId:clipboardDocument,layerId:clipboardLayer,rect:clipRect,
      polygon:[[.125,.125],[.625,.125],[.125,.625]]})});
  assert.equal(clipResponse.status,200,clipResponse.ok?'':await clipResponse.text());
  const cropped=Buffer.from(await clipResponse.arrayBuffer());
  assert.deepEqual([cropped.readUInt32BE(16),cropped.readUInt32BE(20)],[2048,2048]);
  const cropFile=path.join(data,'clipboard-lasso.png');
  await fs.writeFile(cropFile,cropped);
  execFileSync(python,['-c',[
    'from PIL import Image',
    'import sys',
    'with Image.open(sys.argv[1]) as im:',
    ' assert im.getpixel((100, 100)) == (36, 138, 207, 255)',
    ' assert im.getpixel((600, 100))[3] == 0',
    ' assert im.getpixel((1900, 1900))[3] == 0',
  ].join('\n'),cropFile],{stdio:'inherit'});
  await page.locator('[data-area-mode=drawing]').click();
  const imageEditor=page.locator('.editor-area[data-editor=image]').first();
  const imageCanvas=imageEditor.getByLabel('图像文档画布');
  await imageCanvas.waitFor();
  await imageEditor.getByRole('button',{name:'图像文档',exact:true}).click();
  await page.getByRole('option',{name:'剪贴板来源',exact:true}).click();
  await imageEditor.getByRole('button',{name:'矩形选区',exact:true}).click();
  const imageBounds=await imageCanvas.boundingBox();
  await page.mouse.move(imageBounds.x+imageBounds.width*.1,imageBounds.y+imageBounds.height*.1);
  await page.mouse.down();
  await page.mouse.move(imageBounds.x+imageBounds.width*.66,imageBounds.y+imageBounds.height*.67,{steps:5});
  await page.mouse.up();
  const selectedFrame=imageEditor.getByRole('button',{name:'适应选区',exact:true});
  await selectedFrame.click();
  const zoomedBounds=await imageCanvas.boundingBox(),stageBounds=await imageEditor.locator('.document-image-stage').boundingBox();
  assert.ok(zoomedBounds.width>imageBounds.width*1.6);
  assert.ok(Math.abs(zoomedBounds.x+zoomedBounds.width*.38-stageBounds.x-stageBounds.width/2)<2);
  assert.ok(Math.abs(zoomedBounds.y+zoomedBounds.height*.385-stageBounds.y-stageBounds.height/2)<2);
  await page.keyboard.press('Control+0');
  assert.ok(Math.abs((await imageCanvas.boundingBox()).width-imageBounds.width)<2);
  await page.keyboard.press('Control+Shift+0');
  assert.ok(Math.abs((await imageCanvas.boundingBox()).width-zoomedBounds.width)<2);
  await page.keyboard.press('Control+0');
  await page.keyboard.press('Control+c');
  const pastePixels=imageEditor.getByRole('button',{name:'粘贴为图像层',exact:true});
  await pastePixels.click();
  const inPlace=await waitFor(async()=>{
    const state=await api(project(libraryTarget.id));
    return state.paint.imageDocuments[clipboardDocument].layers.length===2&&state;
  },'选区原位粘贴');
  const imageLayer=inPlace.paint.imageDocuments[clipboardDocument].layers.at(-1);
  const imageAsset=inPlace.paint.assets[imageLayer.asset];
  assert.equal(imageLayer.scale,Math.max(imageAsset.width,imageAsset.height)/4096);
  assert.ok(Math.abs(imageLayer.x-.38)<.015);
  assert.ok(Math.abs(imageLayer.y-.385)<.015);
  await imageEditor.getByRole('button',{name:'图像文档',exact:true}).click();
  await page.getByRole('option',{name:'剪贴板目标',exact:true}).click();
  await pastePixels.click();
  const crossDocument=await waitFor(async()=>{
    const state=await api(project(libraryTarget.id));
    return state.paint.imageDocuments[clipboardTarget].layers.length===1&&state;
  },'跨文档粘贴');
  const pasted=crossDocument.paint.imageDocuments[clipboardTarget].layers[0];
  assert.deepEqual([pasted.x,pasted.y,pasted.scale,pasted.asset],[.5,.5,imageLayer.scale,imageLayer.asset]);
  assert.deepEqual(crossDocument.paint.imageDocuments[clipboardDocument].layers,inPlace.paint.imageDocuments[clipboardDocument].layers);
  assert.deepEqual(errors,[]);
  console.log('PASS fit selection, center the canvas, restore view and use the keyboard shortcut');
  console.log('PASS 4K selection copy, lasso transparency, original scale, same-document placement and cross-document paste');
  const [pngDownload]=await Promise.all([
    page.waitForEvent('download',{timeout:120000}),
    imageEditor.getByRole('button',{name:'导出当前图像 PNG',exact:true}).click()
  ]);
  assert.equal(pngDownload.suggestedFilename(),'剪贴板目标.png');
  const drawingPng=path.join(data,'drawing.png');
  await pngDownload.saveAs(drawingPng);
  execFileSync(python,['-c',[
    'from PIL import Image',
    'import sys',
    'with Image.open(sys.argv[1]) as im:',
    ' assert im.size == (4096, 4096) and im.mode == "RGBA"',
    ' assert im.info.get("srgb") == 0',
    ' assert im.getpixel((32, 32))[3] == 0',
    ' assert im.getpixel((int(.31*4096), int(.35*4096))) == (36, 138, 207, 255)',
    ' assert im.getpixel((int(.39*4096), int(.35*4096)))[3] == 0'
  ].join('\n'),drawingPng],{stdio:'inherit'});
  assert.equal((await api(project(libraryTarget.id))).revision,crossDocument.revision);
  console.log('PASS standalone 4K RGBA PNG download with color space and transparent mask');

  await imageEditor.getByRole('button',{name:'图像文档',exact:true}).click();
  await page.getByRole('option',{name:'剪贴板来源',exact:true}).click();
  await page.locator('[data-image-layer-id="'+clipboardLayer+'"] .document-layer-select').click();
  await imageCanvas.focus();
  await page.keyboard.press('Shift+m');
  const ellipseTool=imageEditor.getByRole('button',{name:'椭圆选区',exact:true});
  assert.equal(await ellipseTool.getAttribute('aria-pressed'),'true');
  const circleBounds=await imageCanvas.boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(circleBounds.x+circleBounds.width*.1,circleBounds.y+circleBounds.height*.1);
  await page.mouse.down();
  await page.mouse.move(circleBounds.x+circleBounds.width*.6,circleBounds.y+circleBounds.height*.42,{steps:5});
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const outline=imageEditor.locator('.area-selection-overlay[data-polygon]');
  await outline.waitFor({state:'attached'});
  await page.keyboard.press('Control+t');
  await outline.locator('xpath=self::*[@data-transforming]').waitFor({state:'attached'});
  await page.keyboard.press('Escape');
  assert.equal(await ellipseTool.getAttribute('aria-pressed'),'true');
  assert.equal(await outline.getAttribute('data-transforming'),null);
  await imageEditor.getByRole('button',{name:'填充蒙版',exact:true}).click();
  const ellipseMask=await waitFor(async()=>{
    const state=await api(project(libraryTarget.id));
    return state.paint.imageDocuments[clipboardDocument].layers[0].maskStrokes.find(stroke=>stroke.polygon?.length>100);
  },'椭圆蒙版填充');
  const [left,top,right,bottom]=ellipseMask.rect;
  assert.ok(Math.abs((right-left)-(bottom-top))<.002);
  assert.equal(ellipseMask.value,0);
  assert.deepEqual(errors,[]);
  console.log('PASS Shift circle marquee, selection after cancelled free transform and exact polygon mask fill');
  const maskThumb=page.locator('[data-image-layer-id="'+clipboardLayer+'"] .document-layer-mask');
  await maskThumb.click({modifiers:['Alt']});
  await imageEditor.locator('.editor-message').filter({hasText:/\s蒙版\s/}).waitFor();
  await imageCanvas.focus();
  await page.keyboard.press('Control+i');
  async function sourceLayer(){
    const state=await api(project(libraryTarget.id));
    return state.paint.imageDocuments[clipboardDocument].layers[0];
  }
  const invertedMask=await waitFor(async()=>{
    const layer=await sourceLayer();
    return layer.maskBase===0&&layer;
  },'反相图像蒙版');
  assert.ok(invertedMask.maskStrokes.every(stroke=>stroke.value===1));
  await maskThumb.click({button:'right'});
  await page.getByRole('menuitem',{name:'删除蒙版',exact:true}).click();
  await maskThumb.waitFor({state:'hidden'});
  const removedMask=await sourceLayer();
  assert.equal(removedMask.maskEnabled,false);
  assert.equal(removedMask.maskStrokes,undefined);
  assert.deepEqual(removedMask.strokes,invertedMask.strokes);
  await imageCanvas.focus();
  await page.keyboard.press('Control+z');
  await maskThumb.waitFor();
  assert.deepEqual(await sourceLayer(),invertedMask);
  assert.deepEqual(errors,[]);
  console.log('PASS isolated mask view, inversion shortcut, removal and undo');
  const beforeDuplicate=await api(project(libraryTarget.id));
  const sourceMaterial='document-copy-material';
  const boundDocument=await api(paint(libraryTarget.id)+'/commands',{revision:beforeDuplicate.revision,operations:[
    {op:'image',action:'bind',documentId:clipboardDocument,channel:'color',newLayerId:sourceMaterial}
  ]});
  const properties=page.locator('.editor-area[data-editor=imageProperties]').first();
  await properties.getByRole('button',{name:'定位材质图层 剪贴板来源',exact:true}).waitFor();
  await properties.getByRole('button',{name:'复制图像',exact:true}).click();
  const duplicate=await waitFor(async()=>{
    const state=await api(project(libraryTarget.id));
    const match=Object.entries(state.paint.imageDocuments).find(([,doc])=>doc.name==='剪贴板来源 副本');
    return match&&{state,id:match[0],image:match[1]};
  },'复制整张贴图');
  assert.deepEqual(duplicate.image,{...boundDocument.paint.imageDocuments[clipboardDocument],name:'剪贴板来源 副本'});
  assert.deepEqual(duplicate.state.paint.layers.find(l=>l.id===sourceMaterial).documentMaps,{color:clipboardDocument});
  const duplicateName=properties.getByRole('textbox',{name:'文档名称',exact:true});
  await page.waitForFunction(()=>document.querySelector('.editor-area[data-editor=imageProperties] input[aria-label="文档名称"]')?.value==='剪贴板来源 副本');
  await duplicateName.fill('独立试色贴图');
  await duplicateName.press('Enter');
  const editedDuplicate=await waitFor(async()=>{
    const state=await api(project(libraryTarget.id));
    return state.paint.imageDocuments[duplicate.id]?.name==='独立试色贴图'&&state;
  },'只修改副本名称');
  assert.deepEqual(editedDuplicate.paint.imageDocuments[clipboardDocument],boundDocument.paint.imageDocuments[clipboardDocument]);
  await page.reload();
  await page.locator('[data-area-mode=drawing]').click();
  await imageEditor.getByRole('button',{name:'图像文档',exact:true}).click();
  await page.getByRole('option',{name:'独立试色贴图',exact:true}).click();
  await page.locator('[data-image-layer-id="'+clipboardLayer+'"] .document-layer-mask').waitFor();
  await imageCanvas.focus();
  console.log('PASS independent drawing document duplication with editable mask, original material binding and reopen');
  const copySource=await api(project(libraryTarget.id));
  const staleCopy=await api(paint(copySource.id)+'/save-copy',{revision:copySource.revision-1,name:'旧修订副本'},409);
  assert.equal(staleCopy.currentRevision,copySource.revision);
  await page.keyboard.press('Control+Shift+s');
  const copyDialog=page.getByRole('dialog',{name:'另存为工程'});
  await copyDialog.waitFor();
  assert.ok((await copyDialog.getByLabel('工程名称').inputValue()).endsWith('副本'));
  await copyDialog.getByLabel('工程名称').fill('独立绘制副本');
  await copyDialog.getByRole('button',{name:'另存并打开'}).click();
  await copyDialog.waitFor({state:'hidden'});
  const copyProjectId=new URL(page.url()).searchParams.get('project');
  assert.notEqual(copyProjectId,copySource.id);
  const copy=await api(project(copyProjectId));
  assert.equal(copy.name,'独立绘制副本');
  assert.equal(copy.revision,0);
  assert.deepEqual(copy.paint,copySource.paint);
  assert.deepEqual(copy.source,copySource.source);
  assert.deepEqual(await api(project(copyProjectId)+'/jobs'),[]);
  const copiedPng=await fetch(base+paint(copyProjectId)+'/assets/'+imageLayer.asset);
  assert.equal(copiedPng.status,200);
  assert.equal(hash(Buffer.from(await copiedPng.arrayBuffer())),imageLayer.asset);
  await api(paint(copyProjectId)+'/commands',{revision:copy.revision,operations:[
    {op:'image',action:'removeMask',documentId:clipboardDocument,layerId:clipboardLayer}
  ]});
  assert.deepEqual(await api(project(copySource.id)),copySource);
  await page.reload();
  await page.locator('#project-detail-name').filter({hasText:'独立绘制副本'}).waitFor({state:'attached'});
  await page.goto(base+'/?project='+copySource.id);
  assert.deepEqual(errors,[]);
  console.log('PASS separate Save As copy with source revision guard, byte-identical assets and independent edits');
  const pngMaps=JSON.parse(execFileSync(python,['-c',[
    'import base64, io, json',
    'from PIL import Image',
    'pixels=[("BaseColor",(28,126,212,255)),("Roughness",(72,72,72,255)),("NormalGL",(128,128,255,255)),("Opacity",(255,255,255,160)),("AO",(72,72,72,255))]',
    'output={}',
    'for name,rgba in pixels:',
    ' buf=io.BytesIO();Image.new("RGBA",(16,16),rgba).save(buf,format="PNG")',
    ' output[name]=base64.b64encode(buf.getvalue()).decode()',
    'print(json.dumps(output))'
  ].join('\n')],{encoding:'utf8'}));
  await page.reload();
  await page.locator('[data-area-mode=material]').click();
  const mapShelf=page.locator('.editor-area[data-editor=library]').first();
  const mapScope=mapShelf.getByRole('button',{name:'资源库范围',exact:true});
  await mapScope.click();
  await page.getByRole('option',{name:'当前项目',exact:true}).click();
  await mapShelf.getByRole('tab',{name:'材质',exact:true}).click();
  await mapShelf.getByRole('button',{name:'从贴图创建材质',exact:true}).click();
  const mapDialog=page.getByRole('dialog',{name:'从贴图创建材质',exact:true});
  const inputFiles=Object.entries(pngMaps).map(([channel,data])=>({
    name:'Panel_'+channel+'.png',mimeType:'image/png',buffer:Buffer.from(data,'base64')
  }));
  inputFiles.splice(2,0,{name:'invalid.png',mimeType:'image/png',buffer:Buffer.from('invalid')});
  const beforeFailedMaps=await api(project(libraryTarget.id));
  await mapDialog.getByLabel('导入材质贴图').setInputFiles(inputFiles);
  await mapDialog.getByRole('alert').filter({hasText:'无法读取贴图：invalid.png'}).waitFor();
  assert.deepEqual((await api(project(libraryTarget.id))).paint.assets,beforeFailedMaps.paint.assets);
  await mapDialog.getByLabel('导入材质贴图').setInputFiles(inputFiles.filter(file=>file.name!=='invalid.png'));
  await mapDialog.getByRole('status').filter({hasText:'已选择 5 张贴图'}).waitFor();
  assert.equal(await mapDialog.getByLabel('材质名称').inputValue(),'Panel');
  await mapDialog.getByRole('button',{name:'不透明度来源',exact:true}).click();
  await page.getByRole('option',{name:'Alpha 通道',exact:true}).click();
  await mapDialog.getByLabel('材质名称').fill('面板贴图材质');
  await mapDialog.getByRole('button',{name:'创建材质',exact:true}).click();
  await mapDialog.waitFor({state:'hidden'});
  const materialDoc=await api(project(libraryTarget.id));
  const [mapId,mapped]=Object.entries(materialDoc.paint.materials).find(([,item])=>item.name==='面板贴图材质');
  const imageNodes=mapped.graph.nodes.filter(node=>node.type==='image');
  assert.deepEqual(imageNodes.map(node=>node.params.colorSpace),['auto','linear','linear','linear','linear']);
  assert.equal(mapped.graph.links.find(link=>link.to.port==='alpha').from.port,'alpha');
  assert.equal(imageNodes.find(node=>node.id==='map-roughness').params.asset,imageNodes.find(node=>node.id==='map-ao').params.asset);
  const materialTile=mapShelf.getByRole('button',{name:'面板贴图材质',exact:true});
  assert.equal(await materialTile.getAttribute('aria-pressed'),'true');
  await materialTile.dblclick();
  await waitFor(async()=>(await api(project(libraryTarget.id))).paint.layers.some(layer=>layer.materialId===mapId),'应用贴图材质');
  console.log('PASS PBR map grouping, typed node links and applying the generated material');

  await page.addInitScript(()=>{
    window.arachneDesktop=Object.freeze({notifyProject(){}});
  });
  await page.reload();
  await page.getByRole('button',{name:'设置',exact:true}).click();
  const settings=page.locator('#settings-dialog');
  await settings.waitFor();
  const search=settings.getByRole('combobox',{name:'搜索设置或快捷键'});
  await search.fill('撤销');await search.press('Enter');
  const limit=settings.getByRole('spinbutton',{name:'历史记录上限'});
  assert.equal(await limit.evaluate(input=>input===document.activeElement),true);
  await settings.getByRole('tab',{name:'界面'}).click();
  await settings.getByRole('button',{name:'界面密度',exact:true}).click();
  await page.getByRole('option',{name:'舒适',exact:true}).click();
  await settings.getByRole('button',{name:'保存设置',exact:true}).click();
  await settings.waitFor({state:'hidden'});
  assert.equal(await page.locator('html').getAttribute('data-ui-density'),'comfortable');
  const saved=await api('/api/desktop-settings');
  assert.equal(saved.revision,1);
  assert.equal(saved.settings.preferences.density,'comfortable');
  assert.equal((await api('/api/desktop-settings',{revision:0,settings:saved.settings},409)).currentRevision,1);
  await page.locator('[data-area-mode=modeling]').click();
  const desktopView=page.locator('.editor-area[data-area-id=main][data-editor=viewport]');
  await desktopView.locator('.editor-viewport[data-state=ready]').waitFor();
  await page.locator('.editor-area[data-area-id=side-top]').getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('option',{name:'AI 控制台',exact:true}).click();
  await page.locator('[data-area-id=side-top][data-editor=console]').waitFor();
  await desktopView.getByRole('button',{name:'变换枢轴',exact:true}).click();
  await page.getByRole('option',{name:'活动元素',exact:true}).click();
  await page.locator('[data-area-mode=drawing]').click();
  assert.deepEqual(await page.evaluate(()=>window.arachneNativeHost.prepareToCloseAsync()),{state:'ready'});
  const profileLayout=await api('/api/desktop-layout');
  assert.equal(profileLayout.layout.activeWorkspace,'drawing');
  assert.equal(findNode(profileLayout.layout.modeling,'main').states.viewport.pivot,'active');
  assert.equal(findNode(profileLayout.layout.modeling,'side-top').editor,'console');
  const staleLayout=await api('/api/desktop-layout',{revision:profileLayout.revision-1,layout:profileLayout.layout},409);
  assert.equal(staleLayout.currentRevision,profileLayout.revision);

  const originalOrigin=base;
  await stop();
  await start(noBlender);
  assert.notEqual(base,originalOrigin);
  await page.goto(base+'/?project='+libraryTarget.id);
  await page.locator('html[data-ui-density=comfortable]').waitFor();
  assert.deepEqual(await api('/api/desktop-settings'),saved);
  await page.locator('[data-area-mode=drawing][aria-pressed=true]').waitFor();
  await page.locator('[data-area-mode=modeling]').click();
  await page.locator('[data-area-id=side-top][data-editor=console]').waitFor();
  await desktopView.locator('.editor-viewport[data-transform-pivot=active]').waitFor();
  assert.deepEqual(await api('/api/desktop-settings'),saved);

  console.log('PASS native preferences, active workspace, editor layout and pivot survive a new local service port');
}catch(error){console.error(log);throw error;}
finally{if(browser)await browser.close();await stop();}
