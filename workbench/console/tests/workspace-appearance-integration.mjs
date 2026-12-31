import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import {createTestRun} from './test-run-directory.mjs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {defaultLibraryMaterial} from '../public/paint-library.mjs';
import {chromium} from 'playwright-core';
import {importProjectFile,projectFileArgument} from '../release-support/windows/project-file.mjs';
import {menuShortcut} from '../public/menu-shortcut.mjs';

assert.equal(menuShortcut('Mod+Alt+Shift+E','MacIntel'),'⇧⌥⌘E');
assert.equal(menuShortcut('Mod+Alt+Shift+E','Win32'),'Ctrl+Alt+Shift+E');

await using runDirectory=await createTestRun('arachne-workspaces-');
const data=runDirectory.path;
const evidence=process.env.ARACHNE_WORKSPACE_SCREENSHOTS||data;
await fs.mkdir(evidence,{recursive:true});
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address();
await new Promise(resolve=>socket.close(resolve));
const origin='http://127.0.0.1:'+port,headers={Origin:origin,'Content-Type':'application/json'};
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:new URL('..',import.meta.url),windowsHide:true,
  env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_BLENDER:path.join(data,'no-blender')}});
let browser,logs='';
for(const stream of [server.stdout,server.stderr])stream.on('data',chunk=>{logs=(logs+chunk).slice(-8000);});
async function until(read,label,timeout=25000){
  for(const end=Date.now()+timeout;Date.now()<end;){
    const result=await read();if(result)return result;await delay(100);
  }
  throw Error('等待超时：'+label);
}
async function api(route,body){
  const response=await fetch(origin+route,body===undefined?{}:{method:'POST',headers,body:JSON.stringify(body)});
  const json=await response.json();assert.ok(response.ok,JSON.stringify(json));return json;
}
async function checkDenseUV(page){
  const result=await page.evaluate(async()=>{
    const {drawUVOverlay,disposeUVOverlay}=await import('/uv-overlay.mjs');
    const {uvTransform}=await import('/uv-topology.mjs');
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
    const options={overlay:true,wire:true,wireOpacity:55};
    const view={width:128,height:128,size:100,left:0,top:0};
    let reads=0;
    const points=new Proxy([[.1,.205],[.9,.205],[.1,.605],[.9,.605],[2,2],[3,3]],{
      get(array,key){reads++;return array[key];}
    });
    const edges=[{ids:[0,1],boundary:true},{ids:[2,3]},...Array(24000).fill({ids:[4,5]})];
    const mesh={points,edges,groups:[[[0],[1],[2],[3]]]},vertices=new Set();
    let selected=new Set();
    const draw=(mode=1)=>drawUVOverlay(canvas,view,mesh,mode,selected,vertices,options,null,[0,0]);
    const pixel=(x,y)=>[...ctx.getImageData(x,y,1,1).data];
    draw();
    const wire=pixel(50,60);
    reads=0;view.top=10;view.size=110;options.wire=false;draw();
    const panReads=reads,hidden=pixel(50,76),before=pixel(50,32);
    selected=new Set([0]);draw();
    const active=pixel(50,32);
    const edit=uvTransform(mesh,[0,1]);
    edit.preview([0,.1]);draw();
    const moved=pixel(50,43),old=pixel(50,32);
    edit.restore();draw();
    const restored=pixel(50,32);
    draw(0);
    const dot=pixel(11,32);
    mesh.triangles=[{ids:[0,1,2],island:0},{ids:[0,1,2],island:1}];
    draw(3);
    const filled=pixel(35,48);
    selected=new Set([0,1]);draw(3);
    const overlap=pixel(35,48);
    view.sizeY=view.size/2;selected=new Set([0]);draw(3);
    const wideFill=pixel(35,29),outside=pixel(35,48);
    draw(1);
    const wideEdge=pixel(50,21);
    disposeUVOverlay(canvas);
    // An open center remains empty even under three stacked rings (one
    // mirrored). A fourth island occupies only the hole. Test both backends.
    const ring=[[0,1,5],[5,4,0],[1,2,6],[6,5,1],[2,3,7],[7,6,2],[3,0,4],[4,7,3]];
    const triangles=[0,1,2].flatMap(island=>ring.map(ids=>({island,ids:island===1?ids.toReversed():ids})));
    triangles.push({island:3,ids:[4,5,6]},{island:3,ids:[6,7,4]});
    const stack=[];
    for(const edges of [[],Array(21000).fill({ids:[0,1]})]){
      const mesh={edges,triangles,points:[[0,0],[1,0],[1,1],[0,1],[.3,.3],[.7,.3],[.7,.7],[.3,.7]]};
      for(const ids of [[0],[0,1],[0,1,2],[0,1,2,3],[]]){
        drawUVOverlay(canvas,{width:128,height:128,size:100,left:0,top:0},mesh,3,new Set(ids),vertices,options,null,[0,0]);
        stack.push([pixel(15,47)[3],pixel(46,52)[3]]);
      }
      disposeUVOverlay(canvas);
    }
    return {panReads,wire,hidden,before,active,moved,old,restored,dot,filled,overlap,wideFill,outside,wideEdge,stack};
  });
  assert.equal(result.panReads,0,'panning and zooming a dense UV overlay must reuse geometry');
  assert.ok(result.wire[3]>0&&result.hidden[3]===0);
  assert.ok(result.before[2]>150&&result.active[0]>result.active[2]+100);
  assert.equal(result.old[3],0);
  assert.deepEqual(result.moved,result.active);
  assert.deepEqual(result.restored,result.active);
  assert.ok(result.dot[0]>220&&result.dot[1]>160);
  assert.equal(result.filled[3],88);
  assert.deepEqual(result.overlap,result.filled,'stacked UVs retain a single selection highlight');
  const expected=[[88,0],[88,0],[88,0],[88,88],[0,0]];
  assert.deepEqual(result.stack,[...expected,...expected]);
  assert.equal(result.wideFill[3],88);
  assert.equal(result.outside[3],0);
  assert.ok(result.wideEdge[0]>result.wideEdge[2]+100,'2:1 selection follows the shorter V axis');
}

