import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import {createTestRun} from './test-run-directory.mjs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron as electron} from 'playwright-core';
import {restoreWindowState} from '../release-support/windows/window-state.mjs';

const [executable,appFolder]=process.argv.slice(2);
if(!executable)throw Error('Specify the packaged desktop executable');
const suppliedProfile=process.env.ARACHNE_DESKTOP_TEST_PROFILE;
await using runDirectory=suppliedProfile?null:await createTestRun('阿拉克涅 桌面验收-');
const profile=suppliedProfile?path.resolve(suppliedProfile):runDirectory.path;
await fs.mkdir(profile,{recursive:true});
const screenshots=process.env.ARACHNE_DESKTOP_SCREENSHOTS;
const env={...process.env,ARACHNE_USER_DATA_DIR:profile,ARACHNE_BLENDER:path.join(profile,'missing-blender'),
  ARACHNE_PYTHON:path.join(profile,'missing-python')};
delete env.ELECTRON_RUN_AS_NODE;
let desktop;
const limit=setTimeout(async()=>{
  console.error('Windows desktop verification timed out. Data:',profile);
  desktop?.process().kill();
  try{await runDirectory?.[Symbol.asyncDispose]();}finally{process.exit(1);}
},9*60*1000).unref();
async function waitFor(check,label){
  const deadline=Date.now()+120000;
  while(Date.now()<deadline){
    const value=await check();
    if(value)return value;
    await delay(200);
  }
  throw Error('Timed out: '+label);
}
async function launch(){
  console.log('Launching packaged desktop from',path.resolve(executable));
  desktop=await electron.launch({executablePath:path.resolve(executable),env,
    args:[...(appFolder?[path.resolve(appFolder)]:[]),
      ...(process.platform==='win32'?['--use-angle=swiftshader','--enable-unsafe-swiftshader','--force-device-scale-factor=1.25']:[])],
    timeout:60000});
  const page=await desktop.firstWindow({timeout:60000});
  console.log('Packaged desktop window created');
  page.on('response',async response=>{
    if(new URL(response.url()).pathname!=='/api/desktop-layout'||response.ok())return;
    const message=await response.text().catch(error=>error.message);
    console.error('Desktop layout request failed:',response.request().method(),response.status(),message);
  });
  await page.waitForURL(/127\.0\.0\.1:\d+\/paint\.html/, {timeout:30000});
  const setup=page.locator('dialog.extension-dialog').getByRole('button',{name:/进入工作台|Continue/});
  await setup.or(page.locator('#welcome-dialog[open]')).first().waitFor({timeout:30000});
  if(await setup.isVisible())await setup.click();
  try{await page.locator('.editor-viewport[data-state=ready]').first().waitFor({timeout:30000});}
  catch(error){
    const diagnostic=await page.evaluate(()=>({
      viewport:[...document.querySelectorAll('.editor-viewport')].map(item=>item.dataset.state),
      body:document.body.innerText.slice(0,1200)
    }));
    throw Error(error.message+'\n'+JSON.stringify(diagnostic));
  }
  await page.locator('#welcome-dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('#welcome-dialog').waitFor({state:'hidden'});
  return page;
}
async function close(){
  const exited=desktop.waitForEvent('close',{timeout:20000});
  await desktop.evaluate(({app})=>{setTimeout(()=>app.quit(),0);});
  await exited;
  desktop=null;
}
async function verifyUnresponsiveClose(page){
  // Wait for the disposable renderer to enter its blocking task. A timer
  // scheduled during first paint can fire well after the close request.
  const marker='stall-'+randomUUID();
  const started=page.waitForEvent('console',{predicate:m=>m.text()===marker,timeout:15000});
  await page.evaluate(token=>{setTimeout(()=>{
    console.log(token);
    const end=performance.now()+30000;while(performance.now()<end){}
  },0);},marker);
  await started;

  // Hold the dialog until the test has inspected it. Acknowledge cancel
  // after the main process has finished unwinding the close handler.
  const requestClose=()=>desktop.evaluate(({app,dialog,BrowserWindow})=>new Promise((resolve,reject)=>{
    const original=dialog.showMessageBox,win=BrowserWindow.getAllWindows()[0],start=Date.now();
    const timer=setTimeout(()=>{
      dialog.showMessageBox=original;
      reject(Error('No close warning after '+(Date.now()-start)+' ms'));
    },10000);
    dialog.showMessageBox=(_parent,options)=>{
      clearTimeout(timer);
      dialog.showMessageBox=original;
      resolve({elapsed:Date.now()-start,detail:options.detail,buttons:options.buttons,defaultId:options.defaultId});
      return new Promise(done=>app.once('ci-answer-close',response=>done({response})));
    };
    win.close();
  }));
  const first=await requestClose();
  assert.match(first.detail,/在 4 秒内没有响应/);
  assert.deepEqual(first.buttons,['继续工作','强制退出']);
  assert.equal(first.defaultId,0);
  assert.ok(first.elapsed>=3600&&first.elapsed<8500,JSON.stringify(first));
  const remaining=await desktop.evaluate(async({app,BrowserWindow})=>{
    if(!app.emit('ci-answer-close',0))throw Error('Missing close dialog');
    await new Promise(resolve=>setImmediate(resolve));
    return BrowserWindow.getAllWindows().length;
  });
  assert.equal(remaining,1);
  const second=await requestClose();
  assert.match(second.detail,/无法确认保存状态/);
  assert.deepEqual(second.buttons,first.buttons);
  const exited=desktop.waitForEvent('close',{timeout:16000});
  await desktop.evaluate(({app})=>{setImmediate(()=>app.emit('ci-answer-close',1));});
  await exited;
  desktop=null;
  console.log('PASS a stalled Windows renderer times out, cancellation keeps the window, and explicit force closes it');
}
try{
  let page=await launch();
  const origin=new URL(page.url()).origin;
  const seedId=new URL(page.url()).searchParams.get('project');
  const read=async route=>{
    const response=await page.request.get(new URL(route,page.url()).href,{timeout:35000});
    assert.equal(response.status(),200);
    return response.json();
  };
  assert.equal((await read('/api/health')).localOnly,true);
  if(process.platform==='win32'){
    assert.equal(await page.evaluate(()=>window.devicePixelRatio),1.25);
    assert.equal(await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isMenuBarVisible()),false);
    await page.waitForFunction(()=>{
      const overlay=navigator.windowControlsOverlay,save=document.querySelector('.project-tools');
      return overlay?.visible&&save.getBoundingClientRect().right<=overlay.getTitlebarAreaRect().right&&
        getComputedStyle(document.querySelector('.paint-menubar')).getPropertyValue('app-region')==='drag';
    });
    const cdp=await page.context().newCDPSession(page);
    const size=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
    const readViewport=()=>page.locator('.editor-viewport').first().evaluate(host=>({
      cssWidth:host.clientWidth,pixelWidth:host.querySelector('canvas').width,ratio:Number(host.dataset.pixelRatio)
    }));
    await cdp.send('Emulation.setDeviceMetricsOverride',{...size,deviceScaleFactor:2,mobile:false});
    const waitForViewportScale=ratio=>waitFor(async()=>{
      const viewport=await readViewport();
      return viewport.ratio===ratio&&viewport.cssWidth>0&&viewport.pixelWidth===Math.floor(viewport.cssWidth*ratio);
    },'viewport drawing buffer at '+ratio+'x');
    await waitForViewportScale(2);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await waitForViewportScale(1.25);
    await cdp.detach();
    console.log('PASS Windows 125% to 200% viewport buffer update and scale restoration');
  }
  assert.deepEqual(await read('/api/desktop-activity'),{state:'ready'});
  const blenderRequests=[];
  const watchRenderer=request=>{
    if(/\/(?:render-view|cycles-session|cycles-devices)(?:\/|$)/.test(new URL(request.url()).pathname))blenderRequests.push(request.url());
  };
  page.on('request',watchRenderer);
  await page.getByRole('button',{name:'渲染预览',exact:true}).first().click({noWaitAfter:true});
  await page.locator('.editor-viewport[data-render-backend="path-tracer"][data-render-phase="ready"]').first().waitFor({timeout:120000});
  await page.getByRole('button',{name:'材质预览',exact:true}).first().click();
  page.off('request',watchRenderer);
  assert.deepEqual(blenderRequests,[]);
  console.log('PASS Windows viewport and progressive path tracing');
  assert.deepEqual(await page.evaluate(()=>[typeof window.require,typeof window.arachneDesktop.notifyProject]),
    ['undefined','function']);
  await desktop.evaluate(({Menu,BrowserWindow})=>{
    const templates=Menu.getApplicationMenu().items.find(group=>group.label==='文件').submenu.items[0].submenu;
    const item=templates.items.find(entry=>entry.label==='自定义');
    item.click(item,BrowserWindow.getAllWindows()[0],{});
  });
  await page.locator('#new-paint-dialog[open]').waitFor();
  const name='桌面验收';
  await page.locator('#new-paint-name').fill(name);
  await page.locator('#new-paint-submit').click();
  await page.waitForFunction(expected=>document.querySelector('#project-detail-name')?.textContent===expected,name);
  const id=new URL(page.url()).searchParams.get('project');
  const project=await read('/api/projects/'+id);
  assert.equal(project.name,name);
  assert.equal(project.source.format,'glb');
  const target=await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getTitle());
  assert.match(target,/桌面验收/);
  if(process.platform==='win32')assert.equal(await page.locator('.window-project-title').innerText(),target);
  console.log('PASS native File menu and Chinese project name');
  const paint='/api/projects/'+id+'/paint';
  async function job(action,data){
    const response=await page.request.post(origin+paint+'/'+action,{
      headers:{Origin:origin},data:{revision:0,requestId:randomUUID(),...data}
    });
    assert.equal(response.status(),202,response.ok()?'':await response.text());
    const {id:jobId}=await response.json();
    return waitFor(async()=>{
      const result=await read('/api/projects/'+id+'/jobs/'+jobId);
      if(['failed','cancelled','interrupted'].includes(result.status))throw Error(result.error||result.status);
      return result.status==='completed'&&result;
    },action);
  }
  const rendered=await job('render',{settings:{width:256,height:192,samples:2,device:'cpu'}});
  assert.equal(rendered.render.engine,'PATH_TRACING');
  const png=await page.request.get(origin+rendered.renderUrl);
  assert.equal(png.status(),200);
  const bytes=await png.body();
  assert.equal(bytes.readUInt32BE(16),256);
  assert.equal(bytes.readUInt32BE(20),192);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),rendered.render.sha256);
  const bake=await job('preview',{});
  assert.equal(Object.keys(bake.paintReport.files).length,8);
  console.log('PASS Windows formal PNG and eight-channel 4K bake');
  await desktop.evaluate(({Menu,BrowserWindow})=>{
    const item=Menu.getApplicationMenu().items.find(group=>group.label==='文件')
      .submenu.items.find(item=>item.label==='导出…');
    item.click(item,BrowserWindow.getAllWindows()[0],{});
  });
  await page.locator('#export-glb').click();
  const link=page.locator('#downloads a[download$=".glb"]');
  await link.waitFor({timeout:120000});
  const response=await page.request.get(origin+await link.getAttribute('href'));
  assert.equal(response.status(),200);
  assert.equal((await response.body()).toString('ascii',0,4),'glTF');
  await page.locator('#close-delivery').click();
  const exported=await job('export-textures',{previewId:bake.id,confirmed:true});
  const archive=await page.request.get(origin+exported.packageUrl);
  assert.equal(archive.status(),200);
  const archiveDigest=createHash('sha256').update(await archive.body()).digest('hex');
  const saved=path.join(profile,'已导出 贴图.zip');
  await desktop.evaluate(({dialog},file)=>{
    globalThis.arachneSaveDialog=dialog.showSaveDialogSync;
    globalThis.arachneSaveError=dialog.showErrorBox;
    dialog.showSaveDialogSync=(_window,options)=>{
      globalThis.arachneDownloadOptions=options;
      return file;
    };
  },saved);
  const download=()=>page.evaluate(url=>{
    const link=document.createElement('a');
    link.href=url;link.download='textures.zip';link.click();
  },exported.packageUrl);
  await download();
  await waitFor(async()=>{
    const bytes=await fs.readFile(saved).catch(error=>{if(error.code!=='ENOENT')throw error;});
    return bytes&&createHash('sha256').update(bytes).digest('hex')===archiveDigest;
  },'native ZIP download');
  assert.equal((await desktop.evaluate(()=>globalThis.arachneDownloadOptions)).title,'保存文件');
  await desktop.evaluate(({dialog,session},destination)=>{
    dialog.showErrorBox=(title,detail)=>{globalThis.arachneDownloadError={title,detail};};
    session.defaultSession.once('will-download',()=>{
      const fs=process.getBuiltinModule('fs');
      fs.writeFileSync(destination,'其他程序刚保存的新内容');
    });
  },saved);
  await download();
  const conflict=await waitFor(()=>desktop.evaluate(()=>globalThis.arachneDownloadError),'download destination change alert');
  assert.match(conflict.detail,/目标文件在下载期间发生变化/);
  assert.equal(await fs.readFile(saved,'utf8'),'其他程序刚保存的新内容');
  const recovered=(await fs.readdir(profile)).filter(file=>/^\.arachne-.*\.download$/.test(file));
  assert.equal(recovered.length,1);
  assert.equal(createHash('sha256').update(await fs.readFile(path.join(profile,recovered[0]))).digest('hex'),archiveDigest);
  await desktop.evaluate(({dialog})=>{
    dialog.showSaveDialogSync=globalThis.arachneSaveDialog;
    dialog.showErrorBox=globalThis.arachneSaveError;
  });
  console.log('PASS native ZIP archive hash, Unicode download destination and external edit recovery');
  const closeStatus=await page.evaluate(async()=>({
    state:(await window.arachneNativeHost.prepareToCloseAsync()).state,
    layoutFailure:document.querySelector('.area-layout-save:not([hidden]) output')?.textContent,
    projectStatus:document.getElementById('project-save-state')?.title
  }));
  assert.equal(closeStatus.state,'ready',JSON.stringify(closeStatus));
  // A job submitted from a different project is invisible to the open
  // workbench. The native close guard must still check the shared service.
  const other=await read('/api/projects/'+seedId);
  const task=await page.request.post(origin+'/api/projects/'+seedId+'/paint/render',{
    headers:{Origin:origin},data:{revision:other.revision,requestId:randomUUID(),
      settings:{width:1024,height:768,samples:32,device:'cpu'}}
  });
  assert.equal(task.status(),202,task.ok()?'':await task.text());
  const {id:taskId}=await task.json();
  assert.deepEqual(await read('/api/desktop-activity'),{state:'jobs'});
  await desktop.evaluate(({dialog,BrowserWindow})=>{
    const show=dialog.showMessageBox;
    globalThis.arachneQuitPrompt=new Promise(resolve=>{
      dialog.showMessageBox=async (_win,options)=>{
        dialog.showMessageBox=show;
        resolve(options.detail);
        return {response:0};
      };
    });
    BrowserWindow.getAllWindows()[0].close();
  });
  assert.match(await Promise.race([desktop.evaluate(()=>globalThis.arachneQuitPrompt),
    delay(10000,undefined,{ref:false})]),/后台任务/);
  const cancelled=await page.request.post(origin+'/api/projects/'+seedId+'/jobs/'+taskId+'/cancel',{
    headers:{Origin:origin},data:{}
  });
  assert.equal(cancelled.status(),200,cancelled.ok()?'':await cancelled.text());
  await waitFor(async()=> (await read('/api/desktop-activity')).state==='ready','renderer cleanup');
  console.log('PASS native quit checks active jobs in other projects');
  await page.locator('[data-area-mode=drawing]').click();
  const editor=page.locator('.editor-area[data-editor=image]').first();
  await editor.getByRole('button',{name:'新建图像',exact:true}).click();
  await page.getByRole('dialog',{name:'新建图像'}).getByRole('button',{name:'创建',exact:true}).click();
  const drawing=await waitFor(async()=>{
    const doc=await read('/api/projects/'+id);
    return Object.values(doc.paint.imageDocuments??{}).length&&doc;
  },'native clipboard test document');
  const imageId=Object.keys(drawing.paint.imageDocuments)[0];
  const clipboardCanvas=editor.getByLabel('图像文档画布');
  await clipboardCanvas.waitFor({state:'visible'});
  await desktop.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0];
    win.show();win.focus();win.webContents.focus();
  });
  await clipboardCanvas.focus();
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='图像文档画布'&&document.hasFocus());
  await desktop.evaluate(({clipboard})=>clipboard.clear());
  assert.equal(await page.evaluate(()=>window.arachneDesktop.readImageClipboard()),null);
  await desktop.evaluate(async({clipboard,ClipboardItem},encoded)=>{
    const png=Buffer.from(encoded,'base64');
    await clipboard.write([new ClipboardItem({'image/png':new Blob([png],{type:'image/png'})})]);
  },bytes.toString('base64'));
  const clipboardSize=await page.evaluate(async()=>{
    const png=await window.arachneDesktop.readImageClipboard();
    if(!png)return null;
    const header=new DataView(png);
    return {width:header.getUint32(16),height:header.getUint32(20)};
  });
  assert.deepEqual(clipboardSize,{width:256,height:192},'The focused renderer must receive the system clipboard image');
  await desktop.evaluate(({BrowserWindow,Menu})=>{
    const item=Menu.getApplicationMenu().items.find(group=>group.label==='编辑').submenu.items.find(item=>item.label==='粘贴');
    item.click(item,BrowserWindow.getAllWindows()[0],{});
  });
  const pasted=await waitFor(async()=>{
    const doc=await read('/api/projects/'+id),layer=doc.paint.imageDocuments[imageId].layers.find(layer=>layer.kind==='image');
    return layer&&{doc,layer};
  },'Windows image clipboard');
  assert.equal(pasted.doc.paint.assets[pasted.layer.asset].width,256);
  assert.equal(pasted.doc.paint.assets[pasted.layer.asset].height,192);
  await page.locator('[data-image-layer-id="'+pasted.layer.id+'"] .document-layer-select[aria-pressed="true"]').waitFor();
  const copyControl=editor.getByRole('button',{name:'复制图像选区',exact:true});
  await waitFor(()=>copyControl.isEnabled(),'image editor ready to copy the selected pasted layer');
  await desktop.evaluate(({clipboard})=>clipboard.clear());
  await clipboardCanvas.focus();
  const copyReply=page.waitForResponse(response=>new URL(response.url()).pathname===paint+'/image-clipboard');
  await desktop.evaluate(({BrowserWindow,Menu})=>{
    const item=Menu.getApplicationMenu().items.find(group=>group.label==='编辑').submenu.items.find(item=>item.label==='复制');
    item.click(item,BrowserWindow.getAllWindows()[0],{});
  });
  const copyResponse=await copyReply;
  assert.equal(copyResponse.status(),200,copyResponse.ok()?'':await copyResponse.text());
  const clipboardImageSize=()=>desktop.evaluate(async({clipboard,nativeImage})=>{
    const png=(await clipboard.read()).find(item=>item.types.includes('image/png'));
    if(!png)return null;
    const blob=await png.getType('image/png');
    const image=nativeImage.createFromBuffer(Buffer.from(await blob.arrayBuffer()));
    return image.isEmpty()?null:image.getSize();
  });
  const copiedSize=await waitFor(clipboardImageSize,'copying the document to the Windows clipboard');
  assert.deepEqual(copiedSize,{width:4096,height:4096});
  await waitFor(()=>copyControl.isEnabled(),'first system clipboard write acknowledged');
  await desktop.evaluate(({clipboard,Menu,BrowserWindow})=>{
    clipboard.clear();
    const item=Menu.getApplicationMenu().items.find(group=>group.label==='编辑').submenu.items.find(item=>item.label==='合并复制');
    item.click(item,BrowserWindow.getAllWindows()[0],{});
  });
  assert.deepEqual(await waitFor(clipboardImageSize,'copying merged pixels from the Windows Edit menu'),copiedSize);
  console.log('PASS 125% Windows desktop scale and native clipboard image paste and copy');
  const textProbe='中文剪切验收';
  const textRevision=(await read('/api/projects/'+id)).revision;
  const editMenu=label=>desktop.evaluate(({Menu,BrowserWindow},name)=>{
    const menu=Menu.getApplicationMenu().items.find(group=>group.label==='编辑').submenu;
    const item=menu.items.find(item=>item.label===name);
    item.click(item,BrowserWindow.getAllWindows()[0],{});
  },label);
  await page.evaluate(text=>{
    const input=document.createElement('input');
    input.id='native-text-cut-check';
    input.value=text;
    document.body.append(input);input.select();
  },textProbe);
  await editMenu('剪切');
  await page.waitForFunction(()=>document.querySelector('#native-text-cut-check').value==='');
  assert.equal(await desktop.evaluate(({clipboard})=>clipboard.readText()),textProbe);
  await editMenu('粘贴');
  await page.waitForFunction(text=>document.querySelector('#native-text-cut-check').value===text,textProbe);
  await page.locator('#native-text-cut-check').evaluate(old=>{
    const input=old.cloneNode();input.value='';old.replaceWith(input);input.focus();
  });
  await editMenu('粘贴');
  await page.waitForFunction(text=>document.querySelector('#native-text-cut-check').value===text,textProbe);
  await editMenu('撤销');
  await page.waitForFunction(()=>document.querySelector('#native-text-cut-check').value==='');
  await editMenu('重做');
  await page.waitForFunction(text=>document.querySelector('#native-text-cut-check').value===text,textProbe);
  assert.equal((await read('/api/projects/'+id)).revision,textRevision);
  await page.locator('#native-text-cut-check').evaluate(input=>input.remove());
  console.log('PASS native Edit menu cuts, pastes, undoes and redoes focused Chinese text without editing the project');
  await page.locator('[data-area-mode=modeling]').click();
  const shader=page.locator('.editor-area[data-editor=shader]').first();
  const nodes=shader.locator('.shader-node'),nodeStage=shader.locator('.shader-stage');
  await nodes.first().waitFor();
  const baselineGraph=(await read('/api/projects/'+id)).paint.materialGraph;
  const baselineCount=await nodes.count();
  assert.equal(baselineGraph,undefined);
  await nodeStage.focus();
  await editMenu('全选');
  await page.waitForFunction(count=>document.querySelectorAll('.shader-node.selected').length===count,baselineCount);
  await editMenu('复制');
  const nodeText=await waitFor(async()=>await desktop.evaluate(async({clipboard})=>{
    const text=await clipboard.readText();return text.startsWith('arachne-material-nodes/v1\n')?text:null;
  }),'native menu copied graph nodes');
  const fragment=JSON.parse(nodeText.split('\n').slice(1).join('\n'));
  assert.equal(fragment.nodes.length,baselineCount-1);
  await editMenu('粘贴');
  const pastedGraph=await waitFor(async()=>{
    const graph=(await read('/api/projects/'+id)).paint.materialGraph;
    return graph?.nodes.length===2*baselineCount-1&&graph;
  },'native menu pasted into the focused graph');
  assert.ok(pastedGraph.links.length>fragment.links.length);
  await editMenu('撤销');
  await waitFor(async()=>JSON.stringify((await read('/api/projects/'+id)).paint.materialGraph)===JSON.stringify(baselineGraph),
    'native undo restored the graph as one edit');
  console.log('PASS native Edit menu selects, copies and pastes nodes in the focused shader editor');
  await desktop.evaluate(({BrowserWindow,screen})=>{
    const area=screen.getPrimaryDisplay().workArea;
    const win=BrowserWindow.getAllWindows()[0];
    const [minimumWidth,minimumHeight]=win.getMinimumSize();
    // Exercise the full work-area boundary on the compact 125% CI display,
    // independently of the application's native minimum size.
    const width=area.width<=900?area.width:Math.min(area.width,Math.max(minimumWidth,Math.min(area.width-24,1060)));
    const height=area.height<=600?area.height:Math.min(area.height,Math.max(minimumHeight,Math.min(area.height-24,680)));
    win.setBounds({x:area.x+Math.min(12,area.width-width),y:area.y+Math.min(12,area.height-height),width,height});
  });
  if(screenshots){
    await fs.mkdir(screenshots,{recursive:true});
    await page.screenshot({path:path.join(screenshots,'windows-modeling.png')});
  }
  const pending=await page.evaluate(async projectId=>{
    const projectRoute='/api/projects/'+projectId;
    const send=async(revision,operations,strokeRequestId)=>{
      const response=await fetch(projectRoute+'/paint/commands',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({revision,operations,strokeRequestId})});
      if(!response.ok)throw Error((await response.json()).error);
      return response.json();
    };
    const current=await (await fetch(projectRoute)).json();
    const start=await send(current.revision,[{op:'add',kind:'fill',patch:{name:'显示进程恢复验收',maskEnabled:true,maskBase:1}}]);
    const layer=start.paint.layers.find(layer=>layer.name==='显示进程恢复验收').id;
    const entries=[[.1,.2,.3,.4],[.5,.6,.7,.8]].map((rect,index)=>({
      requestId:crypto.randomUUID(),attempted:index===0,
      operation:{op:'stroke',id:layer,target:'mask',stroke:{uv:true,rect,value:0,opacity:1}}
    }));
    sessionStorage.setItem('arachne-material-stroke-draft:'+projectId,JSON.stringify({
      target:[projectId,'surface',layer,'mask'],expected:start.revision,pending:entries
    }));
    return {layer,revision:(await send(start.revision,[entries[0].operation],entries[0].requestId)).revision};
  },id);
  await desktop.evaluate(({dialog,BrowserWindow})=>{
    const show=dialog.showMessageBox;
    globalThis.arachneRecoveryPrompt=new Promise(resolve=>{
      dialog.showMessageBox=async (_win,options)=>{
        dialog.showMessageBox=show;
        resolve(options.message);
        return {response:0};
      };
    });
    setTimeout(()=>BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer(),0);
  });
  assert.match(await Promise.race([desktop.evaluate(()=>globalThis.arachneRecoveryPrompt),delay(15000,'',{ref:false})]),/显示进程已停止/);
  await waitFor(async()=>desktop.evaluate(async ({BrowserWindow},expected)=>{
    const contents=BrowserWindow.getAllWindows()[0].webContents;
    if(contents.isCrashed())return false;
    try{
      return await contents.executeJavaScript(`new URL(location.href).searchParams.get('project')===${JSON.stringify(expected)}
        &&!!document.querySelector('.editor-viewport[data-state=ready]')`);
    }catch{return false;}
  },id),'restoring the last saved project after a renderer crash');
  console.log('PASS real Windows renderer crash and recovery in the same window and service');
  const evaluateWindow=script=>desktop.evaluate(({BrowserWindow},code)=>BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(code),script);
  await waitFor(()=>evaluateWindow("!!document.querySelector('.material-stroke-recovery:not([hidden])')"),
    'restoring the unsaved stroke journal');
  assert.equal(await evaluateWindow('window.arachneNativeHost.prepareToCloseAsync().then(result=>result.state)'),'unsaved');
  await evaluateWindow("document.querySelector('.material-stroke-recovery button').click()");
  await waitFor(async()=>{
    const doc=await read('/api/projects/'+id);
    return doc.revision===pending.revision+1&&doc.paint.layers.find(layer=>layer.id===pending.layer)?.maskStrokes.length===2;
  },'recovering only the uncommitted stroke after Windows renderer restart');
  await waitFor(()=>evaluateWindow("document.querySelector('.material-stroke-recovery').hidden"),'clearing the recovery banner');
  console.log('PASS Windows restores the pending stroke after a renderer crash without repeating the saved stroke');
  const beforeClose=await desktop.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].getNormalBounds());
  await close();
  const stored=JSON.parse(await fs.readFile(path.join(profile,'desktop.json'),'utf8'));
  assert.deepEqual(stored.window.bounds,beforeClose);
  assert.equal(await fetch(origin+'/api/health',{signal:AbortSignal.timeout(1000)}).then(()=>true,()=>false),false);
  page=await launch();
  assert.equal(new URL(page.url()).searchParams.get('project'),id);
  const resumed=await read('/api/projects/'+id);
  assert.equal(resumed.name,name);
  assert.deepEqual(resumed.paint.imageDocuments[imageId],pasted.doc.paint.imageDocuments[imageId]);
  const windowState=await desktop.evaluate(({BrowserWindow,screen})=>({
    bounds:BrowserWindow.getAllWindows()[0].getNormalBounds(),
    displays:screen.getAllDisplays().map(display=>display.workArea),primary:screen.getPrimaryDisplay().workArea
  }));
  const expected=restoreWindowState(stored.window,windowState.displays,windowState.primary).bounds;
  for(const key of Object.keys(expected)){
    const tolerance=process.platform==='win32'?3:1;
    assert.ok(Math.abs(windowState.bounds[key]-expected[key])<=tolerance,
      key+' differs after 125% DIP rounding '+JSON.stringify({stored:stored.window,expected,...windowState}));
  }
  await verifyUnresponsiveClose(page);
  console.log('PASS desktop GPU path tracing, formal PNG, project and window reopen, Chinese path, 4K bake, native ZIP save, '+
    'GLB export and service shutdown');
}catch(error){
  console.error(error);
  console.error('Desktop verification data:',profile);
  for(const name of await fs.readdir(path.join(profile,'logs')).catch(()=>[])){
    const log=await fs.readFile(path.join(profile,'logs',name),'utf8').catch(()=>null);
    if(log)console.error(log.slice(-8000));
  }
  if(desktop){
    await Promise.race([desktop.evaluate(({app})=>app.exit(1)).catch(()=>{}),delay(2000)]);
    if(desktop.process().exitCode===null)desktop.process().kill();
  }
  throw error;
}finally{clearTimeout(limit);}
