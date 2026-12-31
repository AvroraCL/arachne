import {verifyOcean} from './ocean-render.mjs';
import {verifyTraceDecals} from './trace-decals.mjs';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import {createTestRun} from './test-run-directory.mjs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {launchRenderBrowser} from '../render-browser.mjs';
import {verifyRenderSandbox} from './render-browser-integration.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';

const root=path.resolve(import.meta.dirname,'..');
await verifyRenderSandbox();
await using runDirectory=await createTestRun('arachne-native-render-');
const data=runDirectory.path;
const marker=path.join(data,'blender-invoked'),probe=path.join(data,'blender-probe');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
// The Linux hosted runners compile path-tracing shaders in software.
// Keep startup, preview baking and cancellation on their usual deadlines.
const renderTimeout=process.platform==='linux'&&process.env.GITHUB_ACTIONS==='true'?240_000:90_000;
let server,browser,output='';
try{
  if(process.platform!=='win32')
    await fs.writeFile(probe,'#!/bin/sh\ntouch "$(dirname "$0")/blender-invoked"\nexit 42\n',{mode:0o700});
  const socket=net.createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const {port}=socket.address(),origin='http://127.0.0.1:'+port;
  await new Promise(resolve=>socket.close(resolve));
  server=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:root,windowsHide:true,env:{
    ...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_BLENDER:probe,
    ARACHNE_PYTHON:path.join(data,'missing-python')
  }});
  for(const stream of [server.stdout,server.stderr])stream.on('data',bytes=>output=(output+bytes).slice(-4000));
  async function until(check,timeout=90_000){
    const deadline=Date.now()+timeout;
    while(Date.now()<deadline){
      if(server.exitCode!==null)throw Error('工作台提前退出\n'+output);
      const value=await check();
      if(value)return value;
      await delay(100);
    }
    throw Error('等待工作台超时\n'+output);
  }
  async function api(route,input,expected=200){
    const options=input===undefined?{}:{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(input)};
    const response=await fetch(origin+route,{...options,signal:AbortSignal.timeout(20_000)});
    const result=await response.json();
    assert.equal(response.status,expected,JSON.stringify(result));
    return result;
  }
  await until(()=>fetch(origin+'/api/health').then(response=>response.ok,()=>false));
  const model=await api('/api/projects',{workflowType:'pbr_paint',modelTemplate:'cube',name:'内置渲染验收'},201);
  const route='/api/projects/'+model.id;
  const modelFile=path.join(data,'projects',model.id,'project.json');
  const persisted=JSON.parse(await fs.readFile(modelFile,'utf8'));
  persisted.paint.renderPreset={
    version:1,framing:'auto',width:160,height:128,samples:2,denoise:false,adaptive:true,noiseThreshold:.02,
    maxBounces:7,transparent:false,fileFormat:'PNG',bitDepth:8,renderPasses:['depth']
  };
  const stored=JSON.stringify(persisted);
  await fs.writeFile(modelFile,stored);
  const oldJob='legacy-cycles',oldJobFolder=path.join(path.dirname(modelFile),'jobs',oldJob);
  await fs.mkdir(oldJobFolder,{recursive:true});
  const oldJobFile=path.join(oldJobFolder,'job.json'),timestamp=new Date().toISOString();
  const oldJobRecord=JSON.stringify({id:oldJob,projectId:model.id,type:'paint-render',revision:model.revision,
    status:'failed',stage:'旧版出图失败',created:timestamp,updated:timestamp,paintSettings:{
      textureJobId:null,width:160,height:128,samples:2
    }});
  await fs.writeFile(oldJobFile,oldJobRecord);
  await fs.writeFile(path.join(oldJobFolder,'snapshot.json'),stored);
  const denied=await api(route+'/paint/render-retry',{revision:model.revision,jobId:oldJob,requestId:randomUUID()},400);
  assert.match(denied.error,/旧版渲染器.+重新出图/);
  assert.deepEqual(await fs.readdir(path.dirname(oldJobFolder)),[oldJob]);
  assert.equal(await fs.readFile(oldJobFile,'utf8'),oldJobRecord);
  const id='legacy-compatibility';
  const folder=path.join(data,'projects',id),original=path.join(folder,'原模型.BLEND');
  const fileData=Buffer.from('Legacy project format fixture');
  await fs.mkdir(folder);
  const legacy={...model,id,name:'旧模型验收',paint:{...model.paint,workingColorSpace:'srgb'},source:{...model.source,
    format:undefined,reviewSource:original,files:{[original]:hash(fileData)}}};
  const projectFile=path.join(folder,'project.json'),document=JSON.stringify(legacy);
  await fs.writeFile(original,fileData);
  await fs.writeFile(projectFile,document);
  const legacyRoute='/api/projects/'+id;
  assert.equal((await api(legacyRoute)).id,id);
  let legacyKey;
  for(const input of [undefined,{}]){
    const state=await api(legacyRoute+'/viewport',input,input===undefined?200:202);
    assert.equal(state.status,'failed');
    assert.match(state.error,/旧版 \.blend.+导出 GLB/);
    legacyKey=state.key;
  }
  await api('/api/cycles-devices',undefined,404);
  for(const operation of ['migrate-glb','render-view','render-session'])
    await api(legacyRoute+'/paint/'+operation,{revision:legacy.revision},404);

  // Prefer hardware rendering when available. Keep software WebGL available on CI hosts.
  browser=await launchRenderBrowser({executablePath:process.env.ARACHNE_BROWSER,args:['--enable-unsafe-swiftshader']});
  await verifyOcean(browser,origin);
  await verifyTraceDecals(browser,origin);
  let page=await browser.newPage({viewport:{width:1100,height:760}});
  const oldRequests=[];
  const recordOldRequests=request=>{
    if(/\/(cycles-devices|render-session|render-view|migrate-glb)$/.test(new URL(request.url()).pathname))
      oldRequests.push(request.url());
  };
  page.on('request',recordOldRequests);
  await page.goto(origin+'/?project='+id);
  const compatibility=page.getByRole('dialog',{name:'旧模型兼容性'});
  await compatibility.getByText(/旧版 \.blend/).waitFor();
  await compatibility.getByRole('button',{name:'知道了'}).click();
  assert.deepEqual(await fs.readFile(original),fileData);
  assert.equal(await fs.readFile(projectFile,'utf8'),document);

  const legacyCache=path.join(data,'viewport',legacyKey);
  await fs.mkdir(legacyCache,{recursive:true});
  await fs.copyFile(model.source.reviewSource,path.join(legacyCache,'model.glb'));
  const metadata=JSON.parse(await fs.readFile(path.join(path.dirname(model.source.reviewSource),'metadata.json'),'utf8'));
  const legacyMetadata=path.join(legacyCache,'metadata.json');
  const damagedMetadata='{"source_sha256":';
  await fs.writeFile(legacyMetadata,damagedMetadata);
  const unusable=await api(legacyRoute+'/viewport');
  assert.equal(unusable.status,'failed');
  assert.match(unusable.error,/旧版 \.blend.+导出 GLB/);
  assert.equal(await fs.readFile(legacyMetadata,'utf8'),damagedMetadata);
  assert.equal(await fs.readFile(projectFile,'utf8'),document);
  await fs.writeFile(legacyMetadata,JSON.stringify({...metadata,source_sha256:hash(fileData)}));
  assert.equal((await api(legacyRoute+'/viewport')).status,'ready');
  const changedFile=Buffer.from('Externally edited legacy model fixture');
  await fs.writeFile(original,changedFile);
  const cached=await api(legacyRoute+'/viewport');
  assert.equal(cached.status,'ready');
  assert.equal(cached.key,legacyKey);
  assert.ok((await api(legacyRoute+'/paint/render-objects')).materials.includes(model.source.material));
  assert.deepEqual(await fs.readFile(original),changedFile);
  assert.equal(await fs.readFile(projectFile,'utf8'),document);

  await fs.unlink(original);
  assert.equal((await api(legacyRoute+'/viewport')).status,'ready');
  await fs.writeFile(projectFile,JSON.stringify({...legacy,source:{...legacy.source,files:{}}}));
  for(const suffix of ['/viewport','/viewport/topology']){
    const state=await api(legacyRoute+suffix);
    assert.equal(state.status,'failed');
    assert.match(state.error,/旧版 \.blend.+导出 GLB/);
  }

  await page.close();
  page=await browser.newPage({viewport:{width:1100,height:760}});
  page.on('request',recordOldRequests);
  const {workspacePreset,leaves}=await import('../public/workspace-state.mjs');
  const layouts={activeWorkspace:'modeling',layerEditorVersion:2};
  const camera={projection:'perspective',eye:[3,2,3],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:3};
  for(const name of ['modeling','material']){
    const layout=layouts[name]=workspacePreset(name);
    const view=leaves(layout).find(area=>area.editor==='viewport');
    view.states.viewport={display:'cycles',projectViews:{[model.id]:{camera,cyclesPaused:true}}};
  }
  await page.addInitScript(layouts=>{
    if(localStorage.getItem('arachne-area-workspaces-v1'))return;
    localStorage.setItem('arachne-area-workspaces-v1',JSON.stringify(layouts));
    localStorage.setItem('arachne-cycles-viewport-v1',JSON.stringify({detailSamples:4,denoise:false}));
  },layouts);
  await page.goto(origin+'/?project='+model.id);
  const viewport=page.locator('.editor-viewport').first();
  await viewport.locator('xpath=self::*[@data-state="ready"][@data-shading="path-traced"]').waitFor();
  await page.getByRole('button',{name:'继续路径追踪',exact:true}).click();
  // A late texture update can restart sampling between two Playwright calls.
  // Read the finished frame and its visible counter in one browser turn.
  await page.waitForFunction(()=>{
    const view=document.querySelector('.editor-viewport');
    return view?.dataset.renderBackend==='path-tracer'&&view.dataset.renderPhase==='ready'&&
      view.dataset.renderSamples==='4'&&/4 \/ 4 采样/.test(view.closest('.editor-area').innerText);
  },null,{timeout:renderTimeout});
  async function job(action,input={}){
    const queued=await api(route+'/paint/'+action,{revision:model.revision,requestId:randomUUID(),...input},202);
    return until(async()=>{
      const current=await api(route+'/jobs/'+queued.id+'?waitMs=1000');
      assert.ok(!['failed','cancelled','interrupted'].includes(current.status),current.error);
      return current.status==='completed'&&current;
    },action==='render'?renderTimeout:undefined);
  }
  const baked=await job('preview');
  assert.deepEqual(await api(route+'/jobs/'+baked.id),baked);
  assert.equal(Object.keys(baked.paintReport.files).length,8);
  assert.deepEqual(baked.paintReport.resolution,[4096,4096]);
  const bakedViewport=await api(route+'/viewport');
  assert.equal(bakedViewport.textureRevision,model.revision);
  assert.equal(bakedViewport.textureUrl,baked.colorUrl);
  assert.equal(bakedViewport.textureCurrent,true);
  const rejected=await api(route+'/paint/render',{revision:model.revision,requestId:randomUUID(),
    settings:{renderPasses:['depth']}},400);
  assert.match(rejected.error,/内置出图不支持旧渲染设置：renderPasses/);
  const rendered=await job('render',{useProjectPreset:true,settings:{device:'cpu'}});
  assert.equal(rendered.render.engine,'PATH_TRACING');
  assert.deepEqual(rendered.progress,{phase:'sample',sample:2,total:2});
  assert.equal(rendered.paintSettings.maxBounces,7);
  assert.equal(rendered.paintSettings.renderPasses,undefined);
  assert.equal(await fs.readFile(modelFile,'utf8'),stored);
  assert.equal(rendered.reusedPaintBake?.jobId,baked.id);
  const response=await fetch(origin+rendered.renderUrl);
  assert.equal(response.status,200);
  const png=Buffer.from(await response.arrayBuffer());
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[160,128]);
  assert.equal(hash(png),rendered.render.sha256);
  const cli=path.join(path.dirname(paintToolsExecutable()),process.platform==='win32'?'arachne.exe':'arachne');
  const download=path.join(data,'render.png');
  const receipt=JSON.parse(execFileSync(cli,['render','status','--project',model.id,'--job',rendered.id,
    '--data-dir',data,'--output',download,'--json'],{encoding:'utf8',windowsHide:true}));
  assert.equal(route+'/jobs/'+rendered.id+'/files/'+receipt.downloadedArtifact,rendered.renderUrl);
  assert.deepEqual(await fs.readFile(download),png);
  const renderDialog=page.locator('#paint-render-dialog');
  await page.locator('details.paint-menu').filter({has:page.locator('#open-paint-render')}).locator('summary').click();
  await page.locator('#open-paint-render').click();
  assert.ok((await renderDialog.boundingBox()).width>=page.viewportSize().width-2);
  await renderDialog.locator('#paint-render-history').click();
  await renderDialog.locator('[data-job="'+oldJob+'"]').click();
  await renderDialog.locator('#paint-render-placeholder').filter({hasText:/旧版渲染器.+重新出图/}).waitFor();
  assert.equal(await renderDialog.locator('#paint-render-image').getAttribute('src'),null);
  assert.equal(await page.locator('#retry-paint-render').isVisible(),false);
  assert.equal(await page.locator('#start-paint-render').isEnabled(),true);
  await page.locator('#close-paint-render').click();
  const longRender=await api(route+'/paint/render',{revision:model.revision,requestId:randomUUID(),
    settings:{width:160,height:128,samples:4096,device:'cpu'}},202);
  const badge=page.locator('#render-background-status');
  const sampleInTitle=title=>Number(title?.match(/采样 (\d+) \/ 4096/)?.[1]??0);
  const firstSample=await until(async()=>sampleInTitle(await badge.getAttribute('title')),renderTimeout);
  await until(async()=>sampleInTitle(await badge.getAttribute('title'))>firstSample);
  await badge.click();
  const preview=renderDialog.locator('#paint-render-image');
  const live=async()=>preview.evaluate(img=>img.complete&&img.naturalWidth&&img.src.startsWith('blob:')?img.src:null);
  const firstFrame=await until(live);
  await until(async()=>{const url=await live();return url&&url!==firstFrame;});
  assert.match(await renderDialog.locator('#paint-render-samples').innerText(),/采样 \d+ \/ 4096/);
  assert.equal(await renderDialog.locator('#paint-render-download').getAttribute('href'),null);
  await renderDialog.locator('#paint-render-actual').click();
  assert.equal(await renderDialog.locator('#paint-render-zoom').innerText(),'100%');
  await renderDialog.locator('#paint-render-history').click();
  await renderDialog.locator('[data-job="'+rendered.id+'"]').click();
  assert.equal(await preview.getAttribute('src'),rendered.renderUrl);
  await renderDialog.locator('[data-job="'+longRender.id+'"]').click();
  await until(live);
  const [cancelResponse]=await Promise.all([
    page.waitForResponse(response=>new URL(response.url()).pathname===route+'/paint/render-cancel',{timeout:10_000}),
    renderDialog.locator('#cancel-paint-render').click()
  ]);
  assert.equal((await cancelResponse.json()).status,'cancelled');
  await until(async()=>(await api(route+'/jobs/'+longRender.id)).status==='cancelled');
  await badge.waitFor({state:'hidden'});
  await preview.waitFor({state:'hidden'});
  assert.equal((await fetch(origin+route+'/jobs/'+longRender.id+'/preview')).status,204);
  assert.deepEqual(oldRequests,[]);
  await assert.rejects(fs.stat(marker),{code:'ENOENT'});
  console.log('PASS legacy compatibility, native viewport, eight 4K maps, PNG, browser sampling progress, and cancellation');
}finally{
  await browser?.close();
  if(server&&server.exitCode===null&&server.signalCode===null){
    const stopped=once(server,'exit');
    server.kill('SIGTERM');
    await stopped;
  }
}
