import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import net from 'node:net';
import {readFile,writeFile} from 'node:fs/promises';
import {createTestRun} from './test-run-directory.mjs';
import path from 'node:path';
import sharp from 'sharp';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {checkAlignment} from './drawing-alignment-m01.mjs';
import {checkSvgText} from './drawing-svg-text.mjs';
import {checkSvgExchange,checkSvgBatch,checkSvgBitmaps} from './drawing-svg-exchange.mjs';

const root=path.resolve(import.meta.dirname,'..');
await using runDirectory=await createTestRun('arachne-vector-');
const data=runDirectory.path;
// Exercise the exact same project budget on low- and high-memory CI hosts.
const imageLayers=160;
await writeFile(path.join(data,'workbench-settings.json'),
  JSON.stringify({revision:1,settings:{version:2,preferences:{studio:{limitImageLayers:imageLayers}}}}));
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address();
await new Promise(resolve=>socket.close(resolve));
const origin='http://127.0.0.1:'+port;
const env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',ARACHNE_BLENDER:path.join(data,'no-blender')};
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:root,env,windowsHide:true});
let logs='',browser;
for(const stream of [server.stdout,server.stderr])stream.on('data',chunk=>{logs=(logs+chunk).slice(-9000);});

async function until(read,label,timeout=45000){
  for(const end=Date.now()+timeout;Date.now()<end;){
    const result=await read();
    if(result)return result;
    await delay(100);
  }
  throw Error('等待超时：'+label);
}
async function api(route,body,expected=200){
  const response=await fetch(origin+route,body===undefined?{}:{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const result=await response.json();
  assert.equal(response.status,expected,JSON.stringify(result));
  return result;
}

try{
  await until(()=>fetch(origin+'/api/health').then(response=>response.ok,()=>false),'本机服务');
  const {project}=JSON.parse(execFileSync(path.join(root,process.platform==='win32'?'arachne.exe':'arachne'),
    ['project','open',path.resolve(root,'../../examples/m01/M-01.arcd'),'--data-dir',data,'--json'],{env}));
  const projectRoute='/api/projects/'+project,paintRoute=projectRoute+'/paint';
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(13000);
  const errors=[];
  page.on('pageerror',error=>{console.error(error.message);errors.push(error.message);});
  await page.goto(origin+'/?project='+project);
  // Loading the 4K sample can take longer than an individual editor action.
  const drawing=page.locator('[data-area-mode=drawing]');
  await page.locator('[data-area-mode=drawing]:enabled').waitFor({timeout:45000});
  await drawing.click();
  const editor=page.locator('.editor-area[data-editor=image]').first();
  const files=(text)=>({name:'vector.svg',mimeType:'image/svg+xml',buffer:Buffer.from(text)});
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 160 90">'+
    '<defs><linearGradient id="grad"><stop offset="0%" stop-color="#0022ff"/><stop offset="100%" stop-color="#ffdd11"/></linearGradient></defs>'+
    '<g transform="translate(10,5)"><rect id="base" width="80" height="54" fill="url(#grad)"/>'+
    '<circle id="cut" cx="78" cy="30" r="23" fill="#00cc33"/>'+
    '<path id="ring" fill="#bb1100" fill-rule="evenodd" d="M110 30 H146 V58 H110Z M120 40 H136 V52 H120Z"/>'+
    '<path id="wavy" d="M5 70 Q15 56 25 71 C45 90 85 45 120 72" fill="none" stroke="#112233" stroke-width="2"/></g></svg>';
  page.on('console',message=>{if(message.type()==='error')console.error(message.text().slice(0,210));});
  await editor.locator('input[aria-label="选择图片作为新文档"]').setInputFiles(files(svg));
  const read=async()=>Object.values((await api(projectRoute)).paint.imageDocuments??{}).find(d=>d.name==='vector.svg');
  const doc=await until(read,'SVG 导入',8000);
  assert.deepEqual([doc.width,doc.height],[320,180]);
  const [base,cut,ring,wavy]=doc.layers;
  assert.equal(ring.maskEnabled,false);
  assert.equal(ring.shape.contours.length,1);
  assert.deepEqual(doc.layers.map(l=>l.name),['base','cut','ring','wavy']);
  assert.equal(base.shape.fillEnd,'#ffdd11');
  assert.equal(base.shape.fill,'#0022ff');
  assert.equal(cut.shape.geometry.anchors.length,8);
  assert.ok(wavy.shape.geometry.anchors[1].outgoing);
  assert.equal(wavy.shape.strokeWidth,4);
  const panel=page.locator('.editor-area[data-editor=imageLayers]').first();
  const row=name=>panel.getByRole('button',{name,exact:true});
  await checkAlignment({page,editor,row,read,until,api,projectRoute});
  async function svgDownload(label){
    await editor.getByRole('button',{name:'图像导出选项'}).click();
    const downloaded=page.waitForEvent('download');
    await page.getByRole('menuitem',{name:label,exact:true}).click();
    const download=await downloaded;
    assert.match(download.suggestedFilename(),/\.svg$/);
    const source=await readFile(await download.path(),'utf8');
    assert.doesNotMatch(source,/<image|data:image/);
    return source;
  }
  await row('ring').click();
  const one=await svgDownload('选中路径 SVG');
  assert.equal((one.match(/<path /g)??[]).length,1);
  assert.match(one,/fill-rule="evenodd"/);
  const full=await svgDownload('矢量画板 SVG');
  assert.equal((full.match(/<path /g)??[]).length,4);
  assert.match(full,/<linearGradient /);
  const raster=await sharp(Buffer.from(full)).ensureAlpha().raw().toBuffer();
  const sample=(x,y)=>Array.from(raster.slice((320*y+x)*4,(320*y+x+1)*4));
  assert.equal(sample(267,100)[3],0);
  assert.deepEqual(sample(248,80),[187,17,0,255]);
  assert.ok(sample(25,40)[2]>sample(25,40)[0]);
  const reloaded=await page.evaluate(async text=>{
    const {svgPlan}=await import('./drawing-svg.mjs');
    return svgPlan(text,'roundtrip.svg').operations.filter(o=>o.kind==='shape').map(o=>o.patch);
  },full);
  assert.equal(reloaded[0].shape.fillEnd,base.shape.fillEnd);
  assert.equal(reloaded[2].shape.contours.length,1);
  assert.ok(reloaded[3].shape.geometry.anchors[1].outgoing);
  await row('base').click();
  await row('cut').click({modifiers:['Shift']});
  await row('cut').click({button:'right'});
  await page.getByText('路径布尔',{exact:true}).hover();
  await page.getByText('下层减上层',{exact:true}).click();
  await until(async()=>(await read()).layers.length===5,'布尔运算',5000);
  const result=await read();
  assert.deepEqual(result.layers.map(l=>l.visible),[false,false,true,true,true]);
  assert.equal(result.layers[2].shape.kind,'path');
  assert.equal(result.layers[2].name,'下层减上层');
  await row("下层减上层").waitFor();
  await editor.locator("button[aria-label=导入图片至画布]:enabled").waitFor({state:"attached"});
  await editor.locator('input[aria-label="选择要导入的图片"]').setInputFiles(files(svg));
  await until(async()=>(await read()).layers.length===9,'在文档中再次置入',5000);
  const {revision,paint}=await api(projectRoute);
  const documentId=Object.keys(paint.imageDocuments).find(id=>paint.imageDocuments[id].name==='vector.svg');
  const response=await fetch(origin+paintRoute+'/image-export',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision,documentId})});
  assert.equal(response.status,200,response.ok?'':await response.text());
  const png=Buffer.from(await response.arrayBuffer());
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[320,180]);
  const {data:pixels,info}=await sharp(png).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const pixel=(x,y)=>Array.from(pixels.subarray((y*info.width+x)*4,(y*info.width+x+1)*4));
  assert.equal(pixel(1,1)[3],0);
  assert.ok(pixel(25,40)[2]>pixel(25,40)[0]);
  assert.ok(pixel(119,40)[0]>pixel(119,40)[2]);
  assert.ok(pixel(176,70)[1]>pixel(176,70)[0]);
  assert.ok(pixel(248,80)[0]>pixel(248,80)[2]&&pixel(248,80)[3]===255);
  assert.equal(pixel(267,100)[3],0);
  // Edit actual shape contours (including holes), not the unrelated saved pen paths.
  await row('ring').first().click();
  await editor.locator('[aria-label="钢笔工具"]').click();
  const overlay=editor.locator('[data-vector-nodes]:visible');
  const node=overlay.locator('rect[data-contour="1"][data-anchor="0"]');
  await node.waitFor();
  async function drag(mark,dx,dy){
    const box=await mark.evaluate(el=>el.getBoundingClientRect().toJSON());
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:5});await page.mouse.up();
  }
  await drag(node,6,3);
  const moved=await until(async()=>{
    const result=await api(projectRoute);
    return result.revision>revision&&result;
  },'拖动孔洞节点',7000);
  await editor.getByRole('button',{name:'平滑节点'}).click();
  const smooth=await until(async()=>{
    const result=await api(projectRoute);
    return result.revision>moved.revision&&result;
  },'平滑节点',7000);
  const handle=overlay.locator('[data-handle="outgoing"]');
  await handle.waitFor();
  await drag(handle,5,3);
  const edited=await until(async()=>{
    const result=await api(projectRoute);
    return result.revision>smooth.revision&&result;
  },'拖动方向柄',7000);
  const curves=state=>state.paint.imageDocuments[documentId].layers.filter(l=>l.name==='ring').map(l=>l.shape.contours);
  assert.notDeepEqual(curves(moved),curves({paint}));
  assert.notDeepEqual(curves(edited),curves(smooth));
  await editor.getByRole('button',{name:'切到工作路径'}).click();
  await editor.getByRole('button',{name:'保存路径'}).waitFor();
  await editor.getByRole('button',{name:'编辑形状节点'}).click();
  await node.waitFor();
  const cutTemplate='<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100">'+
    '<rect id="panel" width="160" height="100" fill="#1177ff"/>'+
    '<circle id="hole1" cx="40" cy="50" r="18"/><circle id="hole2" cx="120" cy="50" r="20"/></svg>';
  await editor.locator('input[aria-label="选择图片作为新文档"]').setInputFiles({...files(cutTemplate),name:'panel.svg'});
  const cuts=async()=>Object.entries((await api(projectRoute)).paint.imageDocuments).find(([,d])=>d.name==='panel.svg');
  const [panelId]=await until(cuts,'载入双孔面板');
  let last;
  for(const [i,name] of ['hole1','hole2'].entries()){
    await row(i?'下层减上层':'panel').click();
    await row(name).click({modifiers:['Shift']});
    await row(name).click({button:'right'});
    await page.getByText('路径布尔',{exact:true}).hover();
    await page.getByRole('menuitem',{name:'下层减上层',exact:true}).click();
    last=await until(async()=>{
      const doc=await api(projectRoute);
      const layer=doc.paint.imageDocuments[panelId].layers.find(l=>l.visible&&l.name==='下层减上层');
      return layer?.shape.contours?.length===i+1&&doc;
    },'连续布尔保留曲线孔洞');
    const shapes=last.paint.imageDocuments[panelId].layers.filter(l=>l.visible&&l.name==='下层减上层');
    assert.ok(shapes[0].shape.contours.every(c=>c.anchors.some(a=>a.outgoing)));
  }
  const panelPNG=await fetch(origin+paintRoute+'/image-export',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:last.revision,documentId:panelId})});
  assert.equal(panelPNG.status,200,panelPNG.ok?'':await panelPNG.text());
  const panelPixels=await sharp(Buffer.from(await panelPNG.arrayBuffer())).ensureAlpha().raw().toBuffer();
  assert.deepEqual([40,80,120].map(x=>panelPixels[(50*160+x)*4+3]),[0,255,0]);
  // A translucent group is composited once even where its children overlap.
  const opacityPlan=await page.evaluate(async()=>{
    const {svgPlan}=await import('./drawing-svg.mjs');
    return svgPlan('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50">'+
      '<g opacity="0"><rect width="100" height="50" fill="red" opacity="1"/></g>'+
      '<g style="opacity:50%"><rect x="10" width="30" height="50" fill="red" opacity="0.5"/>'+
      '<rect x="45" width="25" height="50"/><rect transform="translate(1)" style="transform:translateX(50px)" width="25" height="50"/></g>'+
      '<g fill-opacity="50%"><rect x="80" width="20" height="50" opacity="50%"/></g></svg>','alpha.svg');
  });
  const resultAlpha=await api(paintRoute+'/commands',{revision:last.revision,operations:opacityPlan.operations});
  const alphaReply=await fetch(origin+paintRoute+'/image-export',{method:'POST',
    headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:resultAlpha.revision,documentId:opacityPlan.documentId})});
  assert.equal(alphaReply.status,200,alphaReply.ok?'':await alphaReply.text());
  const alpha=await sharp(Buffer.from(await alphaReply.arrayBuffer())).ensureAlpha().raw().toBuffer();
  assert.deepEqual([5,25,46,55,73,90].map(x=>alpha[(25*100+x)*4+3]),[0,64,128,128,128,64]);
  const nested=await page.evaluate(async input=>{
    const {svgPlan}=await import('./drawing-svg.mjs');
    const {imageDocumentOperation}=await import('./image-documents.mjs');
    const paint={assets:{},imageDocuments:{},layers:[]},documentId='layers';
    const edit=op=>imageDocumentOperation(paint,{op:'image',documentId,...op});
    edit({action:'create',patch:{width:320,height:180}});
    edit({action:'addLayer',kind:'group',layerId:'holder'});
    for(const layerId of ['first','last'])edit({action:'addLayer',kind:'pixel',layerId,parentId:'holder'});
    const svg=input.replace('<g transform=', '<g id="outer" opacity=".5" style="transform-origin:center;transform-box:fill-box;rotate:none">'+
      '<g id="inner" opacity=".5" stroke-opacity="inherit" transform-origin="center" transform=')
      .replace('</g></svg>','</g></g></svg>');
    const image=paint.imageDocuments[documentId];
    const plan=svgPlan(svg,'nested.svg',{image,documentId,selectedId:'first'});
    for(const op of plan.operations)edit(op);
    return image.layers.map(l=>[l.id,l.name,l.parentId,!!l.shape?.contours?.length]);
  },svg);
  assert.deepEqual(nested.slice(2,8).map(l=>l[1]),['outer','inner','base','cut','ring','wavy']);
  assert.equal(nested[2][2],'holder');
  assert.equal(nested[3][2],nested[2][0]);
  assert.ok(nested.slice(4,8).every(l=>l[2]===nested[3][0]));
  assert.ok(nested[6][3]);
  assert.equal(nested[8][0],'last');
  const dimensions=await page.evaluate(async()=>{
    const {svgPlan}=await import('./drawing-svg.mjs');
    const {vectorPaths}=await import('./drawing-vector.mjs');
    const src='<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="100" height="200"/></svg>';
    return [[2000,1000,1000,1000],[8192,4096,4096,2048]].map(([width,height,w,h])=>{
      const image={width,height,frame:[0,0,w,h],layers:[]};
      const layer=svgPlan(src,'badge.svg',{image}).operations[0].patch;
      const {anchors}=vectorPaths(layer)[0];
      const pixels=anchors.map(({point:[x,y]})=>[x*4096*width/w,y*4096*height/h]);
      return [Math.round(pixels[1][0]-pixels[0][0]),Math.round(pixels[2][1]-pixels[1][1])];
    });
  });
  assert.deepEqual(dimensions,[[100,200],[100,200]]);
  const angle=await page.evaluate(async input=>{
    const {svgPlan}=await import('./drawing-svg.mjs');
    const plan=attrs=>svgPlan(input.replace('id="grad"','id="grad" '+attrs),'ramp.svg').operations[1].patch.shape;
    for(const attrs of ['x2="50%"','x1="20%"','x1="25%" x2="25%"']){
      let rejected=false;
      try{plan(attrs);}catch(error){rejected=error.message.includes('渐变');}
      if(!rejected)throw Error('Unexpected gradient import: '+attrs);
    }
    return [plan('x1="100%" x2="0%"').fillAngle,plan('x2="0%" y2="100%"').fillAngle,
      plan('y2="100%"').fillAngle,plan('x1="100%" y1="100%" x2="0%" y2="0%"').fillAngle];
  },svg);
  assert.deepEqual(angle.slice(0,2).map(Math.abs),[180,90]);
  const diagonal=Math.atan2(80,54)*180/Math.PI;
  assert.ok(Math.abs(angle[2]-diagonal)<1e-7&&Math.abs(angle[3]-diagonal+180)<1e-7);
  const resources=[];
  const observe=request=>{if(/(?:example\.org|file:\/\/|svg-external-probe)/.test(request.url()))resources.push(request.url());};
  page.on('request',observe);
  const unexpected=await page.evaluate(async input=>{
    const {svgPlan}=await import('./drawing-svg.mjs');
    const invalid=['<script/>',
      '<symbol id="s"><script/></symbol><use href="#s"/>',
      '<defs><symbol id="s"><animate attributeName="fill" to="red"/></symbol></defs><use href="#s"/>',
      '<symbol id="s"><set attributeName="fill" to="red"/></symbol>',
      '<symbol id="s"><rect width="12" height="3" onclick="alert(1)"/></symbol><use href="#s"/>',
      '<symbol id="s"><use href="#s"/></symbol><use href="#s"/>',
      '<symbol id="s"><use href="file:///other.svg#a"/></symbol>',
      '<symbol id="s"><rect width="23" height="4"/></symbol><use href="#s" width="-10"/>',
      '<symbol id="s"><rect width="10" height="1" fill="url(https://example.org/colors.svg#a)"/></symbol><use href="#s"/>','<image href="test"/>','<g onload="test()"/>','<use href="#unknown"/>',
      '<use href="https://example.org/file.svg#cut"/>','<use href="#loop" id="loop"/>',
      '<defs><use id="a1" href="#a2"/><use id="a2" href="#a1"/></defs><use href="#a1"/>',
      '<defs>'+Array.from({length:15},(_,i)=>'<g id="b'+i+'">'+
        ('<use href="#'+(i?'b'+(i-1):'cut')+'"/>').repeat(2)+'</g>').join('')+'</defs><use href="#b14"/>','<text>Words</text>',
      '<rect width="4" height="4" clip-path="url(#missing)"/>',
      '<rect width="4" height="4" clip-path="url(https://example.org/file.svg#clip)"/>',
      '<clipPath id="c"><use href="#c" clip-path="url(#c)"/></clipPath>',
      '<clipPath id="c"><g><path d="M0 10 H4 V2 Z"/></g></clipPath>',
      '<clipPath id="c">'+('<rect width="5" height="7"/>').repeat(65)+'</clipPath>'+
        '<path d="M0 0 H5 V9 Z" clip-path="url(#c)"/>',
      '<use href="#cut" xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="file:///private/other.svg#cut"/>',
      '<g style="mix-blend-mode:multiply"/>','<rect width="5" height="8" opacity="var(--unknown)"/>','<style>.a{unknown:example}</style>',
      '<style>.a{fill:url(file:///private/other.svg#red)}</style>',
      '<style>.a{fill:url(/svg-external-probe#gradient)}</style>',
      '<style>.a{clip-path:url(data:image/svg+xml,test)}</style>',
      '<style>@font-face{font-family:x;src:url(/svg-external-probe)}</style>',
      '<style>.a{fill:u/**/rl(/svg-external-probe)}</style>',
      '<style>rect{fill:u\\72l(/svg-external-probe)}</style>',
      '<style media="print">rect{fill:red}</style>',
      '<style>.a{fill:url(https://example.org/other.svg#red)}</style>',
      '<style>@import "https://example.org/more.css";</style>',
      '<style>@media print{.st0{fill:red}}</style>','<style onload="alert(1)">.a{fill:red}</style>',
      '<style>.a:hover{fill:red}</style>','<style>.a{filter:blur(3px)}</style>',
      '<style>.a{fill:var(--dynamic)}</style>','<style>.a{fill:red;animation:blink 3s}</style>',
      '<style>.a{fill:red</style>','<style>.a{fill:red}/*</style>',
      '<style>'+'.a{fill:red}'.repeat(2049)+'</style>',
      '<g style="transform:translateX(50%)"/>','<g style="transform:rotateX(30deg)"/>',
      '<g transform="rotate(30)" transform-origin="center"/>'];
    return invalid.filter(tag=>{
      try{svgPlan(input.replace('</svg>',tag+'</svg>'),'unsafe.svg');return true;}
      catch(error){return !/SVG|文字/.test(error.message);}
    });
  },svg);
  assert.deepEqual(unexpected,[],'每个不受支持的 SVG 都应返回可理解的拒绝原因');
  const isolated=await page.evaluate(async()=>{
    const {svgPlan}=await import('./drawing-svg.mjs');
    const original=getComputedStyle(document.body).display;
    const seen=new MutationObserver(()=>{});
    seen.observe(document.documentElement,{childList:true,subtree:true});
    svgPlan('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">'+
      '<style>body{display:none!important} .a{fill:green}</style><rect class="a" width="20" height="20"/></svg>','local.svg');
    const changes=seen.takeRecords();seen.disconnect();
    return original===getComputedStyle(document.body).display&&changes.length===0;
  });
  assert.ok(isolated,'样式解析不能向工作台插入 DOM');
  page.off('request',observe);
  assert.deepEqual(resources,[],'外链与本地文件都不得发起请求');
  await checkSvgExchange({page,api,origin,paintRoute,projectRoute});
  await checkSvgBatch({page,api,origin,paintRoute,projectRoute,imageLayers});
  await checkSvgText({page,api,origin,paintRoute,projectRoute});
  await checkSvgBitmaps({page,api,origin,paintRoute,projectRoute});
  assert.deepEqual(errors,[]);
  console.log('PASS M-01 SVG import, anchor and handle edits, boolean, selection/board SVG export, reimport, transparent holes, native PNG');
}catch(error){
  console.error(logs);
  throw error;
}finally{
  await browser?.close();
  if(server.exitCode===null&&server.signalCode===null){
    const stopped=once(server,'exit');server.kill('SIGTERM');await stopped;
  }
}