async function verify(){
  await until(()=>fetch(origin+'/api/health').then(response=>response.ok,()=>false),'本机服务');
  const checks={
    'viewport-proof':'checkViewportProof',
    'viewport-loss':'checkViewportLoss',
    'drawing-large-export':'checkLargeExport',
    'drawing-png':'checkDrawingPng',
    'drawing-links':'checkDrawingLinks','render-drawing':'checkRenderDrawing',
    'drawing-boards':'checkDrawingBoards','drawing-cli':'checkDrawingCli',
    'drawing-layered':'checkDrawingLayered','drawing-bitmap-mask':'checkDrawingBitmapMask',
    'drawing-mask-apply':'checkDrawingMaskApply','drawing-alpha-mask':'checkLargeSelection',
    'drawing-receipt':'checkDrawingReceipt','drawing-named-selection':'checkNamedSelection',
    'drawing-levels':'checkDrawingLevels',
    'drawing-ink':'checkDrawingInk','drawing-panels':'checkDrawingPanels',
    'drawing-transform':'checkDrawingTransform','drawing-gestures':'checkDrawingGestures','drawing-toolbar':'checkDrawingToolbar',
    'drawing-tabs':'checkDrawingTabs','drawing-workflow':'checkDrawingWorkflow',
    'material-copy':'checkMaterialCopy','property-rails':'checkPropertyRails'
  };
  const name=Object.keys(checks).find(key=>process.argv.includes('--'+key+'-m01'));
  if(name){
    const check=(await import('./'+name+'-m01.mjs'))[checks[name]];
    browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    const id=await importProjectFile(path.resolve(import.meta.dirname,'../../../examples/m01/M-01.arcd'),origin);
    return check({browser,origin,api,id,evidence,data,until});
  }
  const project=await api('/api/projects',{workflowType:'pbr_paint',modelTemplate:'cube',name:'高分辨率工业外壳与防护涂层测试工程'});
  const route='/api/projects/'+project.id,paint=route+'/paint',documentId='detail-color',layerId='stripe';
  await api(paint+'/commands',{revision:project.revision,operations:[
    ...['灰蓝色防护涂层与拉丝金属表面 · 样张 A','橙色维护标识 · 样张 B'].map((name,index)=>({
      op:'library',action:'create',library:'materials',id:'sample-'+index,patch:{name,graph:defaultLibraryMaterial()}
    })),
    {op:'add',kind:'fill',patch:{name:'深海蓝 · 抗氧化半哑光金属底漆',values:{color:'#26415f',metallic:.64,roughness:.38}}},
    {op:'image',action:'create',documentId,patch:{name:'外壳颜色贴图 · 主涂装工作样张'}},
    {op:'image',action:'addLayer',documentId,layerId,kind:'pixel',patch:{name:'橙色标记条纹与细节修正图层'}},
    {op:'image',action:'stroke',documentId,layerId,target:'pixels',stroke:{uv:true,rect:[.2,.45,.8,.55],color:'#dda14d',opacity:1,erase:false}}
  ]});
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1440,height:940},deviceScaleFactor:1});
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  if(process.argv.includes('--mode-menu-smoke'))await page.addInitScript(()=>{
    localStorage.setItem('arachne-command-favorites-v1',JSON.stringify([JSON.stringify(['物体','建模操作栈…'])]));
  });
  await page.goto(origin+'/?project='+project.id);
  await page.evaluate(()=>document.fonts.ready);
  const viewport=page.locator('.editor-viewport[data-state=ready]').first();
  const canvas=page.getByLabel('图像文档画布',{exact:true}).first();
  const library=page.locator('.editor-area[data-editor=library]').first();
  const shelf=name=>library.getByRole('tab',{name,exact:true});
  const scope=library.getByRole('button',{name:'资源库范围',exact:true});
  const resourceSearch=library.getByRole('searchbox',{name:'搜索资源',exact:true});
  async function show(workspace){
    await page.locator('[data-area-mode='+workspace+']').click();
    if(workspace==='drawing'){
      await canvas.waitFor();
      await page.getByRole('button',{name:'画笔',exact:true}).first().click();
      await page.locator('.document-image-stage[data-preview-size="4096"]').first().waitFor({timeout:30000});
    }else await viewport.waitFor();
  }
  async function checkMotionRail(){
    const tabs=page.locator('.motion-tabs'),keys=tabs.locator('[data-tab=keys]');
    const actions=page.locator('.motion-key-actions');
    const inspector=page.locator('[data-editor=motion] .motion-inspector:visible');
    await keys.waitFor();
    assert.equal(await tabs.getAttribute('aria-orientation'),'vertical');
    assert.equal(await tabs.locator('button[aria-label] svg').count(),8);
    const rail=await tabs.boundingBox(),box=await inspector.boundingBox();
    assert.ok(rail.x+rail.width<=box.x+.5,'icon rail stays left of the fields');
    assert.ok(box.y+box.height<=(await actions.boundingBox()).y+.5,'key buttons never cover parameters');
    await tabs.locator('[data-tab=rig]').click();
    assert.equal(await actions.isVisible(),false);
    for(const [key,target] of [['ArrowDown','shapes'],['End','io'],['ArrowDown','keys'],['ArrowUp','io'],['Home','keys']]){
      await page.keyboard.press(key);
      const active=tabs.locator('[aria-pressed=true]');
      assert.equal(await active.getAttribute('data-tab'),target);
      assert.ok(await active.evaluate(b=>b===document.activeElement));
    }
    assert.ok(await actions.isVisible());
  }
  await show('modeling');
  if(process.argv.includes('--uv-overlay-smoke')){
    await checkDenseUV(page);
    assert.deepEqual(errors,[]);console.log('PASS square and rectangular dense UV overlays');return;
  }
  async function checkModeMenu(){
    const menu=page.getByRole('listbox',{name:'交互模式',exact:true});
    assert.equal(await menu.locator('input').count(),0);
    assert.equal(await menu.getByRole('option').count(),9);
    assert.ok(await menu.evaluate(el=>el.scrollHeight<=el.clientHeight&&el.scrollWidth<=el.clientWidth),
      'All viewport modes fit without scrolling');
    await page.keyboard.press('End');
    assert.equal(await menu.locator('.active').innerText(),'查看');
  }
  async function checkObjectCommands(header){
    await header.getByRole('button',{name:'物体',exact:true}).click();
    const menu=page.getByRole('menu',{name:'建模操作',exact:true});
    const labels=await menu.locator(':scope > button > .scene-menu-label').evaluateAll(nodes=>nodes.map(node=>({
      text:node.textContent,name:node.parentElement.getAttribute('aria-label'),
      clipped:node.scrollWidth>node.clientWidth||node.offsetHeight>parseFloat(getComputedStyle(node).lineHeight)+1
    })));
    assert.ok(labels.some(row=>row.text==='自动四边面副本'));
    assert.deepEqual(labels.filter(row=>row.clipped||row.text!==row.name||/…$|\.{3}$/.test(row.text)),[]);
    await page.keyboard.press('Escape');
  }
  if(process.argv.includes('--mode-menu-smoke')){
    const mode=page.getByRole('button',{name:'交互模式',exact:true}).first();
    for(const dimensions of [{width:1440,height:940},{width:900,height:630}]){
      await page.setViewportSize(dimensions);
      await mode.click();await checkModeMenu();
      await page.keyboard.press('Escape');
      assert.equal(await mode.getAttribute('aria-expanded'),'false');
      await checkObjectCommands(page.locator('[data-editor=viewport]>.area-header').first());
    }
    await viewport.hover();
    await page.keyboard.press('q');
    const favorite=page.locator('#command-picker .picker-row-name');
    await favorite.waitFor({timeout:5000});
    assert.equal(await favorite.innerText(),'建模操作栈');
    assert.deepEqual(errors,[]);console.log('PASS viewport mode, object commands and legacy favorites');return;
  }
  if(process.argv.includes('--motion-rail-smoke')){
    await page.setViewportSize({width:900,height:630});
    await show('animation');await checkMotionRail();
    assert.deepEqual(errors,[]);console.log('PASS animation property rail');return;
  }
  if(process.argv.includes('--project-file-smoke')){
    const original=await api(route);
    const fileMenu=page.locator('.paint-menu').filter({has:page.locator('#create-paint-backup')}).locator('summary').first();
    await fileMenu.click();
    const downloading=page.waitForEvent('download',{timeout:60000});
    await page.locator('#create-paint-backup').click();
    const download=await downloading;
    assert.match(download.suggestedFilename(),/\.arcd$/i);
    const archive=path.join(data,'测试 工程.arcd');
    await download.saveAs(archive);
    assert.equal(projectFileArgument(['Arachne.exe','--',archive]),archive);
    const restored=await importProjectFile(archive,origin);
    assert.deepEqual((await api('/api/projects/'+restored)).paint,original.paint);
    assert.equal(await page.evaluate(id=>window.arachneNativeHost.openImportedProject(id),restored),true);
    assert.equal(new URL(page.url()).searchParams.get('project'),restored);
    for(const suffix of ['arcd','zip']){
      const previous=page.url();
      await fileMenu.click();
      await page.locator('#open-paint-import').click();
      await page.locator('#paint-import-file').setInputFiles({name:'工程.'+suffix,mimeType:'application/octet-stream',buffer:await fs.readFile(archive)});
      const [response]=await Promise.all([
        page.waitForResponse(r=>new URL(r.url()).pathname==='/api/projects/paint-import'&&r.request().method()==='POST'),
        page.locator('#paint-import-submit').click()
      ]);
      const receipt=await response.json();
      assert.deepEqual(Object.keys(receipt).sort(),['id','name','revision','updated']);
      await page.waitForURL(url=>url.href!==previous&&url.searchParams.has('project'));
      await page.locator('#paint-import-dialog').waitFor({state:'hidden'});
      const reopened=await api('/api/projects/'+new URL(page.url()).searchParams.get('project'));
      assert.equal(receipt.id,reopened.id);
      assert.deepEqual(reopened.paint,original.paint);
    }
    assert.deepEqual(errors,[]);
    console.log('PASS .arcd download, desktop import and browser round trips for .arcd and .zip');
    return;
  }
  {
    // Node zoom can round border widths to a physical pixel. Compare the shared
    // paint and text styles independently of each editor's size and zoom.
    const sliderStyle=input=>input.evaluate(el=>{
      const field=el.closest('.workspace-range-field'),css=getComputedStyle(field);
      const label=getComputedStyle(field.querySelector('.workspace-range-value'));
      return [css.getPropertyValue('--range-track'),css.getPropertyValue('--range-ink'),
        css.borderColor,css.borderRadius,css.boxShadow,label.textAlign,label.fontSize,
        css.backgroundOrigin,css.backgroundRepeat];
    });
    await page.mouse.move(0,0);
    const shaderNumber=page.locator('.shader-params .workspace-number-input:visible').first();
    const style=await sliderStyle(shaderNumber);
    assert.deepEqual(style.slice(-2),['border-box','no-repeat'],'slider fill must not wrap into the opposite border');
    if(process.argv.includes('--slider-smoke')){
      const bar=shaderNumber.locator('..');
      // Exercise the actual gradient at a fractional value without committing a shader edit.
      await bar.evaluate(el=>el.style.setProperty('--range-fill','35%'));
      const pixels=await page.evaluate(async bytes=>{
        const bmp=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:'image/png'}));
        const canvas=new OffscreenCanvas(bmp.width,bmp.height),ctx=canvas.getContext('2d');
        ctx.drawImage(bmp,0,0);
        const row=ctx.getImageData(0,Math.floor(bmp.height/2),bmp.width,1).data;
        // Fractional bounding boxes can include one pixel outside the bar.
        const red=x=>row[4*x],fill=red(6);
        return {fill,track:red(bmp.width-5),edge:[1,2,3].map(n=>red(bmp.width-n))};
      },Array.from(await bar.screenshot()));
      assert.notEqual(pixels.fill,pixels.track);
      assert.ok(!pixels.edge.includes(pixels.fill),'no repeated fill along the track edge');
    }
    await show('material');
    const opacity=page.locator('#layers .layer-inline-opacity input[type=range]').first();
    await opacity.waitFor();
    // The narrow layer strip reserves room for reset with a smaller value label.
    assert.deepEqual(await sliderStyle(opacity),style.with(6,'12px'));
    const original=await opacity.inputValue();
    await opacity.press('F2');
    const editor=page.locator('.layer-inline-opacity .workspace-range-editor');
    await editor.fill('1/0');await editor.press('Enter');
    assert.equal(await editor.getAttribute('aria-invalid'),'true');
    assert.equal(await opacity.inputValue(),original);
    await editor.fill('100+1');await editor.press('Enter');
    assert.equal(await editor.getAttribute('aria-invalid'),'true');
    await editor.fill('x/2');
    assert.ok(await editor.evaluate(el=>[el,el.parentElement].every(part=>{
      const css=getComputedStyle(part);
      return css.outlineStyle==='none'&&(css.borderTopWidth==='0px'||css.borderTopColor==='rgba(0, 0, 0, 0)');
    })),'editing a slider keeps both the field and its wrapper borderless');
    await editor.press('Escape');
    assert.equal(await opacity.inputValue(),original);
    await opacity.press('F2');
    await editor.fill('x + (2*3) - 6');await editor.press('Enter');
    await editor.waitFor({state:'hidden'});
    assert.equal(await opacity.inputValue(),original);
    if(process.argv.includes('--slider-smoke')){
      assert.deepEqual(errors,[]);
      console.log('PASS numeric and range slider edges, expression editing and cancellation');
      return;
    }
    await page.keyboard.press('F3');
    const query=page.locator('#command-search');
    for(const name of ['切换到动画','新建填充层']){
      await query.fill(name);
      assert.ok((await page.locator('#command-results .picker-row-name').allTextContents()).includes(name));
    }
    await query.fill('q');
    assert.equal(await query.inputValue(),'q');
    await page.keyboard.press('Escape');
    await show('modeling');
  }
  {
    const stage=page.locator('.editor-viewport-stage:visible').first(),sidebar=stage.locator('.model-sidebar');
    const surface=stage.locator('.editor-viewport canvas').first();
    await surface.press('n');
    await sidebar.waitFor();
    assert.equal(await sidebar.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)','the overlay must leave the scene visible');
    if(await sidebar.locator('[role=tab][aria-selected=true]').innerText()==='项目'&&!await sidebar.locator('details:visible').count()){
      assert.ok((await sidebar.boundingBox()).width<=30,'an empty Item panel only needs room for tabs');
    }
    await page.locator('.editor-scene-list .editor-layer-name').first().click();
    const delta=page.locator('.object-property-editor:visible details').filter({has:page.getByText('变换增量',{exact:true})});
    if(!await delta.evaluate(section=>section.open))await delta.locator('summary').click();
    const axisLayout=async name=>{
      const rows=await Promise.all(['X','Y','Z'].map(axis=>page.getByLabel(name+' '+axis,{exact:true}).evaluate(input=>{
        const field=input.parentElement,box=field.getBoundingClientRect(),axis=field.querySelector('.workspace-axis-tag');
        const value=getComputedStyle(field.querySelector('.workspace-range-value'));
        return {y:box.y,height:box.height,axisInset:axis.getBoundingClientRect().x-box.x,valueInset:value.paddingRight,alignment:value.textAlign};
      })));
      const top=rows[0].y;
      return rows.map(row=>({...row,y:row.y-top}));
    };
    const reference=await axisLayout('侧栏位置');
    for(const name of ['世界位置','物体变换'])assert.deepEqual(await axisLayout(name),reference,name+' uses the complete sidebar axis row');
    await surface.press('n');
    await sidebar.waitFor({state:'hidden'});
  }
  const list=page.getByRole('listbox');
  const trigger=(area,name)=>area.getByRole('button',{name,exact:true});
  const hasFocus=control=>control.evaluate(element=>element===document.activeElement);
  async function checkUVHeader(uv){
    // Check the actual remaining header width, including area menus and both pickers.
    const originalStyle=await uv.getAttribute('style');
    const resizeHeader=async width=>{
      await uv.evaluate((el,w)=>Object.assign(el.style,{position:'fixed',left:'0',top:'60px',
        width:w+'px',height:'340px',zIndex:'1000'}),width);
      const metrics=await uv.locator('.area-header-tools').evaluate(async tools=>{
        await new Promise(requestAnimationFrame);
        const rect=tools.getBoundingClientRect();
        return {width:tools.clientWidth,scroll:tools.scrollWidth,
          clipped:[...tools.querySelectorAll('button')].filter(b=>{
            const r=b.getBoundingClientRect();
            return r.width&&(r.left<rect.left-1||r.right>rect.right+1||r.width<22);
          }).map(b=>b.title)};
      });
      assert.equal(metrics.scroll,metrics.width,'UV header overflow at '+width);
      assert.deepEqual(metrics.clipped,[],'UV clipped controls at '+width);
    };
    const bar=uv.locator('.uv-toolbar');
    await resizeHeader(584);
    const viewMenu=bar.getByRole('button',{name:'视图',exact:true});
    const uvMenu=await bar.getByRole('button',{name:'UV',exact:true}).boundingBox();
    const channel=await bar.getByRole('button',{name:'图像通道',exact:true}).boundingBox();
    assert.ok(channel.x-uvMenu.x-uvMenu.width<=10,'channel stays next to UV menu');
    assert.notEqual(await viewMenu.evaluate(b=>getComputedStyle(b).backgroundImage),'none');
    // The top margin of this fitted square has no tile, UV edges or cursor.
    const gridVisible=()=>uv.locator('canvas.uv-lines').evaluate(canvas=>{
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,16).data;
      return pixels.some((v,i)=>i%4===3&&v>0);
    });
    assert.equal(await gridVisible(),false);
    for(const enabled of [true,false]){
      await viewMenu.click();
      await page.getByRole('menuitem',{name:'显示网格',exact:true}).click();
      await until(async()=>await gridVisible()===enabled,'UV grid toggle');
    }
    for(const width of [760,511,450,409,320,260,180])await resizeHeader(width);
    const compactMenu=bar.getByRole('button',{name:'UV 菜单',exact:true});
    await compactMenu.click();
    const item=name=>page.getByRole('menuitem',{name,exact:true});
    await item('选择模式').click();
    await item('UV 边选择').click();
    await resizeHeader(320);
    const modeMenu=bar.getByRole('button',{name:'UV 选择模式 · 边'});
    await modeMenu.click();
    await item('UV 岛选择').click();
    await compactMenu.click();
    await item('视图').hover();
    await item('适应全部').waitFor({state:'visible'});
    const popup=await page.getByRole('menu',{name:'UV 菜单',exact:true}).boundingBox();
    const toggle=await compactMenu.boundingBox();
    assert.ok(popup.y>=toggle.y+toggle.height||popup.y+popup.height<=toggle.y,'long menu leaves its trigger clickable');
    await compactMenu.click();
    await item('视图').waitFor({state:'hidden'});
    await resizeHeader(511);
    assert.equal(await bar.getByRole('button',{name:'UV 岛选择',exact:true}).getAttribute('aria-pressed'),'true');
    assert.ok(await bar.getByRole('button',{name:'视图',exact:true}).isVisible());
    assert.ok(await bar.getByRole('button',{name:'图像通道',exact:true}).isVisible());
    assert.ok(await bar.getByRole('button',{name:'UV 侧栏',exact:true}).isVisible());
    await uv.evaluate((el,style)=>style===null?el.removeAttribute('style'):el.setAttribute('style',style),originalStyle);
  }
  async function checkStatusBars(size){
    async function styles(editor){
      const bar=page.locator(`.editor-area[data-editor="${editor}"] .editor-status-bar:visible`).first();
      return bar.evaluate(element=>{
        const css=getComputedStyle(element);
        return {
          height:element.getBoundingClientRect().height,
          ...Object.fromEntries(['backgroundColor','borderTopWidth','borderTopColor','paddingLeft',
            'paddingRight','fontSize','lineHeight','alignItems','color'].map(key=>[key,css[key]]))
        };
      });
    }
    async function changeEditor(from,to){
      const area=page.locator(`.editor-area[data-editor="${from}"]:visible`).first();
      await trigger(area,'编辑器类型').click();
      await list.getByRole('option',{name:to,exact:true}).click();
    }
    await page.locator('[data-area-mode=modeling]').click();
    const expected=await styles('viewport');
    assert.deepEqual(await styles('scene'),expected);
    assert.deepEqual(await styles('shader'),expected);
    await changeEditor('scene','UV 编辑器');
    await checkDenseUV(page);
    assert.deepEqual(await styles('uv'),expected);
    const uv=page.locator('.editor-area[data-editor=uv]:visible').first();
    const texture=uv.getByLabel('UV 画布',{exact:true});
    await texture.waitFor();
    if(size==='wide')await checkUVHeader(uv);
    // checkUVHeader restores the pane from a synthetic 511 px width. Take the
    // baseline only after the editor's ResizeObserver lays out the real canvas.
    await until(()=>texture.evaluate(el=>parseFloat(el.style.left)===el.closest('.uv-stage').clientWidth/2),
      'UV texture layout after restoring the pane');
    const bounds=await texture.boundingBox();
    const sidebar=uv.getByRole('complementary',{name:'UV 侧栏'});
    await trigger(uv,'展开UV 侧栏').click();
    await sidebar.waitFor();
    assert.deepEqual(await texture.boundingBox(),bounds,'opening the UV sidebar keeps the texture in place');
    await sidebar.getByRole('tab',{selected:true}).click();
    assert.deepEqual(await texture.boundingBox(),bounds,'collapsing to UV tabs preserves the canvas');
    await sidebar.getByRole('tab',{selected:true}).click();
    await sidebar.getByRole('tab',{selected:true}).press('n');
    await sidebar.waitFor({state:'hidden'});
    assert.deepEqual(await texture.boundingBox(),bounds,'closing the UV sidebar preserves the canvas');
    const pull=await trigger(uv,'展开UV 侧栏').boundingBox();
    const x=pull.x+pull.width/2,y=pull.y+pull.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x-130,y,{steps:6});
    await page.mouse.up();
    await sidebar.waitFor();
    assert.deepEqual(await texture.boundingBox(),bounds,'dragging out the UV sidebar preserves the canvas');
    await sidebar.getByRole('tab',{selected:true}).press('n');
    await sidebar.waitFor({state:'hidden'});
    await page.screenshot({path:path.join(evidence,'status-bars-'+size+'.png')});
    await changeEditor('uv','渲染结果');
    assert.deepEqual(await styles('renderResult'),expected);
    await changeEditor('renderResult','大纲视图');
    await page.locator('[data-area-mode=drawing]').click();
    assert.deepEqual(await styles('image'),expected);
  }
  async function exerciseMenu(control,choice,previous,size){
    const name=await control.getAttribute('aria-label');
    await control.click();
    await list.getByRole('option',{name:choice,exact:true}).click();
    assert.ok(await hasFocus(control),name+' returns mouse selection to its trigger');
    await control.press('ArrowDown');
    const selected=list.locator('[role=option][aria-selected=true]');
    assert.equal(await selected.getAttribute('aria-label'),choice);
    if(name==='编辑器类型'){
      const headings=list.locator('.custom-select-group-title');
      assert.deepEqual(await headings.allTextContents(),['常规','动画','材质与图层','数据']);
      assert.equal(await headings.evaluateAll(nodes=>new Set(nodes.map(n=>n.offsetTop)).size),1);
      assert.deepEqual(await list.locator('.select-option-label').evaluateAll(nodes=>
        nodes.filter(n=>n.scrollWidth>n.clientWidth).map(n=>n.textContent)),[]);
      await page.keyboard.press('ArrowLeft');
      assert.equal(await list.locator('.active').getAttribute('aria-label'),'动画属性');
      await page.keyboard.press('ArrowRight');
      assert.equal(await list.locator('.active').getAttribute('aria-label'),choice);
    }
    assert.equal(await selected.locator('.select-option-check:visible').count(),1);
    // The saved row can still be underneath the pointer after keyboard navigation.
    await selected.hover();
    await page.keyboard.press('ArrowUp');
    assert.equal(await list.locator('.active').getAttribute('aria-label'),previous);
    assert.equal(await list.locator('.select-option-check:visible').count(),1);
    const active=list.locator('.custom-select-option.active');
    if(name==='变换工具'){
      const offsets=await active.evaluate(row=>{
        const r=row.getBoundingClientRect(),label=row.querySelector('.select-option-label').getBoundingClientRect();
        return [Math.round(label.left-r.left),Math.round(r.right-row.querySelector('kbd').getBoundingClientRect().right),r.height];
      });
      assert.deepEqual(offsets,[30,7,28],'transform picker and context commands share the same columns');
    }
    assert.notEqual(await active.evaluate(row=>getComputedStyle(row).backgroundColor),
      await selected.evaluate(row=>getComputedStyle(row).backgroundColor),name+' separates the next choice from the saved value');
    await list.screenshot({path:path.join(evidence,size+'-'+name+'.png'),animations:'disabled'});
    await page.keyboard.press('Escape');
    assert.ok(await hasFocus(control),name+' preserves focus on cancel');
    assert.equal(await control.getAttribute('aria-description'),choice);
    await control.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    assert.ok(await hasFocus(control),name+' preserves focus on keyboard confirmation');
    assert.equal(await control.getAttribute('aria-description'),previous);
  }
  async function checkVisiblePickers(root){
    for(const button of await root.locator('.custom-select-button:visible:enabled').all()){
      if(!await button.evaluate(el=>el.previousElementSibling.options.length))continue;
      await button.press('ArrowDown');
      const chosen=list.locator('[role=option][aria-selected=true]:enabled');
      if(await chosen.count())assert.equal(await chosen.locator('.select-option-check:visible').count(),1);
      await page.keyboard.press('Escape');
      assert.ok(await hasFocus(button),await button.getAttribute('aria-label'));
    }
  }
  async function checkMapDialog(size){
    await trigger(library,'从贴图创建材质').click();
    const dialog=page.getByRole('dialog',{name:'从贴图创建材质'});
    const files=await Promise.all(['../public/arachne-icon.png','../../../examples/mavic-4-pro-studio/calibration-mark.png']
      .map(name=>fs.readFile(new URL(name,import.meta.url))));
    const prefix=size+'_工业设备维护标记与保护涂层_面板左侧';
    await dialog.getByLabel('导入材质贴图').setInputFiles(['BaseColor','Albedo'].map((suffix,index)=>({
      name:prefix+'_'+suffix+'.png',mimeType:'image/png',buffer:files[index]
    })));
    await dialog.getByRole('status').filter({hasText:'项待选择'}).waitFor();
    const color=trigger(dialog,'颜色');
    await color.click();
    const candidate=list.locator('.select-option-with-detail').first();
    const plain=list.locator('[role=option]').first();
    assert.ok(await candidate.locator('img').count());
    assert.ok(await candidate.locator('.select-option-label').evaluate(label=>label.scrollWidth<=label.clientWidth),
      'The full candidate filename can be read inside the menu');
    const start=locator=>locator.evaluate(el=>el.getBoundingClientRect().left);
    assert.ok(Math.abs(await start(plain.locator('.select-option-label'))-await start(candidate.locator('.select-option-label')))<1);
    const chosenName=await candidate.getAttribute('aria-label');
    await candidate.click();await color.press('ArrowDown');
    assert.equal(await list.locator('[aria-selected=true]').getAttribute('aria-label'),chosenName);
    await list.screenshot({path:path.join(evidence,size+'-map-picker.png'),animations:'disabled'});
    await page.keyboard.press('Escape');assert.ok(await hasFocus(color));
    await checkVisiblePickers(dialog);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
  }
  async function contextPreview(target,size,workspace){
    await target.click({button:'right'});
    const menu=page.getByRole('menu').filter({visible:true}),rows=menu.locator('[role=menuitem]:enabled');
    if(workspace==='modeling'){
      // Releasing the same right click must keep the menu open. A new
      // pointer press outside the menu should still dismiss it.
      await menu.waitFor({state:'visible'});
      await page.mouse.click(1,1);
      await menu.waitFor({state:'hidden'});
      await target.click({button:'right'});
    }
    await rows.nth(1).hover();
    assert.ok(await hasFocus(rows.nth(1)),workspace+' hover moves the keyboard cursor');
    const colors=row=>row.evaluate(item=>{
      const css=getComputedStyle(item);
      return [css.backgroundColor,css.color];
    });
    const highlight=await colors(rows.nth(1));
    await page.keyboard.press('ArrowDown');
    assert.ok(await hasFocus(rows.nth(2)),workspace+' keyboard navigation starts at the hovered command');
    assert.deepEqual(await colors(rows.nth(2)),highlight,workspace+' uses one menu highlight for mouse and keyboard');
    assert.notEqual((await colors(rows.nth(1)))[0],highlight[0]);
    const layout=await menu.getByRole('menuitem').evaluateAll(items=>items.map(item=>{
      const row=item.getBoundingClientRect(),label=item.querySelector('.scene-menu-label').getBoundingClientRect();
      const kbd=item.querySelector('kbd').getBoundingClientRect();
      return [Math.round(label.left-row.left),Math.round(row.right-kbd.right),row.height];
    }));
    assert.ok(layout.every(([left,right,height])=>left===30&&right===7&&height>=28),workspace+' command columns');
    const bounds=await menu.boundingBox(),view=page.viewportSize();
    assert.ok(bounds.x>=0&&bounds.y>=0&&bounds.x+bounds.width<=view.width&&bounds.y+bounds.height<=view.height);
    await rows.nth(1).hover();
    await menu.screenshot({path:path.join(evidence,size+'-'+workspace+'-context.png'),animations:'disabled'});
    if(workspace==='drawing'){
      const platform=await page.evaluate(()=>navigator.platform);
      assert.equal(await menu.getByRole('menuitem',{name:'盖印可见图层'}).locator('kbd').textContent(),menuShortcut('Mod+Alt+Shift+E',platform));
      await page.screenshot({path:path.join(evidence,'drawing-menu-'+size+'.png'),animations:'disabled'});
    }
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
  }
  async function checkSearch(input){
    const read=()=>input.evaluate(el=>{
      const field=el.closest('.editor-search-field'),css=getComputedStyle(field);
      return [field.getBoundingClientRect().height,css.backgroundImage,css.paddingLeft,css.backgroundColor,
        getComputedStyle(el).outlineStyle,css.borderTopWidth==='0px'||css.borderTopColor==='rgba(0, 0, 0, 0)'];
    });
    await input.blur();await page.mouse.move(0,0);
    const rest=await read();
    await input.hover();const hover=await read();
    await input.fill('搜索测试');const focus=await read();
    assert.notEqual(hover[3],rest[3],await input.getAttribute('aria-label')+' hover');assert.notEqual(focus[3],hover[3]);
    for(const state of [rest,hover,focus]){
      assert.equal(state[4],'none','search input has no focus ring');
      assert.ok(state[5],'search field uses fill instead of a visible border');
    }
    await input.fill('');await input.blur();
    return [rest,hover,focus];
  }
  async function menuAndSelection(size){
    await show('modeling');
    const model=page.locator('.editor-area[data-editor=viewport]').first();
    const header=model.locator(':scope > .area-header');
    await checkObjectCommands(header);
    const missing=await page.locator('.app-menus .paint-menu-content :is(button,a)').evaluateAll(rows=>
      rows.filter(row=>!row.querySelector(':scope > svg.chrome-icon')).map(row=>row.id));
    assert.deepEqual(missing,[],'Every top-level command and import format has artwork');
    for(const name of ['添加','物体','交互模式','变换枢轴']){
      await trigger(header,name).click();
      if(name==='交互模式')await checkModeMenu();
      const rows=page.locator('.scene-context-menu:popover-open [role=menuitem],.custom-select-menu [role=option]');
      const icons=await rows.evaluateAll(rows=>rows.map(row=>{
        const icon=row.querySelector('svg.chrome-icon');
        return icon?.getBoundingClientRect().width===16&&icon.getAttribute('aria-hidden')==='true'?icon.innerHTML:null;
      }));
      assert.ok(icons.length,name+' opens its menu');
      assert.deepEqual((await rows.allTextContents()).filter((_,i)=>!icons[i]),[],
        name+' has a visible icon on every item, including disabled commands');
      if(name==='添加')assert.equal(new Set(icons.slice(0,4)).size,4,'mesh, loft, light and camera have distinct icons');
      await trigger(header,name).click();
      assert.equal(await rows.count(),0,name+' collapses on the second click');
      await trigger(header,name).click();
      assert.ok(await rows.count(),name+' opens again on the third click');
      await page.keyboard.press('Escape');
    }
    await trigger(header,'添加').click();await trigger(header,'物体').click();
    assert.equal(await trigger(header,'添加').getAttribute('aria-expanded'),'false');
    assert.equal(await trigger(header,'物体').getAttribute('aria-expanded'),'true');
    await trigger(header,'物体').click();
    await page.mouse.move(0,0);
    const surface=button=>button.evaluate(el=>{
      const style=getComputedStyle(el);
      return [el.getBoundingClientRect().height,style.backgroundColor,style.backgroundImage,style.borderRadius];
    });
    const more=header.locator('.area-menu>summary');
    const plain=()=>more.evaluate(el=>[getComputedStyle(el).backgroundColor,getComputedStyle(el).color]);
    const idle=await plain();assert.equal(idle[0],'rgba(0, 0, 0, 0)');
    await more.hover();assert.deepEqual(await plain(),idle);
    await more.click();assert.ok(await more.evaluate(el=>el.parentElement.open));assert.deepEqual(await plain(),idle);
    await more.click();
    assert.equal(await more.evaluate(el=>el.parentElement.open),false,'area menu collapses on the second click');
    const file=page.locator('.app-menus summary').filter({hasText:'文件'}),importer=page.locator('#file-import-trigger');
    await file.click();await importer.click();assert.equal(await importer.getAttribute('aria-expanded'),'true');
    await importer.click();assert.equal(await importer.getAttribute('aria-expanded'),'false');
    assert.equal(await file.evaluate(el=>el.parentElement.open),true,'closing the import submenu preserves the File menu');
    await file.hover();await importer.hover();await page.locator('#file-import-options').waitFor();
    await importer.click();assert.equal(await importer.getAttribute('aria-expanded'),'false','click also closes a hover-opened submenu');
    await file.click();
    const outline=page.getByRole('searchbox',{name:'搜索物体',exact:true}),properties=page.getByRole('searchbox',{name:'搜索当前属性',exact:true});
    const left=input=>input.evaluate(el=>el.closest('.editor-search-field').getBoundingClientRect().left);
    assert.ok(Math.abs(await left(outline)-await left(properties))<2,'sidebar searches share a leading edge');
    const searchStyle=await checkSearch(outline);assert.deepEqual(await checkSearch(properties),searchStyle);
    await properties.focus();await page.screenshot({path:path.join(evidence,size+'-header-search.png')});await properties.blur();
    const strip=await header.locator('.editor-toolbar.area-header-controls').evaluate(el=>{
      const style=getComputedStyle(el);
      return [style.backgroundColor,style.borderBottomWidth];
    });
    assert.deepEqual(strip,['rgba(0, 0, 0, 0)','0px'],size+' controls blend into the viewport header');
    const reference=await surface(trigger(header,'交互模式'));
    assert.notEqual(reference[2],'none','Collapsed menus advertise that they can expand');
    for(const picker of await page.getByRole('button',{name:'编辑器类型',exact:true}).all()){
      const style=await picker.evaluate(button=>{
        const css=getComputedStyle(button),arrow=getComputedStyle(button,'::after');
        return [button.offsetWidth,css.backgroundColor,css.backgroundImage,arrow.width,arrow.borderRightWidth];
      });
      assert.deepEqual(style,[30,'rgba(0, 0, 0, 0)','none','4px','1px'],size+' compact editor switcher');
    }
    for(const name of ['视图','建模选择','添加','物体','变换工具','变换坐标系','变换枢轴','三维游标','操纵器设置','叠加层设置','着色设置'])
      assert.deepEqual(await surface(trigger(header,name)),reference,size+' collapsed '+name);
    assert.equal(await trigger(header,'框选').evaluate(el=>getComputedStyle(el).backgroundImage),'none');
    const pressed=header.locator('.viewport-display-button[aria-pressed=true]').first();
    const chrome=await pressed.evaluate(button=>({
      pressed:getComputedStyle(button).backgroundColor,
      textSelection:getComputedStyle(button,'::selection').backgroundColor
    }));
    for(const [state,color] of Object.entries(chrome))
      assert.match(color,/^rgba?\((\d+), \1, \1(?:, [\d.]+)?\)$/,size+' '+state+' '+color);
    await header.screenshot({path:path.join(evidence,size+'-viewport-header.png'),animations:'disabled'});
    await contextPreview(page.getByRole('button',{name:'立方体',exact:true}),size,'modeling');
    const selectMenu=trigger(header,'建模选择');
    await selectMenu.click();
    assert.equal(await selectMenu.getAttribute('aria-expanded'),'true');
    assert.equal((await surface(selectMenu))[2],reference[2],size+' expanded selection menu keeps its chevron');
    assert.ok(await page.getByRole('menu',{name:'建模选择'}).getByRole('menuitem',{name:'按名称选择'}).isVisible());
    await selectMenu.click();
    assert.equal(await selectMenu.getAttribute('aria-expanded'),'false');
    assert.equal(await page.getByRole('menu',{name:'建模选择'}).isVisible(),false);
    await selectMenu.click();
    await page.keyboard.press('Escape');
    assert.equal(await selectMenu.getAttribute('aria-expanded'),'false');
    await exerciseMenu(trigger(model,'变换工具'),'旋转','移动',size);
    const nodeArea=page.locator('.editor-area[data-editor=shader]').first();
    const id=await nodeArea.getAttribute('data-area-id');
    const area=page.locator('[data-area-id="'+id+'"].editor-area');
    await exerciseMenu(trigger(area,'编辑器类型'),'纹理集','材质节点编辑器',size);
    await model.locator('summary[aria-label="着色设置"]').press('ArrowDown');
    await until(()=>hasFocus(trigger(model,'视口材质通道')),'focus visible channel picker');
    await exerciseMenu(trigger(model,'视口材质通道'),'颜色','完整材质',size);
    await page.keyboard.press('Escape');
    await show('material');
    const stack=page.locator('.editor-area[data-editor=layers]').first(),filter=trigger(stack,'图层栈通道');
    assert.deepEqual(await checkSearch(resourceSearch),searchStyle);
    const layerSearch=page.locator('#layer-search');
    await page.locator('#toggle-layer-search').click();assert.deepEqual(await checkSearch(layerSearch),searchStyle);await page.locator('#toggle-layer-search').click();
    await exerciseMenu(filter,'颜色','全部通道',size);
    const mix=stack.getByRole('button',{name:'深海蓝 · 抗氧化半哑光金属底漆 · 颜色混合模式',exact:true});
    assert.equal((await surface(mix))[2],reference[2],size+' layer mix keeps its chevron');
    await mix.click();
    await page.getByRole('option',{name:'正片叠底',exact:true}).waitFor();
    await page.keyboard.press('Escape');
    for(const button of [filter,mix])
      assert.ok(await button.evaluate(el=>el.scrollWidth<=el.clientWidth),
        size+' '+await button.getAttribute('aria-label')+' '+await button.evaluate(el=>[el.clientWidth,el.scrollWidth]));
    const tileA=library.locator('[data-resource-id=sample-0]'),tileB=library.locator('[data-resource-id=sample-1]');
    await tileA.click();await tileB.hover();
    const layer=page.locator('.editor-area[data-editor=layers] :is(.editor-layer-name,.layer-select)').first();
    const tabStops=await page.locator('button:visible:enabled,input:visible:enabled,[tabindex="0"]:visible,summary:visible').count();
    for(let tab=0;tab<tabStops&&!await hasFocus(layer);tab++)await page.keyboard.press('Tab');
    assert.equal(await tileA.getAttribute('aria-pressed'),'true');
    assert.equal(await tileB.getAttribute('aria-pressed'),'false');
    assert.ok(await tileB.evaluate(b=>b.matches(':hover')));
    assert.ok(await layer.evaluate(b=>b.matches(':focus-visible')));
    assert.ok(await hasFocus(layer));
    await library.screenshot({path:path.join(evidence,size+'-resources.png')});
    await page.screenshot({path:path.join(evidence,size+'-layer-focus.png')});
    await layer.press('Enter');
    assert.equal(await layer.getAttribute('aria-pressed'),'true');
    assert.ok(await hasFocus(layer),'selecting the layer keeps keyboard focus in its row');
    await contextPreview(layer,size,'material');
    await show('drawing');
    const imageFilter=page.getByRole('button',{name:'筛选图像图层',exact:true});await imageFilter.click();
    assert.deepEqual(await checkSearch(page.getByRole('searchbox',{name:'搜索图像图层',exact:true})),searchStyle);await imageFilter.click();
  }
  const uvOnly=process.argv.includes('--uv-sidebar-smoke');
  for(const [size,dimensions] of [['wide',{width:1440,height:940}],['narrow',{width:900,height:630}]]){
    await page.setViewportSize(dimensions);
    await checkStatusBars(size);
    if(uvOnly){
      assert.deepEqual(errors,[]);
      console.log('PASS UV sidebar keeps texture bounds at '+dimensions.width+' px');
      if(size==='narrow')return;
      continue;
    }
    if(size==='narrow'){
      const tab=page.locator('[data-area-mode=modeling]');
      await tab.click();await tab.press('End');
      await page.locator('[data-area-mode=animation][aria-pressed=true]').waitFor();
      const tabs=page.locator('.motion-tabs');
      await checkMotionRail();
      await page.keyboard.press('Control+PageDown');
      assert.equal(await tab.getAttribute('aria-pressed'),'true');
      await page.keyboard.press('Control+PageUp');
      await tabs.waitFor();
      const picker=page.locator('#command-picker'),query=picker.locator('#command-search');
      await page.keyboard.press('F3');await query.fill('导出动画');
      const result=picker.locator('.picker-row-name');
      assert.equal(await result.innerText(),'导出动画');
      await result.click({button:'right'});
      await page.keyboard.press('Escape');
      await page.keyboard.press('q');
      assert.equal(await picker.locator('strong').innerText(),'快速收藏');
      assert.equal(await result.innerText(),'导出动画');
      await page.keyboard.press('Alt+Enter');
      assert.equal(await result.count(),0);
      await page.keyboard.press('Escape');
      assert.ok(await tabs.evaluate(el=>el.scrollWidth<=el.clientWidth));
      const header=page.locator('[data-editor=viewport]>.area-header').first();
      const offset=()=>header.locator('.area-header-tools').evaluate(el=>el.scrollLeft);
      await header.getByLabel('向右滚动工具栏').click();
      assert.ok(await offset()>0);
      await header.getByLabel('向左滚动工具栏').click();
      assert.equal(await offset(),0);
      await tab.click();
    }
    await menuAndSelection(size);
    for(const workspace of ['modeling','material','drawing']){
      await show(workspace);
      if(workspace==='drawing')assert.equal(await shelf('图片').getAttribute('aria-selected'),'true');
      if(workspace==='material')assert.equal(await shelf('材质').getAttribute('aria-selected'),'true');
      await checkVisiblePickers(page.locator('#workspace'));
      const widths=await page.evaluate(()=>({document:document.documentElement.scrollWidth,window:innerWidth}));
      assert.ok(widths.document<=widths.window);
      if(workspace==='drawing'){
        await contextPreview(page.locator('.document-layer-name:visible').first(),size,'drawing');
        const fit=await page.locator('.document-layer-actions:visible').first().evaluate(bar=>{
          const bounds=bar.getBoundingClientRect();
          return [...bar.querySelectorAll('button')].every(button=>{
            const r=button.getBoundingClientRect();
            return r.width>0&&r.left>=bounds.left&&r.right<=bounds.right+.5&&r.bottom<=bounds.bottom+.5;
          });
        });
        assert.ok(fit,'all eight layer actions fit inside the footer');
        await page.getByRole('button',{name:'图像尺寸操作',exact:true}).click();
        await page.getByRole('option',{name:'画布尺寸',exact:true}).click();
        const dialog=page.getByRole('dialog',{name:'画布尺寸',exact:true});
        const left=dialog.getByRole('button',{name:'左中',exact:true});
        await left.click();
        assert.equal(await left.getAttribute('aria-pressed'),'true');
        await dialog.getByLabel('宽度（像素）').focus();
        await page.mouse.move(0,0);
        const footer=await dialog.locator('footer').boundingBox(),apply=await dialog.getByRole('button',{name:'应用',exact:true}).boundingBox();
        assert.ok(apply.y>footer.y&&apply.y+apply.height<footer.y+footer.height,'dialog actions fit inside the footer');
        const fills=await dialog.locator('.image-anchor-grid button').evaluateAll(buttons=>new Set(buttons.map(b=>getComputedStyle(b).backgroundColor)).size);
        assert.ok(fills>1,'selected anchor has a visible fill');
        await dialog.screenshot({path:path.join(evidence,'canvas-size-'+size+'.png')});
        await dialog.getByRole('button',{name:'取消',exact:true}).click();
      }else if(workspace==='material'){
        const settings=page.locator('#layers .layer-row:visible').first();
        const mode=await settings.locator('.custom-select-button').boundingBox();
        const opacity=await settings.locator('.layer-inline-opacity').boundingBox();
        assert.ok(Math.abs((mode.y+mode.height/2)-(opacity.y+opacity.height/2))<2,'blend and opacity share one row');
        const sets=page.locator('.texture-set-editor:visible').first();
        await sets.locator('.texture-set-row[aria-pressed=true]').waitFor();
        assert.equal(await sets.locator('.texture-set-list :is(input,details,canvas,[data-solo])').count(),0);
        assert.equal(await sets.locator('.texture-config[hidden]').count(),1,'UDIM starts collapsed');
        assert.equal(await sets.locator(':is(input,details,canvas,[data-solo]):visible').count(),0);
        if(size==='narrow'){
          const panels=page.locator('[data-editor=properties] .property-inspector > details.property-section:visible');
          assert.ok(await panels.count()>1);
          const first=panels.first().locator('summary').first();
          await first.hover();
          assert.match(await page.locator('.status-hints').innerText(),/单独展开/);
          await first.click({modifiers:['Meta']});
          assert.deepEqual(await panels.evaluateAll(items=>items.filter(e=>e.open).map(e=>items.indexOf(e))),[0]);
          await first.click({modifiers:['Shift']});
          assert.ok(await panels.evaluateAll(items=>items.every(e=>!e.open)));
          const [start,end]=await panels.evaluateAll(items=>items.slice(0,2).map(p=>{
            const rect=p.firstElementChild.getBoundingClientRect();
            return [rect.x+20,rect.y+10];
          }));
          await page.mouse.move(...start);await page.mouse.down();
          await page.mouse.move(...end,{steps:5});await page.mouse.up();
          assert.deepEqual(await panels.evaluateAll(items=>items.map(e=>e.open)),await panels.evaluateAll(items=>items.map((_,i)=>i<2)));
          await first.click({modifiers:['Shift']});
          await first.click({modifiers:['Shift']});
          assert.ok(await panels.evaluateAll(items=>items.every(e=>e.open)));
        }
        await sets.screenshot({path:path.join(evidence,'texture-sets-'+size+'.png')});
        assert.equal(await sets.getByRole('button',{name:'编辑图层与蒙版'}).count(),0);
      }
      await page.screenshot({path:path.join(evidence,workspace+'-'+size+'.png')});
    }
  }
  const imageEditor=page.locator('.editor-area[data-editor=image]').first();
  const toolOptions=imageEditor.getByRole('group',{name:'图像工具选项',exact:true});
  const measureToolbar=()=>toolOptions.evaluate(control=>({height:control.clientHeight,top:control.getBoundingClientRect().top}));
  const brushGeometry=await measureToolbar();
  for(const tool of ['橡皮擦','矩形选区','多边形套索','渐变工具','形状工具','抓手','画笔']){
    if(tool==='多边形套索'){
      await imageEditor.getByRole('button',{name:'套索',exact:true}).click({button:'right'});
      await page.getByRole('menuitem',{name:tool,exact:true}).click();
    }else await imageEditor.getByRole('button',{name:tool,exact:true}).click();
    assert.deepEqual(await measureToolbar(),brushGeometry,tool+' must not resize the toolbar');
  }
  const tip=imageEditor.getByRole('button',{name:'笔尖参数',exact:true});
  await tip.click();
  const tipOptions=imageEditor.getByRole('dialog',{name:'笔尖参数',exact:true});
  await tipOptions.waitFor();
  await tipOptions.getByRole('spinbutton',{name:'流量',exact:true}).waitFor();
  await page.screenshot({path:path.join(evidence,'drawing-narrow-brush-tip.png')});
  await page.keyboard.press('Escape');
  await tipOptions.waitFor({state:'hidden'});
  const modifier=process.platform==='darwin'?'Meta':'Control';
  await canvas.focus();await page.keyboard.press(modifier+'+a');await page.keyboard.press(modifier+'+t');
  await toolOptions.locator('.document-current-tool').filter({hasText:'自由变换'}).waitFor();
  assert.deepEqual(await measureToolbar(),brushGeometry);
  await page.screenshot({path:path.join(evidence,'drawing-narrow-transform.png')});
  assert.equal(await page.evaluate(()=>dispatchEvent(new Event('beforeunload',{cancelable:true}))),false);
  assert.equal((await page.evaluate(()=>window.arachneNativeHost.prepareToCloseAsync())).state,'editing');
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(()=>dispatchEvent(new Event('beforeunload',{cancelable:true}))),true);
  assert.equal((await api(route)).revision,project.revision+1);
  await shelf('笔刷').click();
  await scope.click();
  await page.getByRole('option',{name:'个人',exact:true}).click();
  await resourceSearch.fill('喷涂');
  await show('material');
  assert.equal(await shelf('材质').getAttribute('aria-selected'),'true');
  assert.equal(await resourceSearch.inputValue(),'');
  assert.match(await scope.innerText(),/当前项目/);
  await show('drawing');
  assert.equal(await shelf('笔刷').getAttribute('aria-selected'),'true');
  assert.equal(await resourceSearch.inputValue(),'喷涂');
  assert.match(await scope.innerText(),/个人/);
  await page.evaluate(()=>window.arachneNativeHost.prepareToCloseAsync());
  await page.reload();
  await shelf('笔刷').waitFor();
  assert.equal(await shelf('笔刷').getAttribute('aria-selected'),'true');
  assert.equal(await resourceSearch.inputValue(),'喷涂');
  assert.match(await scope.innerText(),/个人/);

  await page.setViewportSize({width:1200,height:800});
  const libraryArea=await library.getAttribute('data-area-id');
  const secondary=page.locator('.editor-area[data-area-id="'+libraryArea+'"]');
  const editorPicker=secondary.getByRole('button',{name:'编辑器类型',exact:true});
  await editorPicker.click();
  await page.getByRole('option',{name:'材质节点编辑器',exact:true}).click();
  await secondary.locator('.shader-editor').waitFor();
  await canvas.focus();
  await secondary.locator('.shader-stage').focus();
  for(const action of ['copyMerged','pasteInPlace'])
    assert.equal(await page.evaluate(action=>window.arachneNativeHost.command(action,{nativeEdit:true}),action),false);
  await canvas.focus();
  assert.equal(await page.evaluate(()=>window.arachneNativeHost.command('copyMerged',{nativeEdit:true})),true);
  await imageEditor.getByText(/已合并复制 4096 × 4096 px/).waitFor();
  await editorPicker.click();
  await page.getByRole('option',{name:'资源库',exact:true}).click();
  assert.equal(await shelf('笔刷').getAttribute('aria-selected'),'true');

  await show('modeling');
  const cdp=await page.context().newCDPSession(page);
  const readBuffer=()=>viewport.evaluate(host=>{
    const canvas=host.querySelector('canvas');
    return {ratio:Number(host.dataset.pixelRatio),width:canvas.width,height:canvas.height,cssWidth:host.clientWidth,cssHeight:host.clientHeight};
  });
  const settledBuffer=()=>until(async()=>{
    const frame=await readBuffer();
    return frame.width===Math.floor(frame.cssWidth*frame.ratio)&&frame.height===Math.floor(frame.cssHeight*frame.ratio)&&frame;
  },'viewport buffer matching panel dimensions');
  const first=await settledBuffer();
  assert.deepEqual([first.ratio,first.width,first.height],[1,first.cssWidth,first.cssHeight]);
  for(const ratio of [1.25,2,1]){
    await cdp.send('Emulation.setDeviceMetricsOverride',{width:1200,height:800,deviceScaleFactor:ratio,mobile:false});
    // CDP changes devicePixelRatio without necessarily delivering an OS resize
    // or resolution media event. Signal the change without altering the CSS box.
    assert.equal(await page.evaluate(()=>devicePixelRatio),ratio);
    await page.evaluate(()=>window.dispatchEvent(new Event('resize')));
    const next=await until(async()=>{const frame=await readBuffer();return frame.ratio===ratio&&frame;},'viewport scale '+ratio);
    assert.deepEqual([next.cssWidth,next.cssHeight],[first.cssWidth,first.cssHeight]);
    assert.deepEqual([next.width,next.height],[Math.floor(first.cssWidth*ratio),Math.floor(first.cssHeight*ratio)]);
  }
  const shadingMenu=page.locator('.editor-area[data-editor=viewport]').first().getByRole('button',{name:'着色设置',exact:true});
  const displaySpace=page.getByRole('button',{name:'视口显示空间',exact:true});
  const readDisplay=()=>viewport.evaluate(host=>[host.dataset.displayColorSpace,host.querySelector('canvas').getContext('webgl2').drawingBufferColorSpace]);
  async function expectDisplay(space){
    try{
      await until(async()=>(await readDisplay()).every(value=>value===space),'工作台视口 '+space);
    }catch(error){
      console.error('Viewport color state',await readDisplay(),await page.locator('select[aria-label="视口显示空间"]').evaluateAll(
        inputs=>inputs.map(input=>[input.value,input.closest('.editor-area')?.dataset.areaId])),errors);
      throw error;
    }
  }
  await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'color-gamut',value:'p3'}]});
  await expectDisplay('display-p3');
  await shadingMenu.click();assert.match(await displaySpace.innerText(),/Display P3/);
  await shadingMenu.locator('..').screenshot({path:path.join(evidence,'viewport-p3-menu.png')});
  await displaySpace.click();await page.getByRole('option',{name:'sRGB 校对',exact:true}).click();
  await expectDisplay('srgb');await page.keyboard.press('Escape');
  await page.evaluate(()=>window.arachneNativeHost.prepareToCloseAsync());
  await page.reload();await viewport.waitFor();await expectDisplay('srgb');
  await shadingMenu.click();assert.match(await displaySpace.innerText(),/sRGB 校对/);
  await displaySpace.click();await page.getByRole('option',{name:'跟随屏幕',exact:true}).click();
  await expectDisplay('display-p3');
  await cdp.send('Emulation.setEmulatedMedia',{features:[{name:'color-gamut',value:'srgb'}]});
  await expectDisplay('srgb');assert.match(await displaySpace.innerText(),/跟随屏幕 \(sRGB\)/);
  await page.keyboard.press('Escape');
  await cdp.detach();
  const split=page.getByRole('separator',{name:'调整区域高度',exact:true}).first();
  const ratio=()=>split.getAttribute('aria-valuenow');
  const defaultRatio=await ratio();
  // Closing the display menu changes the panel's height before the delayed
  // drawing-buffer resize. Start observing only after that resize has settled.
  await settledBuffer();
  const previousHeight=await viewport.evaluate(host=>{
    const canvas=host.querySelector('canvas');
    const initialHeight=canvas.height;
    let resized=0,clearedWithoutDraw=0,reprojectedBeforeResize=false;
    const cameraChanged=()=>{
      if(canvas.height===initialHeight&&host.clientHeight!==initialHeight)reprojectedBeforeResize=true;
    };
    host.addEventListener('viewport-camera',cameraChanged);
    const observer=new MutationObserver(records=>{
      if(!records.some(({attributeName:name})=>name==='width'||name==='height'))return;
      resized++;
      if(!records.some(({attributeName:name})=>name==='data-frames'))clearedWithoutDraw++;
    });
    observer.observe(canvas,{attributeFilter:['width','height','data-frames']});
    window.viewportResizeResult=()=>{
      observer.disconnect();host.removeEventListener('viewport-camera',cameraChanged);
      return {resized,clearedWithoutDraw,reprojectedBeforeResize};
    };
    return canvas.height;
  });
  const divider=await split.boundingBox();
  assert.ok(divider);
  const dividerX=divider.x+divider.width/2,dividerY=divider.y+divider.height/2;
  await page.mouse.move(dividerX,dividerY);
  await page.mouse.down();
  await page.mouse.move(dividerX,dividerY-64,{steps:6});
  await page.waitForFunction(height=>{
    const host=document.querySelector('.editor-viewport[data-state=ready]');
    const canvas=host?.querySelector('canvas');
    return canvas&&canvas.height!==height&&canvas.height===Math.floor(host.clientHeight*Number(host.dataset.pixelRatio));
  },previousHeight);
  const resize=await page.evaluate(()=>window.viewportResizeResult());
  await page.mouse.up();
  assert.equal(resize.reprojectedBeforeResize,true,'The live projection must follow the panel before reallocating the buffer');
  assert.ok(resize.resized>0);
  assert.equal(resize.clearedWithoutDraw,0,'Viewport buffer resize and redraw must occur together during the drag');
  const customRatio=await ratio();assert.notEqual(customRatio,defaultRatio);
  await page.evaluate(()=>window.arachneNativeHost.prepareToCloseAsync());
  await page.reload();await viewport.waitFor();
  assert.equal(await ratio(),customRatio,'Reload retains the user-resized layout');
  await page.evaluate(()=>{
    const write=Storage.prototype.setItem;
    window.restoreLayoutStorage=()=>{Storage.prototype.setItem=write;};
    Storage.prototype.setItem=function(key,value){
      if(key==='arachne-area-workspaces-v1')throw new DOMException('layout quota test','QuotaExceededError');
      return write.call(this,key,value);
    };
  });
  await split.focus();await split.press('ArrowUp');
  const pendingRatio=await ratio();assert.notEqual(pendingRatio,customRatio);
  const recovery=page.locator('.area-layout-save');
  await recovery.getByRole('alert').filter({hasText:'浏览器存储空间不足'}).waitFor();
  assert.equal(await page.locator('#project-save-state').textContent(),'布局未保存');
  assert.equal((await page.evaluate(()=>window.arachneNativeHost.prepareToCloseAsync())).state,'unsaved');
  assert.equal(await ratio(),pendingRatio);
  await page.evaluate(()=>window.restoreLayoutStorage());
  await recovery.getByRole('button',{name:'重试保存布局',exact:true}).click();
  await recovery.waitFor({state:'hidden'});
  assert.equal((await page.evaluate(()=>window.arachneNativeHost.prepareToCloseAsync())).state,'ready');
  await page.reload();await viewport.waitFor();
  assert.equal(await ratio(),pendingRatio);
  for(const [size,width,height] of [['wide',1440,940],['narrow',900,630]]){
    await page.setViewportSize({width,height});await show('material');await checkMapDialog(size);
    await page.getByRole('button',{name:'设置',exact:true}).click();
    await checkVisiblePickers(page.locator('#settings-dialog'));
    await page.getByRole('button',{name:'取消',exact:true}).click();
    await page.locator('.paint-menu>summary').filter({hasText:'文件'}).click();
    await page.locator('#open-delivery').click();
    await checkVisiblePickers(page.locator('#delivery-dialog'));
    await page.keyboard.press('Escape');
    await page.locator('#delivery-dialog').waitFor({state:'hidden'});
  }
  assert.deepEqual(errors,[]);
  console.log('PASS checked menu values, pointer and keyboard selection, focus return, resource hover and layer focus at both sizes');
  console.log('PASS long map candidates align names across rows with and without thumbnail previews');
  console.log('PASS all three workspaces at 1440 and 900 px; viewport reallocates its buffer at 125%, 200% and 100% without a CSS resize');
  console.log('PASS narrow drawing toolbar keeps its height across eight tools and transform, with reachable brush settings');
  console.log('PASS drawing defaults to image assets, and drawing and material remember their separate library tabs after reload');
  console.log('PASS native image clipboard commands follow the focused editor in a mixed workspace');
  console.log('PASS custom layout reload, browser quota error, quit protection and retry without losing the layout');
}
try{await verify();}catch(error){console.error(logs);throw error;}
finally{
  await browser?.close();
  if(server.exitCode===null&&server.signalCode===null){const stopped=once(server,'exit');server.kill();await stopped;}
  if(evidence!==data)console.log('Workspace verification images:',evidence);
}
