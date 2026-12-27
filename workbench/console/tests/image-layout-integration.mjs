import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import {createTestRun} from './test-run-directory.mjs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {pythonExecutable} from './python-runtime.mjs';
import {imagePlacement} from '../public/image-warp.mjs';

await using runDirectory=await createTestRun('arachne-image-layout-');
const data=runDirectory.path;
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address();
await new Promise(resolve=>socket.close(resolve));
const origin='http://127.0.0.1:'+port,headers={Origin:origin,'Content-Type':'application/json'};
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  cwd:new URL('..',import.meta.url),stdio:'inherit',windowsHide:true,
  env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',PYTHONDONTWRITEBYTECODE:'1'}
});
let browser;
async function until(read,label){
  for(let n=0;n<250;n++){const value=await read();if(value)return value;await delay(120);}
  throw Error('等待超时：'+label);
}
async function api(route,body,status=200){
  const res=await fetch(origin+route,body===undefined?{}:{method:'POST',headers,body:JSON.stringify(body)});
  const result=await res.json();
  assert.equal(res.status,status,JSON.stringify(result).slice(0,500));
  return result;
}
const op=(action,fields={})=>({op:'image',action,documentId:'layout',...fields});
const add=(layerId,name,kind,patch={},parentId)=>op('addLayer',{layerId,parentId,kind,patch:{name,...patch}});
const shape={kind:'rectangle',width:1800,height:450,fill:'#4ad978',stroke:null,strokeWidth:0,cornerRadius:0};
async function run(){
  await until(()=>fetch(origin+'/api/health').then(r=>r.ok,()=>false),'启动');
  let doc=await api('/api/projects',{workflowType:'pbr_paint',name:'图片、文字与编号排版',modelTemplate:'plane'},201);
  const route='/api/projects/'+doc.id,paint=route+'/paint';
  const layers=value=>value.paint.imageDocuments.layout.layers;
  const layer=(id,value=doc)=>layers(value).find(item=>item.id===id);
  async function commands(...operations){
    doc=await api(paint+'/commands',{revision:doc.revision,operations});return doc;
  }
  async function waitRevision(label){
    const revision=doc.revision;
    doc=await until(async()=>{const current=await api(route);return current.revision===revision+1&&current;},label);
    return doc;
  }
  const source=execFileSync(pythonExecutable(),['-B','-c',`
from PIL import Image,ImageDraw
import sys
image=Image.new('RGBA',(120,100))
draw=ImageDraw.Draw(image)
draw.ellipse((6,8,112,92),fill=(242,124,43,255))
draw.rectangle((56,46,63,53),fill=(41,93,252,255))
image.save(sys.stdout.buffer,format='PNG')
`]).toString('base64');
  await commands(op('create'),add('group','装饰组','group'),
    add('strip','装饰条','shape',{shape,x:.27,y:.68,scale:.26},'group'),
    add('ramp','装饰条渐变','gradient',{gradient:{kind:'linear',start:[.16,.66],end:[.38,.71],
      colors:['#0758bd','#66e9b5'],alpha:[1,.4],clip:[.16,.655,.38,.705]}},'group'),
    add('ink','编号衬底','pixel',{},'group'),
    op('stroke',{layerId:'ink',target:'pixels',stroke:{uv:true,rect:[.52,.48,.62,.58],opacity:1,color:'#a758e3',erase:false}}),
    add('tone','局部反相','adjustment',{adjustment:{type:'invert'},maskBase:0},'group'),
    op('stroke',{layerId:'tone',target:'mask',stroke:{uv:true,rect:[.53,.49,.565,.57],opacity:1,value:1}}),
    add('disabled-tone','未链接的备用调色','adjustment',{adjustment:{type:'invert'},visible:false},'group'),
    op('updateLayer',{layerId:'disabled-tone',patch:{maskLinked:false}}));
  async function sampleArtwork(points){
    const res=await fetch(origin+paint+'/image-live',{method:'POST',headers,body:JSON.stringify({
      revision:doc.revision,documentId:'layout',resolution:512
    })});
    assert.equal(res.status,200);
    const bytes=new Uint8Array(await res.arrayBuffer());
    return points.map(([x,y])=>{
      const start=(Math.floor(y*512)*512+Math.floor(x*512))*4;
      return [...bytes.subarray(start,start+4)];
    });
  }
  const inkSamples=[[.55,.53],[.59,.53],[.20,.68],[.34,.68],[.41,.68]];
  const inkColors=await sampleArtwork(inkSamples);
  assert.notDeepEqual(inkColors[0],inkColors[1]);
  assert.deepEqual(inkColors[1],[167,88,227,255]);
  assert.equal(inkColors[2][3],255);
  assert.notDeepEqual(inkColors[2],inkColors[3]);
  assert.equal(inkColors[4][3],0);
  doc=(await api(paint+'/assets',{revision:doc.revision,name:'橙色标志.png',data:source,
    imageLayer:{documentId:'layout',layerId:'logo',x:.23,y:.30,scale:.24}},201)).document;
  const text=await api(paint+'/text',{revision:doc.revision,documentId:'layout',placement:{x:.62,y:.28},
    text:{content:'A-12',fontSize:300,weight:700,align:'center',color:'#d5eaf7'}},201);
  doc=text.document;
  const softOverlap=process.argv.includes('--soft-pixel-overlap');
  const stackedPixels=softOverlap||process.argv.includes('--stacked-pixel-move');
  const pixelMove=stackedPixels||process.argv.includes('--pixel-move-feedback');
  if(pixelMove){
    await commands(...layers(doc).filter(l=>l.visible).map(l=>op('updateLayer',{layerId:l.id,patch:{visible:false}})),
      add('drawing','像素图案','pixel'),
      op('stroke',{layerId:'drawing',target:'pixels',stroke:{uv:true,rect:[.20,.25,.30,.35],opacity:1,color:'#295dfc',erase:false}}));
    if(stackedPixels){
      await commands(add('upper','上方像素层','pixel'),
        op('stroke',{layerId:'upper',target:'pixels',stroke:{uv:true,rect:[.52,.25,.57,.35],opacity:1,color:'#fa8030',erase:false}}));
      // Cross two real storage boundaries, then leave a plain translation tail.
      if(softOverlap)await commands(op('stroke',{layerId:'drawing',target:'pixels',stroke:{
        uv:true,rect:[.265,.26,.275,.275],color:'#000000',opacity:1,erase:true}}));
      const shift=dx=>op('layoutLayers',{transforms:[
        {layerIds:['drawing','upper'],pivot:[.5,.5],offset:[dx,0],scale:1,angle:0}]});
      for(let batch=0;batch<8;batch++){
        await commands(...Array.from({length:16},(_,i)=>shift(i%2?-.025:.025)));
      }
      assert.ok(layer('drawing').strokes.filter(step=>step.strokeBlock).length>=2);
      if(softOverlap)await commands(op('updateLayer',{layerId:'drawing',patch:{opacity:.5}}),
        op('updateLayer',{layerId:'upper',patch:{opacity:.6}}));
    }
  }
  const original=structuredClone(layers(doc));
  const systemGPU=process.argv.includes('--system-gpu');
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,
    args:systemGPU?[]:['--enable-unsafe-swiftshader','--use-angle=swiftshader']});
  const page=await browser.newPage({viewport:{width:1440,height:940}});
  const errors=[],probes=[];page.on('pageerror',error=>errors.push(error.message));
  const softwareTransform=process.argv.includes('--software-transform');
  if(softwareTransform)await page.addInitScript(()=>{
    const get=HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext=function(kind,...args){
      if(this.dataset.preview==='webgl2'&&kind==='webgl2')return null;
      return get.call(this,kind,...args);
    };
  });
  if(softOverlap)await page.addInitScript(()=>{
    const put=CanvasRenderingContext2D.prototype.putImageData;
    CanvasRenderingContext2D.prototype.putImageData=function(data,x,y,left,top,width,height){
      if(window.moveSample){
        window.moveSample.pixels+=(width??data.width)*(height??data.height);
        if(this.canvas.width===4096)window.moveSample.fullCanvasWrites++;
      }
      return put.apply(this,arguments);
    };
    document.addEventListener('pointermove',()=>{
      if(window.moveSample)window.moveSample.events++;
    },true);
  });
  page.on('response',response=>{
    if(!response.url().endsWith('/image-layout-probe'))return;
    void response.json().then(value=>probes.push([response.request().postDataJSON(),response.status(),value]),()=>{});
  });
  page.on('requestfailed',request=>{
    if(request.url().endsWith('/image-layout-probe'))probes.push([request.postDataJSON(),request.failure()]);
  });
  await page.goto(origin+'/?project='+doc.id);
  await page.locator('[data-area-mode=drawing]').click();
  const editor=page.locator('.editor-area[data-editor=image]').first();
  const panel=page.locator('.editor-area[data-editor=imageLayers]').first();
  const row=id=>panel.locator('[data-image-layer-id="'+id+'"]');
  const select=id=>row(id).locator('.document-layer-name');
  const canvas=editor.getByLabel('图像文档画布');
  const modifier=process.platform==='darwin'?'Meta':'Control';
  await select('logo').waitFor();
  await canvas.focus();
  await page.keyboard.press('v');
  await editor.getByRole('button',{name:'移动图层',exact:true,pressed:true}).waitFor();
  const box=await canvas.boundingBox();
  const point=([x,y])=>[box.x+x*box.width,box.y+y*box.height];
  async function screenPixel(x,y){
    const shot=await page.screenshot({clip:{x:Math.floor(x),y:Math.floor(y),width:1,height:1}});
    return page.evaluate(async data=>{
      const bitmap=await createImageBitmap(await (await fetch('data:image/png;base64,'+data)).blob());
      const ctx=new OffscreenCanvas(1,1).getContext('2d');ctx.drawImage(bitmap,0,0);bitmap.close();
      return [...ctx.getImageData(0,0,1,1).data];
    },shot.toString('base64'));
  }
  const canvasDigest=()=>canvas.evaluate(async c=>{
    const bytes=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))];
  });
  if(process.argv.includes('--alt-copy')){
    const ready=()=>page.locator('#open-welcome:enabled').waitFor({state:'attached'});
    const saved=async label=>{await waitRevision(label);await ready();};
    const active=id=>row(id).locator('xpath=self::*[@data-active]').waitFor({timeout:5000});
    const start=async pos=>{await page.mouse.move(...point(pos));await page.mouse.down();};
    const dragTo=pos=>page.mouse.move(...point(pos),{steps:6});
    const press=async keys=>{await canvas.focus();await page.keyboard.press(keys);};
    const title=layer(text.layerId),count=layers(doc).length;
    const from=[title.x,title.y],to=[title.x,title.y+.21];
    await select('logo').click();
    await page.keyboard.down('Alt');
    await start([.23,.30]);await dragTo([.23,.49]);
    const blue=async y=>{const [r,g,b]=await screenPixel(...point([.23,y]));return b>r+80&&b>g+70;};
    await until(()=>blue(.49),'松手前已显示副本');
    assert.ok(await blue(.30),'拖出副本时保留原始图案');
    await page.keyboard.press('Escape');await page.mouse.up();await page.keyboard.up('Alt');
    await until(async()=>!await blue(.49),'取消后移除副本');
    await select(title.id).click();
    await page.keyboard.down('Alt');
    await page.mouse.click(...point(from));
    await start(from);await dragTo(to);await page.keyboard.press('Escape');await page.mouse.up();
    assert.equal((await api(route)).revision,doc.revision);
    await page.keyboard.down('Shift');
    await start(from);await dragTo([to[0]+.04,to[1]]);
    await page.keyboard.up('Alt');await page.mouse.up();await page.keyboard.up('Shift');
    await saved('Alt 拖动复制文字，提前释放 Alt');
    assert.equal(layers(doc).length,count+1);
    assert.deepEqual(layer(title.id),title);
    const copy=layers(doc).find(l=>l.text&&l.id!==title.id);
    assert.deepEqual(copy.text,title.text);assert.equal(copy.x,title.x);
    assert.ok(Math.abs(copy.y-to[1])<.005);
    await active(copy.id);
    await press(modifier+'+z');await saved('一步撤销复制和位移');
    assert.deepEqual(layers(doc),original);
    await press(modifier+'+Shift+z');await saved('重做复制');
    assert.deepEqual(layer(copy.id),copy);
    await row(copy.id).locator('.document-layer-select').dblclick();
    const input=editor.getByRole('textbox',{name:'画布文字',exact:true});
    await input.fill('A-13',{timeout:5000});await input.press(modifier+'+Enter');await saved('编辑副本文字');
    assert.equal(layer(copy.id).text.content,'A-13');assert.deepEqual(layer(title.id),title);
    await select('ink').click();await press('m');
    await start([.57,.49]);await dragTo([.61,.56]);await page.mouse.up();
    await press('v');await page.keyboard.down('Alt');
    await start([.59,.53]);await dragTo([.79,.53]);await page.mouse.up();await page.keyboard.up('Alt');
    await saved('在同一像素层内复制选区');
    assert.equal(layers(doc).length,count+1);
    const stamp=layer('ink').strokes.at(-1).transformUV;
    assert.equal(stamp.copy,true);
    const samples=await sampleArtwork([[.59,.53],[.79,.53],[.73,.53]]);
    assert.deepEqual(samples,[inkColors[1],inkColors[1],[0,0,0,0]]);
    await press('Alt+Shift+ArrowRight');await saved('选区跟随并复制偏移 10 像素');
    const next=layer('ink').strokes.at(-1).transformUV;
    assert.equal(next.copy,true);assert.deepEqual(next.offset,[10/4096,0]);
    assert.ok(Math.abs(next.rect[0]-stamp.rect[0]-stamp.offset[0])<.001);
    await press(modifier+'+d');await select('logo').click();
    await press('Alt+ArrowDown');await saved('无选区时复制整层');
    assert.equal(layers(doc).length,count+2);
    assert.equal(layers(doc).find(l=>l.asset===layer('logo').asset&&l.id!=='logo').y,layer('logo').y+1/4096);
    await press('Alt+ArrowDown');await page.keyboard.press('Alt+ArrowDown');
    const revision=doc.revision;
    doc=await until(async()=>{const d=await api(route);return d.revision===revision+2&&d;},'连续复制');
    assert.equal(layers(doc).length,count+4);
    assert.ok(layers(doc).some(l=>l.asset===layer('logo').asset&&l.y===layer('logo').y+3/4096));
    assert.deepEqual(errors,[]);
    console.log('PASS Alt drag, editable duplicate, cancel, one-step history, pixel selection and keyboard copy');
    return;
  }
  if(process.argv.includes('--free-feedback')){
    const stage=editor.locator('.document-image-stage');
    const ready=()=>stage.locator('xpath=self::*[@data-preview-size="4096"][@data-preview-revision="'+doc.revision+'"]').waitFor({timeout:90000});
    const handle=stage.locator('.area-selection-overlay [data-handle="se"],.document-layout-handles[data-editing] [data-layout-handle="se"]').filter({visible:true});
    const plane=stage.locator('.document-move-plane canvas[data-preview=webgl2]');
    let drafts=0;
    page.on('request',r=>{
      if(!r.url().endsWith('/image-live'))return;
      const op=r.postDataJSON().operation;
      if(op?.action==='transform'||op?.patch?.stretch)drafts++;
    });
    async function stretch(){
      await handle.waitFor({timeout:3000});
      const b=await handle.boundingBox(),x=b.x+b.width/2,y=b.y+b.height/2;
      await page.mouse.move(x,y);await page.mouse.down();
      const linked=await editor.locator('.document-layout-options:not([hidden]) [aria-label="锁定宽高比"][aria-pressed=true]').count();
      if(linked)await page.keyboard.down('Shift');
      await page.mouse.move(x+52,y+5,{steps:8});await page.mouse.up();
      if(linked)await page.keyboard.up('Shift');
      await plane.waitFor({timeout:3000});
      assert.equal(drafts,0);
    }
    await ready();await select('logo').click();
    const initial=await canvasDigest();
    await editor.getByRole('button',{name:'自由变换',exact:true}).click();
    const check=point([.36,.3]),background=await screenPixel(...check);
    await stretch();
    const transformed=await screenPixel(...check);
    assert.notDeepEqual(transformed,background);
    await page.keyboard.press('Enter');await waitRevision('非等比变换图层');await ready();
    assert.deepEqual(await screenPixel(...check),transformed);
    assert.notEqual(layer('logo').stretch[0],layer('logo').stretch[1]);
    assert.equal(await plane.count(),0);
    await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('撤销自由变换');await ready();
    assert.deepEqual(await canvasDigest(),initial);
    await commands(add('free','矩形像素','pixel'),op('stroke',{layerId:'free',target:'pixels',stroke:{
      uv:true,rect:[.48,.65,.60,.75],opacity:1,color:'#295dfc',erase:false}}));
    await page.reload();await select('free').click();await ready();
    const base=await canvasDigest();
    await canvas.focus();await page.keyboard.press('m');
    await page.mouse.move(...point([.45,.61]));await page.mouse.down();
    await page.mouse.move(...point([.63,.79]),{steps:4});await page.mouse.up();
    await page.keyboard.press(modifier+'+t');
    await stretch();
    const blue=await screenPixel(...point([.64,.7]));
    assert.ok(blue[2]>200&&blue[0]<90,JSON.stringify(blue));
    await page.keyboard.press('Escape');await ready();
    assert.deepEqual(await canvasDigest(),base);
    assert.deepEqual(errors,[]);
    console.log('PASS toolbar nonuniform transform, undo and rectangular pixel transform via Ctrl+T');return;
  }
  if(process.argv.includes('--gpu-overlap')){
    const stage=editor.locator('.document-image-stage');
    const ready=()=>stage.locator('xpath=self::*[@data-preview-size="4096"][@data-preview-revision="'+doc.revision+'"]').waitFor({timeout:90000});
    await commands(...layers(doc).filter(l=>l.id!=='logo'&&l.visible).map(l=>op('updateLayer',{layerId:l.id,patch:{visible:false}})),
      {...add('base','底层','shape',{shape:{...shape,width:4096,height:4096,fill:'#2368c4'},x:.5,y:.5,scale:1,opacity:.75}),index:0},
      op('createMask',{layerId:'logo',rect:[.12,.2,.30,.40],reveal:true}),
      op('updateLayer',{layerId:'logo',patch:{opacity:.65,maskFeather:48}}),
      add('front','前景','shape',{shape:{...shape,width:900,height:650,fill:'#ec9817'},x:.63,y:.65,scale:.18,opacity:.55}));
    const overlay=stage.locator('.document-move-plane canvas[data-preview=webgl2]');
    let drafts=0;
    page.on('request',r=>{if(r.url().endsWith('/image-live')&&r.postDataJSON().operation?.action==='layoutLayers')drafts++;});
    for(const blend of ['normal','multiply','screen','overlay']){
      if(blend!=='normal')await commands(op('updateLayer',{layerId:'front',patch:{blend}}));
      const prepared=page.waitForResponse(r=>r.url().endsWith('/image-live')&&r.request().postDataJSON().isolatedImageLayer==='front'&&
        r.request().postDataJSON().revision===doc.revision&&r.ok());
      await page.reload();await select('logo').click();await canvas.focus();await page.keyboard.press('v');
      await ready();await (await prepared).finished();
      await editor.getByRole('checkbox',{name:'吸附参考线'}).uncheck();
      const box=await canvas.boundingBox(),at=(u,v)=>[box.x+u*box.width,box.y+v*box.height];
      const sample=()=>Promise.all([.23,.59,.63,.68,.70].map(u=>screenPixel(...at(u,u===.23 ? .30 : .65))));
      const before=await sample();
      await page.mouse.move(...at(.23,.30));await page.mouse.down();await page.mouse.move(...at(.63,.65),{steps:10});
      await overlay.waitFor({timeout:3000});
      const preview=await sample();
      assert.notDeepEqual(preview[2],before[2]);
      assert.notDeepEqual(preview[0],before[0]);
      await page.mouse.up();await waitRevision('保存蒙版图层');await ready();
      const saved=await sample();
      const diff=Math.max(...preview.flat().map((value,i)=>Math.abs(value-saved.flat()[i])));
      console.log('GPU_OVERLAP',blend,diff);
      assert.ok(diff<=3,JSON.stringify({blend,preview,saved}));
      assert.equal(await overlay.count(),0);
      await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('撤销蒙版图层移动');await ready();
      assert.deepEqual(await sample(),before);
    }
    assert.equal(drafts,0);assert.deepEqual(errors,[]);return;
  }
  if(process.argv.includes('--transform-feedback')){
    const stage=editor.locator('.document-image-stage');
    const ready=()=>stage.locator('xpath=self::*[@data-preview-size="4096"][@data-preview-revision="'+doc.revision+'"]').waitFor({timeout:90000});
    await commands({...add('ground','底板','shape',{shape:{...shape,width:4096,height:4096,fill:'#487242'},x:.5,y:.5,scale:1}),index:0},
      op('updateLayer',{layerId:'logo',patch:{opacity:.65}}));
    const prepared=page.waitForResponse(r=>r.url().endsWith('/image-live')&&r.request().postDataJSON().isolatedImageLayer==='logo'&&r.ok());
    await page.reload();await select('logo').click();await canvas.focus();await page.keyboard.press('v');
    await ready();await (await prepared).finished();
    const before=await canvasDigest();
    if(systemGPU)console.log('WebGL renderer',await page.evaluate(()=>{
      const gl=document.createElement('canvas').getContext('webgl2');
      if(!gl)return 'unavailable';
      const info=gl.getExtension('WEBGL_debug_renderer_info');
      const renderer=gl.getParameter(info?.UNMASKED_RENDERER_WEBGL??gl.RENDERER);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return renderer;
    }));
    page.on('console',msg=>{if(msg.type()==='error'||msg.text().includes('变换预览切回'))errors.push(msg.text());});
    const plane=stage.locator('.document-move-plane canvas[data-preview=webgl2]');
    const samplePoint=async(u,v)=>{
      const rect=await canvas.boundingBox();
      return screenPixel(rect.x+rect.width*u,rect.y+rect.height*v);
    };
    const closePixel=(actual,expected,tolerance=2)=>assert.ok(actual.every((a,i)=>Math.abs(a-expected[i])<=tolerance),
      JSON.stringify({actual,expected}));
    const originalCenter=await samplePoint(.23,.30),orange=await samplePoint(.29,.30),outside=await samplePoint(.365,.30);
    assert.notDeepEqual(orange,outside);
    let drafts=0;
    page.on('request',r=>{
      if(!r.url().endsWith('/image-live'))return;
      const edit=r.postDataJSON().operation;
      if(edit?.action==='layoutLayers'||edit?.patch?.warp)drafts++;
    });
    async function measure(name,locator,dx,dy){
      const rect=await locator.boundingBox(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
      await page.mouse.move(x,y);await page.mouse.down();
      await page.evaluate(()=>{
        window.sample=[];window.presented=0;
        const gl=WebGL2RenderingContext.prototype,draw=gl.drawArrays;
        const frames=new Set();let version=0;
        gl.drawArrays=function(){
          if(this.canvas.dataset.preview==='webgl2')version++;
          return draw.apply(this,arguments);
        };
        const sample=()=>{
          const start=performance.now();
          requestAnimationFrame(()=>{
            if(version&&document.querySelector('.document-move-plane canvas[data-preview=webgl2]')){
              frames.add(version);window.presented=frames.size;
            }
            window.sample.push(performance.now()-start);
          });
        };
        window.stopSample=()=>{gl.drawArrays=draw;document.removeEventListener('pointermove',sample,true);};
        document.addEventListener('pointermove',sample,true);
      });
      await page.mouse.move(x+dx,y+dy,{steps:12});
      await page.mouse.up();
      const times=await page.evaluate(async()=>{
        window.stopSample();await new Promise(requestAnimationFrame);
        return window.sample.sort((a,b)=>a-b);
      });
      const presented=await page.evaluate(()=>window.presented);
      console.log(name,JSON.stringify({frames:times.length,presented,median:times[5],max:times.at(-1),drafts}));
      if(!softwareTransform){
        assert.equal(presented,12);
        assert.equal(drafts,0);
      }
    }
    await editor.getByRole('button',{name:'联合变换',exact:true}).click();
    const controls=editor.locator('.document-layout-options');
    await controls.waitFor();
    // Centre samples below assume scaling around the original centre. A plain
    // corner drag now fixes the opposite corner, as covered by drawing-transform-m01.
    await page.keyboard.down('Alt');
    try{await measure('SCALE',stage.locator('[data-layout-handle=se]'),40,24);}
    finally{await page.keyboard.up('Alt');}
    if(!softwareTransform){
      closePixel(await samplePoint(.23,.30),originalCenter);
      closePixel(await samplePoint(.35,.30),orange);
    }
    await measure('ROTATE',stage.locator('circle[data-layout-handle=rotate]'),60,20);
    if(!softwareTransform){
      closePixel(await samplePoint(.23,.30),originalCenter);
      closePixel(await samplePoint(.23,.415),orange);
    }
    await page.keyboard.press('Escape');
    await ready();
    assert.deepEqual(await canvasDigest(),before,'cancel must restore the complete 4K background');
    await editor.getByRole('button',{name:'图层变形',exact:true}).click();
    const start=editor.getByRole('button',{name:'编辑变形',exact:true});
    if(await start.isVisible())await start.click();
    await measure('WARP',stage.locator('[data-warp-handle="1"]'),48,16);
    if(!softwareTransform){
      const area=await canvas.boundingBox();
      const dx=48/area.width;
      const moved=await samplePoint(.23+dx/2,.30);
      closePixel(moved,originalCenter);
      await editor.getByRole('button',{name:'应用变形',exact:true}).click();
      await waitRevision('应用局部变形');await ready();
      closePixel(await samplePoint(.23+dx/2,.30),moved);
      assert.ok(layer('logo').warp);
      assert.equal(await plane.count(),0);
      await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('撤销局部变形');await ready();
    }else{
      assert.ok(drafts>0);assert.equal(await plane.count(),0);
      await page.keyboard.press('Escape');await ready();
    }
    assert.deepEqual(await canvasDigest(),before);
    if(!softwareTransform){
      // Force context loss mid-gesture. The outstanding draft must fall back
      // to the native compositor and Escape must still recover every byte.
      if(await start.isVisible())await start.click();
      const options=editor.locator('.document-warp-options');
      await options.getByRole('button',{name:'变形方式',exact:true}).click();
      await page.getByRole('option',{name:'平滑网格变形',exact:true}).click();
      await measure('SMOOTH',stage.locator('[data-warp-handle="4"]'),14,10);
      const response=page.waitForResponse(r=>r.url().endsWith('/image-live')&&r.request().postDataJSON().operation?.patch?.warp&&r.ok());
      await plane.evaluate(c=>c.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
      await (await response).finished();
      await plane.waitFor({state:'detached'});
      await page.keyboard.press('Escape');await ready();
      assert.deepEqual(await canvasDigest(),before);
      console.log('PASS WebGL context loss, native fallback and 4K cancel');
    }
    assert.deepEqual(errors,[]);return;
  }
  if(pixelMove){
    const stage=editor.locator('.document-image-stage');
    const ready=()=>stage.locator('xpath=self::*[@data-preview-size="4096"][@data-preview-revision="'+doc.revision+'"]').waitFor({timeout:90000});
    await select('drawing').click();
    await ready();
    await editor.getByRole('button',{name:'联合变换',exact:true}).waitFor();
    await until(()=>editor.getByRole('button',{name:'联合变换',exact:true}).isEnabled(),'像素层选框');
    const outline=stage.locator('.document-layout-outline');
    const initial=await outline.getAttribute('points');
    let drafts=0;
    await page.route('**/image-live',route=>{
      if(route.request().postDataJSON().operation?.action==='layoutLayers'){drafts++;return route.abort();}
      return route.continue();
    });
    const displayed=(u,v)=>screenPixel(...point([u,v]));
    if(softOverlap){
      await editor.getByRole('checkbox',{name:'吸附参考线'}).uncheck();
      for(const sameColor of [false,true]){
        if(sameColor){
          await commands(op('updateLayer',{layerId:'upper',patch:{visible:false}}),
            add('upper-blue','同色前景','pixel',{opacity:.6}),
            op('stroke',{layerId:'upper-blue',target:'pixels',stroke:{
              uv:true,rect:[.52,.25,.57,.35],opacity:1,color:'#295dfc',erase:false}}));
          await ready();
        }
        await page.mouse.move(...point([.25,.30]));await page.mouse.down();
        await page.mouse.move(...point([.54,.30]));
        if(!sameColor){
          await page.evaluate(()=>{window.moveSample={pixels:0,events:0,fullCanvasWrites:0};});
          for(let i=0;i<16;i++)await page.mouse.move(...point([.54+(i%8)*.001,.30+(i%4)*.001]));
          await page.mouse.move(...point([.54,.30]));
          const sample=await page.evaluate(()=>{const value=window.moveSample;window.moveSample=null;return value;});
          assert.equal(sample.events,17);
          assert.equal(sample.fullCanvasWrites,0,'连续交叠拖动不应改写主画布');
          assert.ok(sample.pixels<sample.events*410*410/5,'透明孔洞边缘仍需合成，平均写入应低于图案面积的五分之一');
        }
        // Move well away and re-enter the overlap. Include the transparent
        // hole, uncovered origin, bare checkerboard and both layer edges.
        await page.mouse.move(...point([.37,.45]));
        await page.mouse.move(...point([.54,.30]));
        const samples=[[.535,.32],[.56,.267],[.50,.30],[.565,.30],[.25,.30],[.75,.75]];
        const preview=await Promise.all(samples.map(([u,v])=>displayed(u,v)));
        if(sameColor)assert.equal(await stage.locator('.document-move-plane canvas').count(),1,'同色半透明交叠应复用已经绘制的图案');
        await page.mouse.up();await waitRevision('保存交叠移动');await ready();
        const saved=await Promise.all(samples.map(([u,v])=>displayed(u,v)));
        assert.ok(preview.every((pixel,n)=>pixel.every((v,i)=>Math.abs(v-saved[n][i])<=2)),JSON.stringify({sameColor,preview,saved}));
        const [rgba]=await sampleArtwork([[.535,.32]]);
        assert.ok(Math.abs(rgba[3]-204)<=1,'半透明交叠区应保留 80% 覆盖率');
        if(sameColor){
          await page.mouse.move(...point([.505,.30]));await page.mouse.down();
          await page.mouse.move(...point([.515,.31]));
          assert.equal(await stage.locator('.document-move-plane canvas').count(),1,'交叠位置保存后可立即再次本地拖动');
          await page.keyboard.press('Escape');await page.mouse.up();
          assert.deepEqual(await displayed(.535,.32),saved[0]);
        }
        await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('撤回交叠移动');await ready();
        if(!sameColor){
          await select('upper').click();
          await page.mouse.move(...point([.545,.30]));await page.mouse.down();
          await page.mouse.move(...point([.27,.30]));
          const above=await displayed(.265,.32);
          await page.mouse.up();await waitRevision('上层移入下层');await ready();
          const committed=await displayed(.265,.32);
          assert.ok(above.every((v,i)=>Math.abs(v-committed[i])<=2));
          assert.deepEqual((await sampleArtwork([[.265,.32]]))[0],rgba,'无论拖动上层还是下层，合成顺序都应一致');
          await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('撤回上层移动');await ready();
          await select('drawing').click();
        }
      }
      assert.equal(drafts,0);assert.deepEqual(errors,[]);console.log('PASS soft overlap matches saved RGBA with compacted history');return;
    }
    const ink=await displayed(.25,.30),back=await displayed(.45,.30);
    assert.ok(ink[2]>200&&ink[0]<70);
    assert.notDeepEqual(back,ink);
    const drag=async()=>{
      await page.mouse.move(...point([.25,.30]));await page.mouse.down();
      await stage.evaluate(el=>{
        window.firstMoveFrame=new Promise(resolve=>document.addEventListener('pointermove',event=>{
          requestAnimationFrame(()=>{
            const box=el.querySelector('.document-move-plane canvas')?.getBoundingClientRect();
            resolve(Boolean(box&&box.left<event.clientX&&event.clientX<box.right&&box.top<event.clientY&&event.clientY<box.bottom));
          });
        },{once:true,capture:true}));
      });
      await page.mouse.move(...point([.45,.30]));
      assert.notEqual(await outline.getAttribute('points'),initial);
      assert.deepEqual(await displayed(.45,.30),ink,'图案必须随选框出现在拖动目标位置');
      assert.ok(await page.evaluate(()=>window.firstMoveFrame),'第一个绘制周期内图案应到达指针位置');
      assert.notDeepEqual(await displayed(.25,.30),ink,'原位置必须露出背景');
    };
    await drag();await page.keyboard.press('Escape');await page.mouse.up();
    assert.deepEqual(await displayed(.25,.30),ink);
    if(stackedPixels){
      let hitRequests=0;
      const blockPick=route=>{
        if(route.request().postDataJSON().point){hitRequests++;return route.abort();}
        return route.continue();
      };
      await page.route('**/image-layout-probe',blockPick);
      try{
        await page.mouse.click(...point([.535,.32]));
        await row('upper').locator('xpath=self::*[@data-selected]').waitFor({timeout:3000});
        await page.mouse.click(...point([.12,.75]));
        await until(()=>panel.locator('[data-image-layer-id][data-selected]').count().then(n=>n===0),'本地取消选择');
        await page.mouse.click(...point([.25,.30]));
        await row('drawing').locator('xpath=self::*[@data-selected]').waitFor({timeout:3000});
        assert.equal(hitRequests,0,'可确定的图案和空白无需后台命中请求');
      }finally{await page.unroute('**/image-layout-probe',blockPick);}
      const upperInk=await displayed(.535,.32);
      assert.notDeepEqual(upperInk,ink);
      await page.mouse.move(...point([.25,.30]));await page.mouse.down();
      await page.mouse.move(...point([.545,.30]));
      assert.deepEqual(await displayed(.505,.30),ink,'露出部分随指针移动');
      assert.deepEqual(await displayed(.535,.32),upperInk,'交叠处保留上方像素层');
      await page.keyboard.press('Escape');await page.mouse.up();
    }
    let unblockSave;
    const held=new Promise(r=>{unblockSave=r;});
    await page.route('**/paint/commands',async route=>{
      await held;await route.continue();
    },{times:1});
    const revision=doc.revision;
    try{
      await drag();await Promise.all([page.waitForRequest('**/paint/commands'),page.mouse.up()]);
      await page.mouse.down();await page.mouse.move(...point([.62,.30]),{steps:4});
      assert.deepEqual(await displayed(.62,.30),ink,'上一次移动仍在写入时可以立即再拖');
      await page.keyboard.press('Escape');await page.mouse.up();
      assert.deepEqual(await displayed(.45,.30),ink,'取消第二次拖动应恢复到第一次松手位置');
      await page.mouse.move(...point([.45,.30]));await page.mouse.down();await page.mouse.move(...point([.62,.30]));await page.mouse.up();
    }finally{unblockSave();}
    doc=await until(async()=>{const current=await api(route);return current.revision===revision+2&&current;},'两次拖动分别写入历史');
    await ready();assert.deepEqual(await displayed(.62,.30),ink);
    const movedPixels=await canvasDigest();
    await page.reload();await ready();
    assert.deepEqual(await canvasDigest(),movedPixels,'pixel move matches every byte after reload');
    await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('撤销第二次移动');await ready();
    assert.deepEqual(await displayed(.45,.30),ink);
    await page.keyboard.press(modifier+'+z');await waitRevision('撤销第一次移动');await ready();
    assert.deepEqual(await displayed(.25,.30),ink);
    // A white linked mask forces the compositor path even when the destination
    // is clear. Hold that actual frame to exercise re-grab and deselection.
    await commands(op('createMask',{layerId:'drawing',rect:[0,0,1,1],reveal:true}));
    await ready();
    const nextRevision=doc.revision+1;
    let releaseFrame;
    const pendingFrame=new Promise(r=>{releaseFrame=r;});
    const savedFrame=request=>{
      if(!request.url().endsWith('/image-live'))return false;
      const payload=request.postDataJSON();
      return payload.revision===nextRevision&&payload.operation===null&&
        (payload.resolution===4096||payload.windowOnly);
    };
    await page.route('**/image-live',async route=>{
      if(savedFrame(route.request()))await pendingFrame;
      await route.fallback();
    });
    try{
      await drag();await Promise.all([page.waitForRequest(savedFrame),page.mouse.up()]);
      await waitRevision('写入完成但全尺寸图像仍在传输');
      await page.mouse.down();await page.mouse.move(...point([.62,.30]));
      assert.deepEqual(await displayed(.62,.30),ink,'等待新版本的 4K 画面时仍可继续拖动');
      await page.keyboard.press('Escape');await page.mouse.up();
      assert.deepEqual(await displayed(.45,.30),ink);
      await page.mouse.click(...point([.12,.75]));
      await until(()=>panel.locator('[data-image-layer-id][data-selected]').count().then(count=>count===0),'点空白取消图层选择');
      assert.deepEqual(await displayed(.45,.30),ink,'取消选择和新画面抵达之间，已移动像素仍须可见');
      assert.notDeepEqual(await displayed(.25,.30),ink,'取消选择不能恢复旧位置');
      if(stackedPixels){
        await select('upper').click();
        assert.deepEqual(await displayed(.45,.30),ink,'选择另一层不能移除正在显示的画面');
      }
    }finally{releaseFrame();}
    await ready();assert.deepEqual(await displayed(.45,.30),ink);
    assert.equal(await stage.locator('.document-move-plane').count(),0,'新画面到达后应移除拖动预览');
    await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('取消选择后撤销移动');await ready();
    assert.deepEqual(await displayed(.25,.30),ink);
    assert.notDeepEqual(await displayed(.45,.30),ink,'撤销后不能残留拖动图案');
    await commands(op('removeMask',{layerId:'drawing'}));
    await ready();
    if(stackedPixels){
      await select('drawing').click();
      let releaseWrite;
      const waitWrite=new Promise(resolve=>{releaseWrite=resolve;});
      await page.route('**/paint/commands',async route=>{await waitWrite;await route.continue();},{times:1});
      const startRevision=doc.revision,upper=await displayed(.54,.31);
      try{
        await drag();await Promise.all([page.waitForRequest('**/paint/commands'),page.mouse.up()]);
        await page.mouse.move(...point([.54,.31]));await page.mouse.down();
        await page.mouse.move(...point([.32,.74]));await page.keyboard.press('Escape');await page.mouse.up();
        await page.mouse.move(...point([.54,.31]));await page.mouse.down();
        await page.mouse.move(...point([.74,.61]));await page.mouse.up();
      }finally{releaseWrite();}
      doc=await until(async()=>{const value=await api(route);return value.revision===startRevision+2&&value;},'快速换层的两次移动均进入历史');
      await ready();
      assert.deepEqual(await displayed(.45,.30),ink);
      assert.deepEqual(await displayed(.74,.61),upper);
    }
    assert.equal(drafts,0);
    assert.deepEqual(errors,[]);console.log('PASS pixel layer follows its outline without worker drafts, cancel, save and undo');return;
  }
  if(process.argv.includes('--joint-feedback')){
    const stage=editor.locator('.document-image-stage');
    const ready=()=>stage.locator('xpath=self::*[@data-preview-size="4096"][@data-preview-revision="'+doc.revision+'"]').waitFor({timeout:90000});
    await select('logo').click();await select(text.layerId).click({modifiers:[modifier]});
    assert.equal(await panel.locator('[data-image-layer-id][data-selected]').count(),2);
    await editor.getByRole('checkbox',{name:'吸附参考线'}).uncheck();
    await ready();
    await canvas.evaluate(c=>{
      const ctx=c.getContext('2d'),side=c.width;
      const x=Math.floor(.47*side),y=Math.floor(.20*side),w=Math.floor(.3*side),h=Math.floor(.16*side);
      const data=ctx.getImageData(x,y,w,h).data;
      let title;
      const ink=i=>data[i+3]===255&&data[i]===213&&data[i+1]===234;
      for(let j=6;j<h-6&&!title;j++)for(let i=6;i<w-6;i++){
        if([[0,0],[-5,-5],[5,-5],[-5,5],[5,5]].every(([a,b])=>ink(4*((j+b)*w+i+a)))){
          title=[(x+i)/side,(y+j)/side];break;
        }
      }
      if(!title)throw Error('没有找到标题笔画内部像素');
      window.jointPixels=(dx,dy)=>{
        const pixel=(u,v)=>ctx.getImageData(Math.floor(u*c.width),Math.floor(v*c.height),1,1).data;
        const logo=pixel(.23+dx,.30+dy),letter=pixel(title[0]+dx,title[1]+dy);
        return logo[2]>220&&logo[0]<70&&logo[3]>220&&letter[0]>180&&letter[1]>215&&letter[2]>225&&letter[3]>220;
      };
      window.jointMoved=(dst)=>new Promise((resolve,reject)=>{
        document.addEventListener('pointermove',()=>{
          const start=performance.now(),put=ctx.putImageData;
          let write;
          ctx.putImageData=function(...args){const result=put.apply(this,args);write=performance.now()-start;return result;};
          function sample(){
            const readStart=performance.now();
            if(window.jointPixels(...dst)){
              ctx.putImageData=put;resolve({write,observed:performance.now()-start,readback:performance.now()-readStart});return;
            }
            if(performance.now()-start>3500){ctx.putImageData=put;reject(Error('标题或标志没有跟到新位置'));return;}
            requestAnimationFrame(sample);
          }
          requestAnimationFrame(sample);
        },{capture:true,once:true});
      });
    });
    let drafts=0;
    page.on('request',req=>{if(req.url().endsWith('/image-live')&&req.postDataJSON().operation?.action==='layoutLayers')drafts++;});
    const trajectory=[[0,.09],[-.035,.24],[.04,.38]];
    for(let pass=0;pass<3;pass++){
      const rect=await canvas.boundingBox();
      const mouse=(dx,dy)=>page.mouse.move(rect.x+(.23+dx)*rect.width,rect.y+(.30+dy)*rect.height);
      await mouse(0,0);await page.mouse.down();
      const timing=[];
      for(const dst of trajectory){
        await page.evaluate(dst=>{window.jointSample=window.jointMoved(dst);},dst);
        await mouse(...dst);timing.push(await page.evaluate(()=>window.jointSample));
      }
      await page.evaluate(()=>{
        window.jointTrace={frames:0,wrong:0};
        const trace=()=>{const t=window.jointTrace;t.frames++;if(!window.jointPixels(.04,.38))t.wrong++;t.id=requestAnimationFrame(trace);};
        trace();
      });
      await page.mouse.up();await waitRevision('联合拖移');await ready();
      const trace=await page.evaluate(()=>{cancelAnimationFrame(window.jointTrace.id);return window.jointTrace;});
      console.log('JOINT MOVE',JSON.stringify({timing,trace,drafts}));
      assert.ok(trace.frames>1);
      assert.equal(trace.wrong,0,'松手后旧帧盖住了新位置');
      assert.ok(Math.abs(layer('logo').y-.68)<.002&&Math.abs(layer(text.layerId).y-.66)<.002);
      const moved=structuredClone(layers(doc));
      await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('撤销联合拖移');await ready();
      assert.deepEqual(layers(doc),original);assert.ok(await page.evaluate(()=>window.jointPixels(0,0)));
      await page.keyboard.press(modifier+'+Shift+z');await waitRevision('重做联合拖移');await ready();
      assert.deepEqual(layers(doc),moved);assert.ok(await page.evaluate(()=>window.jointPixels(.04,.38)));
      await page.keyboard.press(modifier+'+z');await waitRevision('复位排版');await ready();
    }
    assert.equal(drafts,0,'联合平移重复请求了后台草稿');
    // Put a translucent swatch above both moving layers. Compare what is shown
    // under the mouse to the committed 4K compositor at the very same pixel.
    await commands({...add('backdrop','有色底板','shape',{shape:{...shape,width:4096,height:4096,fill:'#487242'},x:.5,y:.5,scale:1}),index:0},
      op('updateLayer',{layerId:'logo',patch:{x:.42,y:.35,opacity:.5}}),
      add('front-swatch','半透明校色条','shape',{shape:{...shape,width:1400,height:260,fill:'#f09b34'},x:.27,y:.68,scale:.30,opacity:.55}));
    async function selectPairWithForeground(id,strip=false){
      await page.reload();await select('logo').click();
      await editor.getByRole('button',{name:'移动图层',exact:true}).click();await ready();
      // The single logo also prepares the foreground and cancels that read
      // on Shift-click. Wait for the pair's backdrop before accepting its ink.
      let preparingPair=false;
      const requested=page.waitForRequest(request=>{
        if(!request.url().endsWith('/image-live'))return false;
        const payload=request.postDataJSON();
        if(payload.revision!==doc.revision)return false;
        if(payload.moveTiles?.parts.some(part=>part.id===text.layerId)||
           payload.movePlane?.ids.includes(text.layerId)||payload.operation?.layerId===text.layerId)preparingPair=true;
        return preparingPair&&payload.isolatedImageLayer===id&&payload.window&&(!strip||payload.window.length===4);
      });
      await select(text.layerId).click({modifiers:[modifier]});
      const response=await (await requested).response();
      assert.ok(response?.ok());assert.equal(await response.finished(),null);return response;
    }
    await selectPairWithForeground('front-swatch');
    const rect=await canvas.boundingBox();
    const at=(u,v)=>[rect.x+u*rect.width,rect.y+v*rect.height];
    const sample=(u,v)=>canvas.evaluate((c,[u,v])=>[...c.getContext('2d').getImageData(Math.floor(u*c.width),Math.floor(v*c.height),1,1).data],[u,v]);
    const before=await sample(.27,.68),ink=await sample(.42,.35);
    await stage.screenshot({path:path.join(data,'joint-before.png')});
    await page.mouse.move(...at(.42,.35));await page.mouse.down();
    await page.mouse.move(...at(.27,.68),{steps:9});
    const under=await sample(.27,.68);
    assert.notDeepEqual(under,before);assert.notDeepEqual(under,ink);
    await stage.screenshot({path:path.join(data,'joint-drag.png')});
    await page.mouse.up();await waitRevision('在校色条下移动');await ready();
    const saved=await sample(.27,.68);
    assert.ok(under.every((v,i)=>Math.abs(v-saved[i])<=1),JSON.stringify({under,saved}));
    await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('撤销遮挡');await ready();
    assert.deepEqual(await sample(.27,.68),before);
    await page.keyboard.press(modifier+'+Shift+z');await waitRevision('重做遮挡');await ready();
    assert.deepEqual(await sample(.27,.68),saved);
    assert.equal(drafts,0,'通过上方色条时应继续本地合成');
    // Release preparation only after the worker draft is actually on the canvas.
    // The ongoing gesture must switch to local writes without requiring a new press.
    let releasePlane;
    const gate=new Promise(resolve=>{releasePlane=resolve;});
    const hold=async route=>{
      if(route.request().postDataJSON().movePlane?.plane==='content')await gate;
      await route.continue();
    };
    await page.route('**/image-live',hold);
    await page.reload();await select('logo').click();await select(text.layerId).click({modifiers:[modifier]});
    await canvas.focus();await page.keyboard.press('v');await ready();
    await canvas.evaluate(c=>{
      const ctx=c.getContext('2d'),put=ctx.putImageData;
      window.dragWrites={full:0,region:0,widths:[]};
      ctx.putImageData=function(image,...args){
        const result=put.call(this,image,...args),trace=window.dragWrites;
        trace[image.width===4096&&args.length===2?'full':'region']++;
        trace.widths.push(c.width);
        return result;
      };
    });
    await page.mouse.move(...at(.27,.68));await page.mouse.down();await page.mouse.move(...at(.32,.74));
    try{
      await page.waitForFunction(()=>window.dragWrites.full>0);
      assert.notDeepEqual(await sample(.27,.68),saved,'原位置应已显示后台草稿');
    }finally{releasePlane();}
    await page.waitForFunction(()=>window.dragWrites.region>0);
    assert.ok(await page.evaluate(()=>window.dragWrites.widths.every(w=>w===4096)));
    const requests=drafts;
    await page.mouse.move(...at(.35,.78));
    await page.keyboard.press('Escape');await page.mouse.up();
    assert.equal(drafts,requests);
    assert.deepEqual(await sample(.27,.68),saved);
    await page.unroute('**/image-live',hold);
    console.log('PASS joint foreground overlap',JSON.stringify({under,saved,data}));
    // Real stack order, bottom to top: logo / translucent band / lettering.
    // Their padded source bounds intersect. Hold the first write so the next
    // press cannot accidentally pass by waiting for a server acknowledgement.
    await commands(op('updateLayer',{layerId:'front-swatch',patch:{visible:false}}),
      op('updateLayer',{layerId:'logo',patch:{x:.27,y:.68}}),
      op('updateLayer',{layerId:text.layerId,patch:{x:.47,y:.61}}),
      {...add('midband','半透明色带','shape',{x:.56,y:.49,scale:.47,opacity:.55,
        shape:{...shape,width:1250,height:530,fill:'#23bee8'}}),index:layers(doc).findIndex(l=>l.id===text.layerId)});
    const baseLayers=structuredClone(layers(doc)),revision=doc.revision;
    await selectPairWithForeground('midband');
    await editor.getByRole('checkbox',{name:'吸附参考线'}).uncheck();
    const letter=await canvas.evaluate(c=>{
      const left=1560,top=2360,w=760,h=330,d=c.getContext('2d').getImageData(left,top,w,h).data;
      for(let y=5;y<h-5;y++)for(let x=5;x<w-5;x++){
        if([[0,0],[-4,-4],[4,-4],[-4,4],[4,4]].every(([dx,dy])=>{
          const i=4*((y+dy)*w+x+dx);return d[i]===213&&d[i+1]===234&&d[i+2]===247;
        }))return [(left+x)/c.width,(top+y)/c.height];
      }
      throw Error('未找到 A-12 笔画内部');
    });
    const readPair=async(dx,dy)=>[await sample(.27+dx,.68+dy),await sample(letter[0]+dx,letter[1]+dy)];
    const offsets=[[0,0],[.19,-.16],[.32,-.12]],pairs=[await readPair(0,0)];
    const draftsBefore=drafts;
    let releaseWrite;
    const held=new Promise(resolve=>{releaseWrite=resolve;});
    const holdWrite=async route=>{await held;await route.continue();};
    await page.route('**/paint/commands',holdWrite);
    try{
      await page.mouse.move(...at(.27,.68));await page.mouse.down();
      await page.mouse.move(...at(.46,.52));
      pairs.push(await readPair(...offsets[1]));
      assert.deepEqual(pairs[1][1],[213,234,247,255]);
      assert.notDeepEqual(pairs[1][0],pairs[0][0]);
      await page.mouse.up();await page.mouse.down();await page.mouse.move(...at(.59,.56));
      pairs.push(await readPair(...offsets[2]));
      assert.deepEqual(pairs[2][1],[213,234,247,255]);
      await page.mouse.up();
      assert.equal((await api(route)).revision,revision);
    }finally{releaseWrite();}
    doc=await until(async()=>{const next=await api(route);return next.revision===revision+2&&next;},'两个独立移动提交');
    await ready();await page.unroute('**/paint/commands',holdWrite);
    assert.equal(drafts,draftsBefore);
    const checkPair=async i=>{
      const displayed=await readPair(...offsets[i]);
      assert.ok(displayed.every((p,j)=>p.every((n,k)=>Math.abs(n-pairs[i][j][k])<=1)),JSON.stringify({displayed,drag:pairs[i]}));
      for(const id of ['logo',text.layerId]){
        const initial=baseLayers.find(l=>l.id===id);
        assert.ok(Math.abs(layer(id).x-initial.x-offsets[i][0])<.002&&Math.abs(layer(id).y-initial.y-offsets[i][1])<.002);
      }
    };
    await checkPair(2);
    for(const [key,i] of [['+z',1],['+z',0],['+Shift+z',1],['+Shift+z',2]]){
      await canvas.focus();await page.keyboard.press(modifier+key);await waitRevision('连续移动的独立历史');await ready();await checkPair(i);
    }
    console.log('PASS interleaved translucent band and immediate second drag with first save held');

    // Move the same feather across each blend mode from the same position.
    await commands(op('createMask',{layerId:'logo',rect:[.44,.39,.615,.72],reveal:true}),
      op('updateLayer',{layerId:'logo',patch:{maskFeather:72}}));
    for(const blend of ['multiply','screen','overlay']){
      if(blend!=='multiply'){
        for(let step=0;step<3;step++)doc=await api(paint+'/undo',{revision:doc.revision});
      }
      // Exercise both alpha blends on the native overlay path, including
      // the band boundary where the partially transparent backdrop is exposed.
      if(blend==='overlay')await commands(op('updateLayer',{layerId:'backdrop',patch:{opacity:.75}}));
      await commands(op('updateLayer',{layerId:'midband',patch:{blend,
        ...(blend==='overlay'?{shape:{...layer('midband').shape,width:3900}}:{})}}));
      const response=await selectPairWithForeground('midband',blend==='overlay');
      if(blend==='overlay'){
        const window=response.request().postDataJSON().window;
        assert.ok(window[2]>1536);
        assert.equal(response.headers()['x-paint-window'],window.join(','));
      }
      const readCrossing=dx=>canvas.evaluate((c,dx)=>{
        if(c.width!==4096)throw Error('拖动期间丢失原尺寸画布');
        const x=Math.floor((.615+dx)*4096)-48,y=Math.floor(.59*4096)-32;
        const d=c.getContext('2d').getImageData(x,y,97,65).data;
        const values=[];
        for(let row=0;row<65;row+=16)for(let col=0;col<97;col+=2){
          const at=4*(row*97+col);values.push(...d.subarray(at,at+4));
        }
        return values;
      },dx);
      const noDrafts=drafts;
      const startRevision=doc.revision;
      await page.mouse.move(...at(.59,.56));await page.mouse.down();
      await page.mouse.move(...at(.465,.575625));
      const heldEdge=await readCrossing(-.125);
      if(blend==='overlay')assert.ok(heldEdge.some((v,i)=>i%4===3&&v>0&&v<255));
      await page.mouse.up();await waitRevision('移动羽化蒙版经过色带');await ready();
      const savedEdge=await readCrossing(-.125);
      assert.ok(new Set(savedEdge.filter((_,i)=>i%4===0)).size>10,'交叠区域应包含实际渐变边缘');
      assert.ok(savedEdge.every((v,i)=>Math.abs(v-heldEdge[i])<=2),'松手前后蒙版和色带交叠像素不一致');
      assert.equal(doc.revision,startRevision+1);
      // Start a new pair immediately on the reconciled canvas. The first save
      // of the pair may still be in flight when the second press arrives.
      await page.mouse.down();await page.mouse.move(...at(.4025,.56));
      const secondEdge=await readCrossing(-.1875);
      await page.mouse.up();await page.mouse.down();await page.mouse.move(...at(.5275,.59125));
      const thirdEdge=await readCrossing(-.0625);
      await page.mouse.up();
      doc=await until(async()=>{const current=await api(route);return current.revision===startRevision+3&&current;},'连续两次移动蒙版');
      await ready();
      const checkEdge=async(dx,expected)=>{
        const current=await readCrossing(dx);
        assert.ok(current.every((v,i)=>Math.abs(v-expected[i])<=2),'连续移动的软边与保存结果不同');
        assert.ok(Math.abs(layer('logo').x-.59-dx)<.002&&Math.abs(layer(text.layerId).x-.79-dx)<.002);
      };
      await checkEdge(-.0625,thirdEdge);
      for(const [key,dx,edge] of [['+z',-.1875,secondEdge],['+z',-.125,heldEdge],
        ['+Shift+z',-.1875,secondEdge],['+Shift+z',-.0625,thirdEdge]]){
        await canvas.focus();await page.keyboard.press(modifier+key);await waitRevision('色带与蒙版移动历史');await ready();await checkEdge(dx,edge);
      }
      assert.equal(drafts,noDrafts);
      console.log('PASS feathered logo moves underneath',blend,'band at native resolution');
    }

    assert.deepEqual(errors,[]);
    return;
  }
  if(process.argv.includes('--move-feedback')){
    const stage=editor.locator('.document-image-stage');
    const ready=()=>stage.locator('xpath=self::*[@data-preview-size="4096"][@data-preview-revision="'+doc.revision+'"]').waitFor({timeout:90000});
    await editor.getByRole('checkbox',{name:'吸附参考线'}).uncheck();
    await ready();
    await select('logo').click();
    const samples=[],settle=[];
    let savedDigest;
    const savedWindows=[];
    const trackSaved=request=>{
      if(!request.url().endsWith('/image-live'))return;
      const body=request.postDataJSON();
      if(body.documentId==='layout'&&body.operation===null&&(body.windowOnly||body.resolution===4096))
        savedWindows.push(body);
    };
    for(let n=0;n<4;n++){
      const rect=await canvas.boundingBox();
      const at=(u,v)=>[rect.x+u*rect.width,rect.y+v*rect.height];
      await page.mouse.move(...at(.23,.30));await page.mouse.down();
      const motion=[];
      for(const b of [at(.30,.32),at(.34,.33),at(.38,.34),at(.42,.35)]){
        await canvas.evaluate((c,[x,y])=>{
          const ctx=c.getContext('2d'),box=c.getBoundingClientRect();
          const u=(x-box.left)/box.width,v=(y-box.top)/box.height;
          window.moveTime=new Promise(resolve=>{
            document.addEventListener('pointermove',()=>{
              const start=performance.now();
              function see(){
                const frame=performance.now();
                const surface=c.parentNode.querySelector('.document-move-plane canvas');
                const rect=surface?.getBoundingClientRect();
                const cached=rect&&x>=rect.left&&x<rect.right&&y>=rect.top&&y<rect.bottom;
                const [r,,b,a]=cached?surface.getContext('2d').getImageData(
                  Math.floor((x-rect.left)*surface.width/rect.width),Math.floor((y-rect.top)*surface.height/rect.height),1,1).data:
                  ctx.getImageData(Math.floor(u*c.width),Math.floor(v*c.height),1,1).data;
                if(b>160&&r<110&&a>180){
                  resolve({cached:Boolean(cached),observed:performance.now()-start,readback:performance.now()-frame});
                }
                else requestAnimationFrame(see);
              }
              requestAnimationFrame(see);
            },{capture:true,once:true});
          });
        },b);
        await page.mouse.move(...b);
        const elapsed=await page.evaluate(()=>Promise.race([window.moveTime,new Promise(resolve=>setTimeout(()=>resolve(null),3000))]));
        if(elapsed===null){
          const diagnostic=await stage.evaluate(el=>({stage:{...el.dataset},outline:el.querySelector('.document-layout-outline')?.getAttribute('points'),
            canvas:el.querySelector('canvas').width}));
          throw Error('拖动后没有读到标记像素 '+JSON.stringify({errors,diagnostic}));
        }
        motion.push(elapsed);
        assert.ok(elapsed.cached,'moving the isolated logo reuses its prepared canvas surface');
        if(n===0&&motion.length===4){
          const pixel=await screenPixel(...b);
          assert.ok(pixel[2]>160&&pixel[0]<110,'the blue logo is visible in the composited browser screenshot: '+pixel);
        }
      }
      await stage.evaluate((el,revision)=>{
        window.moveReady=new Promise(resolve=>{
          document.addEventListener('pointerup',()=>{
            const start=performance.now();
            const observer=new MutationObserver(()=>{
              if(Number(el.dataset.previewRevision)===revision&&el.dataset.previewSize==='4096'){
                observer.disconnect();resolve(performance.now()-start);
              }
            });
            observer.observe(el,{attributes:true});
          },{capture:true,once:true});
        });
      },doc.revision+1);
      page.on('request',trackSaved);
      await page.mouse.up();
      await waitRevision('移动标志');await ready();
      page.off('request',trackSaved);
      assert.equal(savedWindows.length,0,'a clear destination reuses the prepared bitmap');
      if(n===3)savedDigest=await canvasDigest();
      assert.equal(await stage.locator('.document-move-plane').count(),0);
      samples.push(...motion.map(sample=>sample.observed));
      settle.push(await page.evaluate(()=>window.moveReady));
      assert.ok(Math.abs(layer('logo').x-.42)<.005);
      const colors=await sampleArtwork([[.42,.35],[.23,.30]]);
      assert.deepEqual(colors,[[41,93,252,255],[0,0,0,0]]);
      await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('撤销移动');await ready();
      assert.deepEqual(layers(doc),original);
    }
    await canvas.focus();await page.keyboard.press(modifier+'+Shift+z');await waitRevision('重做移动');await ready();
    await page.reload();await ready();
    assert.deepEqual(await canvasDigest(),savedDigest,'translated bitmap matches the full 4K compositor after reload');
    const center=await canvas.evaluate(c=>[...c.getContext('2d').getImageData(Math.floor(.42*c.width),Math.floor(.35*c.height),1,1).data]);
    assert.deepEqual(center,[41,93,252,255]);
    function summarize(values){
      const sorted=[...values].sort((a,b)=>a-b);
      const percentile=p=>Number(sorted[Math.ceil(p*sorted.length)-1].toFixed(2));
      return {count:values.length,median:percentile(.5),p95:percentile(.95),max:percentile(1)};
    }
    console.log('MOVE_4K',JSON.stringify({browser:browser.version(),renderer:systemGPU?'System':'SwiftShader',unit:'ms',
      pointerToPixel:summarize(samples),releaseToFullResolution:summarize(settle)}));
    // Re-grab a placed image before the first write has even reached the server.
    await select('logo').click();
    const startRevision=doc.revision;
    let resume;
    const hold=new Promise(resolve=>{resume=resolve;});
    await page.route('**/paint/commands',async route=>{await hold;await route.continue();},{times:1});
    const rect=await canvas.boundingBox();
    const at=(u,v)=>[rect.x+u*rect.width,rect.y+v*rect.height];
    try{
      await page.mouse.move(...at(.42,.35));await page.mouse.down();await page.mouse.move(...at(.31,.30));
      await Promise.all([page.waitForRequest('**/paint/commands'),page.mouse.up()]);
      await page.mouse.down();await page.mouse.move(...at(.21,.30));
      const ink=await screenPixel(...at(.21,.30));
      assert.ok(ink[2]>160&&ink[0]<110,'a placed image must move during the pending save: '+ink);
      await page.mouse.up();
    }finally{resume();}
    doc=await until(async()=>{const current=await api(route);return current.revision===startRevision+2&&current;},'连续移动置入图片');
    await ready();
    assert.ok(Math.abs(layer('logo').x-.21)<.005);
    for(const x of [.31,.42]){
      await canvas.focus();await page.keyboard.press(modifier+'+z');await waitRevision('逐步撤销置入图移动');await ready();
      assert.ok(Math.abs(layer('logo').x-x)<.005);
    }
    assert.deepEqual(await canvasDigest(),savedDigest);
    console.log('PASS placed image re-grab during pending save, independent undo and 4K pixel equality');
    if(process.argv.includes('--check-move-blend')){
      await commands({...add('backdrop','有色底板','shape',{shape:{...shape,width:4096,height:4096,fill:'#487242'},x:.5,y:.5,scale:1}),index:0},
        op('updateLayer',{layerId:'logo',patch:{opacity:.5}}));
      const prepared=page.waitForResponse(r=>r.url().endsWith('/image-live')&&r.request().postDataJSON().isolatedImageLayer==='logo'
        &&Boolean(r.request().postDataJSON().window)&&r.status()===200);
      await page.reload();await select('logo').click();await canvas.focus();await page.keyboard.press('v');
      await ready();await (await prepared).finished();
      await page.route('**/image-live',r=>r.request().postDataJSON().operation?.action==='layoutLayers'?r.abort():r.continue());
      const rect=await canvas.boundingBox(),at=(u,v)=>[rect.x+u*rect.width,rect.y+v*rect.height];
      const pixel=(u,v)=>canvas.evaluate((c,[u,v])=>{
        const base=c.getBoundingClientRect(),x=base.left+u*base.width,y=base.top+v*base.height;
        const tile=c.parentNode.querySelector('.document-move-plane canvas'),box=tile?.getBoundingClientRect();
        if(box&&tile.dataset.preview!=='webgl2'&&x>=box.left&&x<box.right&&y>=box.top&&y<box.bottom)
          return [...tile.getContext('2d').getImageData(Math.floor((x-box.left)*tile.width/box.width),Math.floor((y-box.top)*tile.height/box.height),1,1).data];
        return [...c.getContext('2d').getImageData(Math.floor(u*c.width),Math.floor(v*c.height),1,1).data];
      },[u,v]);
      const start=await pixel(.42,.35),background=await pixel(.27,.35);
      assert.notDeepEqual(start,background);
      await page.mouse.move(...at(.42,.35));await page.mouse.down();await page.mouse.move(...at(.27,.35));
      assert.equal(await stage.locator('.document-move-plane canvas').count(),1,'opaque composite is presented in a bounded surface');
      const accelerated=await stage.locator('.document-move-plane canvas[data-preview=webgl2]').count();
      assert.equal(accelerated,softwareTransform?0:1);
      if(!accelerated)assert.deepEqual(await pixel(.27,.35),start);
      const shown=await screenPixel(...at(.27,.35));
      assert.ok(shown.every((value,i)=>Math.abs(value-start[i])<=1),'on-screen blend matches the reference pixel');
      assert.deepEqual(await pixel(.42,.35),background);
      await page.keyboard.press('Escape');await page.mouse.up();
      assert.equal(await stage.locator('.document-move-plane').count(),0);
      assert.deepEqual(await pixel(.27,.35),background);
      assert.deepEqual(await pixel(.42,.35),start);
      console.log('PASS translucent move over colored background and immediate cancel with worker drafts unavailable');
    }
    assert.deepEqual(errors,[]);
    return;
  }
  const pickRoute='**/image-layout-probe';
  let firstPick,releasePick,firstPickCancelled;
  const firstPickStarted=new Promise(resolve=>{firstPick=resolve;});
  const holdPick=new Promise(resolve=>{releasePick=resolve;});
  const firstPickFailed=new Promise(resolve=>{firstPickCancelled=resolve;});
  page.on('requestfailed',request=>{
    if(request.url().endsWith('/image-layout-probe')&&request.postDataJSON()?.point?.[0]<.3)firstPickCancelled(true);
  });
  const delayFirstPick=async route=>{
    const p=route.request().postDataJSON()?.point;
    if(!p||p[0]>.3){await route.continue();return;}
    firstPick();
    await holdPick;
    await route.continue().catch(error=>{
      if(!/already handled/i.test(error.message))throw error;
    });
  };
  await page.route(pickRoute,delayFirstPick);
  await page.mouse.click(...point([.23,.30]));
  await until(()=>Promise.race([firstPickStarted.then(()=>true),delay(25,false)]),'第一次画布命中');
  await page.keyboard.down('Shift');
  const secondPick=page.waitForResponse(response=>response.url().endsWith('/image-layout-probe')&&response.request().postDataJSON()?.point?.[0]>.5);
  await page.mouse.click(...point([.57,.53]));
  await page.keyboard.up('Shift');
  const cancelled=await Promise.race([firstPickFailed,secondPick.then(()=>false)]);
  if(!cancelled){
    const response=await secondPick;
    assert.deepEqual(await response.json(),{hit:'ink'});
    assert.equal(await row('ink').getAttribute('data-selected'),null);
  }
  releasePick();
  assert.equal(cancelled,false,'第二次点击取消了第一次还在等待的画布命中');
  try{await row('ink').locator('xpath=self::*[@data-selected]').waitFor({timeout:12000});}
  catch(error){
    await page.screenshot({path:path.join(data,'selection-failed.png')});
    console.log('selection diagnostics',await panel.locator('[data-image-layer-id][data-selected]').evaluateAll(rows=>rows.map(row=>row.dataset.imageLayerId)),JSON.stringify(probes));
    throw error;
  }
  assert.equal(await row('logo').getAttribute('data-selected'),'');
  await row('ink').locator('xpath=self::*[@data-active]').waitFor();
  await page.unroute(pickRoute,delayFirstPick);
  let finishCancelledPick;
  const cancelPick=async route=>{
    if(!route.request().postDataJSON()?.point){await route.continue();return;}
    await new Promise(resolve=>{finishCancelledPick=resolve;});
    await route.continue().catch(error=>{
      if(!/already handled/i.test(error.message))throw error;
    });
  };
  await page.route(pickRoute,cancelPick);
  const stalePick=page.waitForRequest(req=>req.url().endsWith('/image-layout-probe')&&req.postDataJSON()?.point?.[0]>.6);
  await page.keyboard.down('Shift');
  await page.mouse.click(...point([.625,.28]));
  await page.keyboard.up('Shift');
  await stalePick;
  await until(()=>finishCancelledPick,'等待被拦截的命中');
  const aborted=page.waitForEvent('requestfailed',{predicate:req=>req.url().endsWith('/image-layout-probe')&&req.postDataJSON()?.point?.[0]>.6});
  await page.keyboard.press('Escape');
  await aborted;
  finishCancelledPick();
  await page.unroute(pickRoute,cancelPick);
  assert.equal(await row(text.layerId).getAttribute('data-selected'),null);
  assert.equal(await row('ink').getAttribute('data-active'),'');
  assert.equal((await api(route)).revision,doc.revision);
  console.log('PASS ordered canvas picks, Shift active layer and cancellation before a slow hit returns');
  const pick=async(x,y,resolution)=>api(paint+'/image-layout-probe',{revision:doc.revision,documentId:'layout',layerIds:[],point:[x,y],resolution});
  assert.deepEqual(await pick(.57,.53),{hit:'ink'});
  assert.deepEqual(await pick(.12,.21),{hit:null});
  const selectedRows=panel.locator('[data-image-layer-id]:is([data-selected],[data-active])');
  const selectionBox=editor.locator('.document-layout-handles');
  const blank=point([.12,.21]);
  const emptyHit=page.waitForResponse(response=>response.url().endsWith('/image-layout-probe')&&
    response.request().postDataJSON()?.point?.[0]<.15);
  await page.keyboard.down('Shift');
  try{await page.mouse.click(...blank);}finally{await page.keyboard.up('Shift');}
  assert.deepEqual(await (await emptyHit).json(),{hit:null});
  assert.equal(await selectedRows.count(),2);
  await page.mouse.click(...blank);
  await selectionBox.locator('xpath=self::*[@hidden]').waitFor({state:'attached',timeout:8000});
  await selectedRows.first().waitFor({state:'detached',timeout:8000});
  assert.equal(await selectedRows.count(),0);
  await page.reload();
  await select('logo').waitFor();
  assert.equal(await selectedRows.count(),0);
  const currentBox=await canvas.boundingBox(),stageBox=await editor.locator('.document-image-stage').boundingBox();
  await page.mouse.click(currentBox.x+.23*currentBox.width,currentBox.y+.30*currentBox.height);
  await row('logo').locator('xpath=self::*[@data-active]').waitFor();
  assert.ok(currentBox.x-stageBox.x>4);
  await page.mouse.click((currentBox.x+stageBox.x)/2,currentBox.y+currentBox.height/2);
  await selectionBox.locator('xpath=self::*[@hidden]').waitFor({state:'attached',timeout:8000});
  await selectedRows.first().waitFor({state:'detached',timeout:8000});
  assert.equal(await selectedRows.count(),0);
  assert.equal((await api(route)).revision,doc.revision);
  console.log('PASS transparent canvas and outside margins clear layer selection, Shift preserves it, and reload keeps it cleared');
  if(process.argv.includes('--selection-feedback')){
    assert.deepEqual(errors,[]);
    return;
  }
  await select('logo').click();
  await select('ink').click({modifiers:[modifier]});
  await select('group').click({modifiers:[modifier]});
  await select(text.layerId).click({modifiers:[modifier]});
  await editor.getByRole('checkbox',{name:'吸附参考线'}).uncheck();
  const drag=async(a,b)=>{
    const bounds=await canvas.boundingBox();
    const coords=([x,y])=>[bounds.x+x*bounds.width,bounds.y+y*bounds.height];
    await page.mouse.move(...coords(a));await page.mouse.down();
    await page.mouse.move(...coords(b),{steps:12});await page.mouse.up();
  };
  // A fast release can arrive before the final pointermove is delivered.
  const dragBox=await canvas.boundingBox();
  const dragStart=[dragBox.x+.23*dragBox.width,dragBox.y+.30*dragBox.height];
  const dragEnd=[dragBox.x+.31*dragBox.width,dragBox.y+.34*dragBox.height];
  const input=await page.context().newCDPSession(page);
  await input.send('Input.dispatchMouseEvent',{type:'mousePressed',x:dragStart[0],y:dragStart[1],button:'left',buttons:1,clickCount:1});
  await input.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:dragEnd[0],y:dragEnd[1],button:'left',buttons:0,clickCount:1});
  await input.detach();
  const moved=await waitRevision('四层联动移动');
  assert.ok(Math.abs(layer('logo').x-.31)<.003);
  assert.ok(Math.abs(layer('strip').x-.35)<.003);
  assert.equal(layer('ink').strokes.filter(stroke=>stroke.transformUV).length,1);
  assert.equal(layer(text.layerId).text.content,'A-12');
  const movedInk=layer('ink').strokes.at(-1).transformUV.offset;
  const sampleOffset=inkSamples.map(([x,y])=>[x+movedInk[0],y+movedInk[1]]);
  const nearColors=(actual,expected)=>assert.ok(actual.every((color,i)=>color.every((value,c)=>Math.abs(value-expected[i][c])<=3)),
    JSON.stringify({actual,expected}));
  nearColors(await sampleArtwork(sampleOffset),inkColors);
  assert.deepEqual(layer('tone').maskTransform.slice(4),movedInk);
  assert.deepEqual(layer('ramp').gradientTransform.slice(4),movedInk);
  assert.equal(layer('disabled-tone').maskTransform,undefined);
  const selectedCount=await panel.locator('[data-image-layer-id][data-selected]').count();
  assert.equal(selectedCount,4);
  await editor.getByRole('button',{name:'联合变换',exact:true}).waitFor();
  await canvas.focus();await page.keyboard.press('h');
  let unblockBounds,probeStarted,probeContinued;
  const boundsBarrier=new Promise(resolve=>{unblockBounds=resolve;});
  const boundsProbe=new Promise(resolve=>{probeStarted=resolve;});
  const boundsContinued=new Promise(resolve=>{probeContinued=resolve;});
  const probeUrl='**/image-layout-probe';
  const blockProbe=async route=>{
    if(route.request().postDataJSON()?.layerIds?.length){
      probeStarted();await boundsBarrier;
    }
    try{await route.continue();}finally{probeContinued();}
  };
  await page.route(probeUrl,blockProbe);
  await page.reload();
  // Reload can attach a hidden canvas before the saved tool and board are ready.
  // A focus() on that node silently sends the shortcut to <body>.
  await editor.getByRole('button',{name:'抓手',exact:true,pressed:true}).waitFor();
  await canvas.waitFor({state:'visible'});
  await canvas.press(modifier+'+t');
  const transformOptions=editor.locator('.document-layout-options');
  await Promise.race([boundsProbe,delay(10000).then(()=>{throw Error('联合变换没有请求图层边界');})]);
  assert.equal(await transformOptions.isVisible(),false);
  unblockBounds();
  await boundsContinued;
  await transformOptions.waitFor();
  await page.unroute(probeUrl,blockProbe);
  const angle=transformOptions.locator('input[aria-label="旋转"]'),scale=transformOptions.locator('input[aria-label="宽度缩放"]');
  for(const [control,value] of [[angle,'30'],[scale,'125']]){
    const field=control.locator('..');
    await field.dblclick();
    const entry=field.getByLabel('输入数值',{exact:true});
    await entry.fill(value);await entry.press('Enter');
  }
  await transformOptions.getByRole('button',{name:'应用',exact:true}).click();
  const transformed=await waitRevision('联合旋转缩放');
  assert.ok(Math.abs(layer('logo').rotation-30)<.001);
  assert.ok(Math.abs(layer('logo').scale-.30)<.001);
  assert.ok(Math.abs(layer('strip').scale-.325)<.001);
  assert.equal(layer('ink').strokes.at(-1).transformUV.angle,30);
  assert.equal(layer('ink').strokes.at(-1).transformUV.scale[0],1.25);
  const pivot=layer('ink').strokes.at(-1).transformUV.pivot;
  const relative=([x,y])=>[x-pivot[0],y-pivot[1]];
  for(const id of ['logo','strip',text.layerId]){
    const [x,y]=relative([layer(id,moved).x,layer(id,moved).y]);
    const [tx,ty]=relative([layer(id).x,layer(id).y]);
    assert.ok(Math.abs(tx-1.25*(x*Math.sqrt(3)/2-y/2))<1e-7);
    assert.ok(Math.abs(ty-1.25*(x/2+y*Math.sqrt(3)/2))<1e-7);
  }
  const inkTransform=layer('ink').strokes.at(-1).transformUV;
  const projected=sampleOffset.map(p=>{
    const [x,y]=relative(p);
    return [pivot[0]+inkTransform.offset[0]+1.25*(x*Math.sqrt(3)/2-y/2),
      pivot[1]+inkTransform.offset[1]+1.25*(x/2+y*Math.sqrt(3)/2)];
  });
  nearColors(await sampleArtwork(projected),inkColors);
  assert.deepEqual(layer('tone').adjustment,{type:'invert'});
  assert.deepEqual(layer('ramp').gradient,layer('ramp',moved).gradient);
  assert.deepEqual(layers(doc).map(item=>item.kind),original.map(item=>item.kind));
  await select('ramp').click();
  await editor.getByRole('button',{name:'渐变工具',exact:true}).click();
  const gradientHandle=editor.locator('[data-gradient-handle=end]');
  const [ga,gb,gd,ge,gx,gy]=layer('ramp').gradientTransform;
  const [gu,gv]=layer('ramp').gradient.end;
  const endPoint=[ga*gu+gd*gv+gx,gb*gu+ge*gv+gy];
  const rampCanvas=await canvas.boundingBox();
  const gradientPoint=([u,v])=>[rampCanvas.x+u*rampCanvas.width,rampCanvas.y+v*rampCanvas.height];
  const expected=gradientPoint(endPoint);
  await gradientHandle.waitFor();
  const handleBox=await gradientHandle.boundingBox();
  assert.ok(Math.abs(handleBox.x+handleBox.width/2-expected[0])<1,JSON.stringify({handleBox,expected,endPoint}));
  assert.ok(Math.abs(handleBox.y+handleBox.height/2-expected[1])<1,JSON.stringify({handleBox,expected,endPoint}));
  await page.screenshot({path:path.join(data,'transformed-gradient.png')});
  await page.mouse.move(...expected);await page.mouse.down();
  await page.mouse.move(...gradientPoint([endPoint[0]+.04,endPoint[1]]),{steps:12});await page.mouse.up();
  await waitRevision('修改联合变换后的渐变手柄');
  assert.notDeepEqual(layer('ramp').gradient.end,layer('ramp',transformed).gradient.end);
  assert.deepEqual(layer('ramp').gradient.clip,layer('ramp',transformed).gradient.clip);
  assert.deepEqual(layer('ramp').gradientTransform,layer('ramp',transformed).gradientTransform);
  await canvas.focus();await page.keyboard.press(modifier+'+z');
  await waitRevision('撤销渐变手柄编辑');
  assert.deepEqual(layers(doc),layers(transformed));
  await select('logo').click();
  for(const id of ['ink','group',text.layerId])await select(id).click({modifiers:[modifier]});
  await canvas.focus();await page.keyboard.press('v');
  await editor.getByRole('button',{name:'联合变换',exact:true}).click();
  await angle.locator('..').dblclick();
  const angleEntry=angle.locator('..').getByLabel('输入数值',{exact:true});
  await angleEntry.fill('60');await angleEntry.press('Enter');
  await editor.locator('.document-image-stage').focus();
  await page.keyboard.press('Escape');
  assert.equal((await api(route)).revision,doc.revision);
  await editor.getByRole('button',{name:'对齐与分布'}).click();
  await page.getByRole('menuitem',{name:'顶对齐',exact:true}).click();
  await waitRevision('对齐保留组内相对位置');
  const sameOffset=layer('strip').y-layer('strip',transformed).y;
  assert.ok(Math.abs(layer('ink').strokes.at(-1).transformUV.offset[1]-sameOffset)<1e-6);
  await editor.getByRole('button',{name:'对齐与分布'}).click();
  await page.getByRole('menuitem',{name:'水平等距分布',exact:true}).click();
  await waitRevision('水平等距分布');
  await page.mouse.move(...point([.5,.5]));
  await editor.getByRole('button',{name:'参考线',exact:true}).click();
  await page.getByRole('menuitem',{name:/垂直参考线/}).click();
  const reference=editor.locator('.document-guide-line[data-axis=v]');
  await reference.waitFor({state:'attached'});
  const line=await reference.evaluate(el=>{const r=el.getBoundingClientRect();return r.x+r.width/2-el.closest('.document-image-stage').getBoundingClientRect().x;});
  await select('logo').click();
  await editor.getByRole('checkbox',{name:'吸附参考线'}).check();
  const logo=layer('logo');
  const originX=Number(await editor.locator('.document-layout-outline').getAttribute('points').then(value=>value.split(' ')[0].split(',')[0]));
  const snapBox=await canvas.boundingBox();
  const startX=snapBox.x+logo.x*snapBox.width,startY=snapBox.y+logo.y*snapBox.height;
  const delta=line-originX;
  await page.mouse.move(startX,startY);await page.mouse.down();
  await page.mouse.move(startX+delta,startY,{steps:10});
  await editor.locator('.document-snap-line').first().waitFor({state:'attached'});
  await page.mouse.up();
  await waitRevision('图层边缘吸附参考线');
  const snappedLeft=Number(await editor.locator('.document-layout-outline').getAttribute('points').then(value=>value.split(' ')[0].split(',')[0]));
  assert.ok(Math.abs(snappedLeft-line)<1.1,JSON.stringify({snappedLeft,line,originX}));
  await canvas.focus();await page.keyboard.press(modifier+'+z');
  await waitRevision('撤销一次吸附移动');
  await page.reload();await select('logo').waitFor();
  await reference.waitFor({state:'attached'});
  await page.screenshot({path:path.join(data,'layout-workspace.png')});
  // Leave the center available for the layer-picking and fine-line tests below.
  await canvas.focus();
  await page.keyboard.press(modifier+'+;');
  await reference.waitFor({state:'hidden'});
  const raster=await fetch(origin+paint+'/image-export',{method:'POST',headers,
    body:JSON.stringify({revision:doc.revision,documentId:'layout'})});
  assert.ok(raster.ok);
  const png=path.join(data,'arranged.png');
  await fs.writeFile(png,Buffer.from(await raster.arrayBuffer()));
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np,sys
from PIL import Image
p=np.asarray(Image.open(sys.argv[1]))
assert p.shape==(4096,4096,4)
assert np.count_nonzero((p[:,:,0]>180)&(p[:,:,1]<150)&(p[:,:,3]>250))>15000
assert np.count_nonzero((p[:,:,1]>140)&(p[:,:,0]<120)&(p[:,:,3]>250))>15000
assert np.count_nonzero((p[:,:,2]>180)&(p[:,:,1]<135)&(p[:,:,3]>250))>10000
`,png],{stdio:'inherit'});
  const finalLayers=structuredClone(layers(doc));
  await page.reload();
  await select('logo').waitFor();
  assert.deepEqual(layers(await api(route)),finalLayers);
  await select('logo').click();
  await editor.getByRole('checkbox',{name:'吸附参考线'}).uncheck();
  const strip=layer('strip');
  const start=imagePlacement(strip,doc.paint.assets).toCanvas([.5,.9]);
  assert.deepEqual(await pick(...start,512),{hit:'strip'});
  await drag(start,[start[0]-.06,start[1]+.12]);
  await waitRevision('拖动未选中的装饰条');
  await row('strip').locator('xpath=self::*[@data-active]').waitFor({timeout:6000}).catch(async error=>{
    console.log('drag pick diagnostics',JSON.stringify({strip,after:layer('strip'),probes:probes.slice(-8)}));
    throw error;
  });
  assert.ok(Math.abs(layer('strip').x-strip.x+.06)<.003);
  assert.equal(layer('logo').x,finalLayers.find(item=>item.id==='logo').x);
  doc=await api(paint+'/undo',{revision:doc.revision});
  assert.deepEqual(layers(doc),finalLayers);
  for(let step=0;step<4;step++)doc=await api(paint+'/undo',{revision:doc.revision});
  assert.deepEqual(layers(doc),original);
  doc=await api(paint+'/redo',{revision:doc.revision});
  assert.deepEqual(layers(doc),layers(moved));
  await page.reload();
  await select('logo').click();
  const stage=editor.locator('.document-image-stage');
  const warpOptions=editor.locator('.document-warp-options');
  const handle=index=>stage.locator('[data-warp-handle="'+index+'"]');
  async function editWarp(label){
    if(!await warpOptions.isVisible())await editor.getByRole('button',{name:'图层变形',exact:true}).click();
    const start=warpOptions.getByRole('button',{name:'编辑变形',exact:true});
    if(await start.isVisible())await start.click();
    await warpOptions.getByRole('button',{name:'变形方式',exact:true}).click();
    await page.getByRole('option',{name:label,exact:true}).click();
  }
  async function controlDrag(index,x,y){
    const box=await handle(index).boundingBox();
    const a=box.x+box.width/2,b=box.y+box.height/2;
    await page.mouse.move(a,b);await page.mouse.down();
    await page.mouse.move(a+x,b+y,{steps:8});await page.mouse.up();
  }
  async function saveWarp(){
    await stage.focus();
    await page.keyboard.press('Enter');
    await waitRevision('确认图层变形');
    await editor.locator('.document-image-stage[data-preview-revision="'+doc.revision+'"]').waitFor();
  }
  async function exportWarp(name){
    const response=await fetch(origin+paint+'/image-export',{method:'POST',headers,
      body:JSON.stringify({revision:doc.revision,documentId:'layout'})});
    assert.ok(response.ok,response.ok?'':await response.text());
    const output=path.join(data,name+'.png');
    await fs.writeFile(output,Buffer.from(await response.arrayBuffer()));
    return output;
  }
  await editWarp('斜切');
  await controlDrag(0,21,0);
  await saveWarp();
  const skew=layer('logo').warp;
  assert.equal(skew.mode,'skew');
  assert.ok(skew.points[0][0]>.1);
  assert.ok(Math.abs(skew.points[1][0]-1-skew.points[0][0])<1e-8);
  await editWarp('四角扭曲');
  await controlDrag(1,10,17);
  await stage.focus();
  await page.keyboard.press('Escape');
  assert.deepEqual(layer('logo',await api(route)).warp,skew);
  await editWarp('透视');
  await controlDrag(0,13,0);
  await saveWarp();
  const perspective=layer('logo').warp;
  assert.equal(perspective.mode,'perspective');
  assert.ok(perspective.points[0][0]>skew.points[0][0]);
  assert.ok(Math.abs(perspective.points[0][0]+perspective.points[1][0]-skew.points[0][0]-skew.points[1][0])<1e-8);
  const perspectiveFile=await exportWarp('perspective');
  await editWarp('四角扭曲');
  await controlDrag(1,11,17);
  await saveWarp();
  const distorted=layer('logo').warp;
  assert.equal(distorted.mode,'distort');
  assert.ok(distorted.points[1][1]>.08);
  for(const i of [0,2,3])assert.deepEqual(distorted.points[i],perspective.points[i]);
  await editWarp('网格变形');
  await handle(4).waitFor();
  await controlDrag(4,19,13);
  await saveWarp();
  const mesh=layer('logo').warp;
  assert.equal(mesh.mode,'mesh');assert.equal(mesh.points.length,9);
  const meshFile=await exportWarp('mesh');
  const marker=([u,v])=>[(layer('logo').x+(u-.5)*layer('logo').scale)*4096,
    (layer('logo').y+(v-.5)*layer('logo').scale*100/120)*4096];
  execFileSync(pythonExecutable(),['-B','-c',`
import numpy as np,sys
from PIL import Image
def marker(file):
    p=np.asarray(Image.open(file))
    assert p.shape==(4096,4096,4)
    blue=(p[:,:,0]<60)&(p[:,:,1]>75)&(p[:,:,1]<110)&(p[:,:,2]>220)&(p[:,:,3]==255)
    y,x=np.where(blue)
    assert len(x)>300
    return blue,np.array([x.mean(),y.mean()])
(first,a),(second,b)=map(marker,sys.argv[1:3])
assert np.linalg.norm(a-b)>35,(a,b)
x,y=map(lambda v: int(float(v)),sys.argv[3:])
assert second[y-2:y+3,x-2:x+3].all() and not first[y,x],(x,y,b)
`,perspectiveFile,meshFile,...marker(mesh.points[4]).map(String)],{stdio:'inherit'});
  await api(paint+'/commands',{revision:doc.revision,operations:[op('updateLayer',{layerId:'logo',
    patch:{warp:{mode:'distort',points:[[0,0],[1,1],[1,0],[0,1]]}}})]},400);
  assert.equal((await api(route)).revision,doc.revision);
  await stage.focus();await page.keyboard.press(modifier+'+z');
  await waitRevision('撤销网格变形');assert.deepEqual(layer('logo').warp,distorted);
  await stage.focus();await page.keyboard.press(modifier+'+Shift+z');
  await waitRevision('重做网格变形');assert.deepEqual(layer('logo').warp,mesh);
  await page.reload();await select('logo').click();
  await editWarp('网格变形');
  assert.deepEqual(layer('logo',await api(route)).warp,mesh);
  await page.screenshot({path:path.join(data,'mesh-workspace.png')});
  await stage.focus();await page.keyboard.press('Escape');
  await select('strip').click();
  await editWarp('四角扭曲');
  await controlDrag(1,9,12);
  await saveWarp();
  assert.equal(layer('strip').warp.mode,'distort');
  assert.deepEqual(layer('strip').shape,shape);
  assert.equal(layer('logo').asset,layer('logo',moved).asset);
  assert.equal(layer(text.layerId).text.content,'A-12');
  await select('logo').click();
  await editor.getByRole('button',{name:'矩形选区',exact:true}).click();
  await drag([.25,.22],[.36,.44]);
  await stage.locator('.area-selection-overlay').waitFor();
  await panel.getByRole('button',{name:'添加蒙版',exact:true}).click();
  await waitRevision('从选区创建蒙版');
  const properties=page.locator('.editor-area[data-editor=imageProperties]').first();
  await panel.getByRole('button',{name:'选择蒙版 橙色标志.png',exact:true}).click();
  async function setMaskValue(label,value){
    const control=properties.locator('input[aria-label="'+label+'"]').locator('..');
    await control.dblclick();
    const entry=control.getByLabel('输入数值',{exact:true});
    await entry.fill(String(value));await entry.press('Enter');
    await waitRevision('保存蒙版'+label);
  }
  await setMaskValue('密度',50);
  await setMaskValue('羽化',96);
  assert.equal(layer('logo').maskDensity,.5);
  assert.equal(layer('logo').maskFeather,96);
  async function readMask(size,operation){
    const request=await fetch(origin+paint+'/image-live',{method:'POST',headers,body:JSON.stringify({
      revision:doc.revision,documentId:'layout',inspectMask:'logo',resolution:size,operation
    })});
    assert.equal(request.status,200,request.ok?'':await request.text());
    const values=new Uint8Array(await request.arrayBuffer());
    return (x,y)=>values[(Math.floor(y*size)*size+Math.floor(x*size))*4];
  }
  for(const size of [512,4096]){
    const mask=await readMask(size);
    assert.equal(mask(.12,.32),128);
    assert.ok(mask(.30,.32)>=252);
    assert.ok(mask(.241,.32)>142&&mask(.241,.32)<188);
    assert.ok(mask(.259,.32)>190&&mask(.259,.32)<239);
  }
  const draftMask=await readMask(512,op('updateLayer',{layerId:'logo',patch:{maskDensity:1}}));
  assert.equal(draftMask(.12,.32),0);
  assert.equal((await api(route)).revision,doc.revision);
  const maskedFile=await exportWarp('masked-mesh');
  const effectiveMask=await readMask(4096);
  const probeX=.36,probeY=.34;
  execFileSync(pythonExecutable(),['-B','-c',`
from PIL import Image
import numpy as np
import sys
x,y,expected=map(int,sys.argv[3:])
with Image.open(sys.argv[1]) as before, Image.open(sys.argv[2]) as after:
    raw,masked=before.getpixel((x,y)),after.getpixel((x,y))
    assert raw[3]==255 and raw[0]>210,raw
    assert masked[:3]==raw[:3] and abs(masked[3]-expected)<=1,(masked,raw,expected)
    assert 150<masked[3]<240,masked
    def green(p):
        return p[1]>190 and p[0]<100 and p[3]==255
    # A warped shape moves real pixels, while it remains editable as a shape.
    a,b=(np.asarray(image.resize((256,256))).reshape(-1,4) for image in (before,after))
    assert any(green(p)!=green(q) for p,q in zip(a,b))
`,meshFile,maskedFile,String(Math.floor(probeX*4096)),String(Math.floor(probeY*4096)),String(effectiveMask(probeX,probeY))],{stdio:'inherit'});
  doc=await api(paint+'/undo',{revision:doc.revision});
  assert.equal(layer('logo').maskFeather,undefined);
  assert.equal((await readMask(512))(.241,.32),128);
  doc=await api(paint+'/redo',{revision:doc.revision});
  await page.reload();await select('logo').waitFor();
  assert.equal(layer('logo',await api(route)).maskFeather,96);
  assert.ok((await readMask(512))(.241,.32)>142);
  const openSelections=()=>editor.locator('.document-selection-library>summary',{hasText:'已存选区'}).click();
  const savedSelections=editor.getByRole('dialog',{name:'已存选区',exact:true});
  async function saveSelection(name){
    await openSelections();
    await savedSelections.getByRole('textbox',{name:'选区名称'}).fill(name);
    await savedSelections.getByRole('button',{name:'保存',exact:true}).click();
    await waitRevision('保存选区 '+name);
    await savedSelections.getByRole('button',{name:'载入选区 '+name,exact:true}).waitFor();
    await savedSelections.getByRole('textbox',{name:'选区名称'}).press('Escape');
  }
  await select('logo').click();
  await editor.getByRole('button',{name:'矩形选区',exact:true}).click();
  await drag([.25,.22],[.36,.44]);
  await saveSelection('机身标志');
  await drag([.63,.38],[.74,.54]);
  await editor.getByRole('button',{name:'变换选区边界',exact:true}).click();
  const beforeBoundary=await api(route);
  const boundary=editor.locator('input[data-transform-field="angle"]').locator('..');
  await boundary.dblclick();
  const boundaryAngle=boundary.getByLabel('输入数值',{exact:true});
  await boundaryAngle.fill('90');await boundaryAngle.press('Enter');
  await stage.focus();await page.keyboard.press('Enter');
  assert.equal((await api(route)).revision,beforeBoundary.revision);
  await saveSelection('编号留白');
  const regions=structuredClone(doc.paint.imageDocuments.layout.selections);
  assert.deepEqual(regions.map(region=>region.name),['机身标志','编号留白']);
  assert.ok(Math.abs(regions[1].rect[2]-regions[1].rect[0]-.16)<.004);
  assert.ok(Math.abs(regions[1].rect[3]-regions[1].rect[1]-.11)<.004);
  await page.reload();await select('logo').click();
  await editor.getByRole('button',{name:'矩形选区',exact:true}).click();
  await openSelections();
  await savedSelections.getByRole('button',{name:'载入选区 机身标志',exact:true}).click();
  await stage.locator('.area-selection-overlay').waitFor();
  await openSelections();
  await savedSelections.getByRole('button',{name:'载入选区 机身标志',exact:true}).waitFor();
  await page.screenshot({path:path.join(data,'saved-selections-workspace.png')});
  await savedSelections.getByRole('textbox',{name:'选区名称'}).press('Escape');
  await select('strip').click();
  await panel.getByRole('button',{name:'添加蒙版',exact:true}).click();
  await waitRevision('重开后复用命名选区');
  assert.deepEqual(layer('strip').maskStrokes[0].rect,regions[0].rect);
  await row('strip').locator('.document-layer-mask[aria-pressed=true]').waitFor();
  await editor.getByRole('button',{name:'矩形选区',exact:true}).click();
  await openSelections();
  await savedSelections.getByRole('button',{name:'删除选区 编号留白',exact:true}).click();
  await waitRevision('删除命名选区');
  assert.deepEqual(doc.paint.imageDocuments.layout.selections,[regions[0]]);
  doc=await api(paint+'/undo',{revision:doc.revision});
  assert.deepEqual(doc.paint.imageDocuments.layout.selections,regions);

  // Move a masked feature with the logo, then paint on the resulting canvas.
  await commands(...layers(doc).filter(item=>item.id!=='logo'&&item.visible)
    .map(item=>op('updateLayer',{layerId:item.id,patch:{visible:false}})),
    op('removeMask',{layerId:'logo'}),
    op('updateLayer',{layerId:'logo',patch:{x:.5,y:.5,scale:.6,rotation:0,stretch:[1,1],warp:null}}),
    op('stroke',{layerId:'logo',target:'mask',stroke:{uv:true,rect:[.47,.47,.53,.53],opacity:1,value:0}}));
  await page.reload();await select('logo').click();
  await editWarp('网格变形');
  await controlDrag(4,53,25);
  await saveWarp();
  const warpedLogo=structuredClone(layer('logo'));
  const at=imagePlacement(warpedLogo,doc.paint.assets).toCanvas(warpedLogo.warp.points[4]);
  const draft=await readMask(512);
  assert.equal(draft(...at),0);
  assert.equal(draft(.5,.5),255);
  const pixels=await sampleArtwork([at,[.5,.5]]);
  assert.equal(pixels[0][3],0);
  assert.equal(pixels[1][3],255);
  await panel.getByRole('button',{name:'选择蒙版 橙色标志.png',exact:true}).click();
  await editor.getByRole('button',{name:'画笔',exact:true}).click();
  await editor.getByLabel('图像前景色',{exact:true}).fill('#ffffff');
  await drag([at[0]-.004,at[1]],[at[0]+.004,at[1]]);
  await waitRevision('在变形后的蒙版上补画');
  assert.equal((await readMask(512))(...at),255);
  const nearby=imagePlacement(warpedLogo,doc.paint.assets).toCanvas([warpedLogo.warp.points[4][0]-.035,warpedLogo.warp.points[4][1]]);
  assert.equal((await readMask(512))(...nearby),0);
  await stage.focus();await page.keyboard.press(modifier+'+z');
  await waitRevision('撤销变形后补画');
  assert.equal((await readMask(512))(...at),0);
  await stage.focus();await page.keyboard.press(modifier+'+Shift+z');
  await waitRevision('重做变形后补画');
  assert.equal((await readMask(512))(...at),255);
  await page.reload();
  await panel.getByRole('button',{name:'选择蒙版 橙色标志.png',exact:true}).click();
  await stage.locator('xpath=self::*[@data-preview-size="4096"][@data-preview-revision="'+doc.revision+'"]').waitFor({timeout:90000});
  const hardMask=await readMask(4096);
  await setMaskValue('羽化',24);
  async function linkedWarpPreview(){
    await stage.locator('xpath=self::*[@data-preview-size="4096"][@data-preview-revision="'+doc.revision+'"]').waitFor({timeout:90000});
    const mask=await readMask(4096);
    return Array.from({length:48},(_,i)=>mask(at[0]+(i-24)/4096,at[1]));
  }
  const featheredPixels=await linkedWarpPreview();
  const hardPixels=Array.from({length:48},(_,i)=>hardMask(at[0]+(i-24)/4096,at[1]));
  assert.notDeepEqual(featheredPixels,hardPixels);
  assert.ok(featheredPixels.some(alpha=>alpha>0&&alpha<255));
  await stage.focus();await page.keyboard.press(modifier+'+z');
  await waitRevision('撤销变形蒙版羽化');
  assert.deepEqual(await linkedWarpPreview(),hardPixels);
  await page.keyboard.press(modifier+'+Shift+z');
  await waitRevision('重做变形蒙版羽化');
  assert.deepEqual(await linkedWarpPreview(),featheredPixels);
  await page.reload();
  await panel.getByRole('button',{name:'选择蒙版 橙色标志.png',exact:true}).click();
  assert.deepEqual(await linkedWarpPreview(),featheredPixels);
  await page.screenshot({path:path.join(data,'linked-warp-mask-workspace.png')});
  await stage.focus();await page.keyboard.press(modifier+'+z');
  await waitRevision('恢复硬边变形蒙版');
  await row('logo').getByRole('button',{name:'解除蒙版链接',exact:true}).click();
  await waitRevision('解除蒙版链接');
  const translated={...warpedLogo.warp,points:warpedLogo.warp.points.map(([x,y])=>[x-.18,y+.03])};
  await commands(op('updateLayer',{layerId:'logo',patch:{warp:translated}}));
  assert.equal((await readMask(512))(...nearby),0);
  doc=await api(paint+'/undo',{revision:doc.revision});
  assert.deepEqual(layer('logo').warp,warpedLogo.warp);
  doc=await api(paint+'/redo',{revision:doc.revision});
  assert.deepEqual(layer('logo').warp,translated);
  await page.reload();await select('logo').waitFor();
  assert.equal((await readMask(4096))(...nearby),0);
  await commands(
    add('pick-ground','点选底板','pixel'),
    op('stroke',{layerId:'pick-ground',target:'pixels',stroke:{uv:true,rect:[.12,.1,.84,.24],opacity:1,color:'#535c68',erase:false}}),
    add('pick-group','点选组','group',{opacity:.25}),
    add('pick-foreground','组外前景','pixel'),
    op('stroke',{layerId:'pick-foreground',target:'pixels',stroke:{uv:true,rect:[.12,.1,.30,.24],opacity:1,color:'#ff6830',erase:false}}),
    add('pick-base','组内底层','pixel',{},'pick-group'),
    op('stroke',{layerId:'pick-base',target:'pixels',stroke:{uv:true,rect:[.12,.1,.69,.24],opacity:1,color:'#0aafb8',erase:false}}),
    add('pick-child','组内剪贴标志','pixel',{clipped:true,opacity:.01},'pick-group'),
    op('stroke',{layerId:'pick-child',target:'pixels',stroke:{uv:true,rect:[.12,.1,.84,.24],opacity:1,color:'#f5d51d',erase:false}}));
  assert.deepEqual(await pick(.20,.17),{hit:'pick-foreground'});
  assert.deepEqual(await pick(.50,.17),{hit:'pick-base'});
  assert.deepEqual(await pick(.76,.17),{hit:'pick-ground'});
  const scenePixels=await sampleArtwork([[.20,.17],[.76,.17]]);
  assert.deepEqual(scenePixels,[[255,104,48,255],[83,92,104,255]]);
  await page.reload();
  // The preceding mask edit survives reload. Select pixel content before
  // testing layer picks, since Move on a mask has its own interaction.
  await select('pick-ground').click();
  await row('pick-ground').locator('xpath=self::*[@data-active]').waitFor();
  await editor.getByRole('button',{name:'移动图层',exact:true}).click();
  const viewClick=async(x,y)=>{
    const rect=await canvas.boundingBox();
    const hit=page.waitForResponse(response=>response.url().endsWith('/image-layout-probe')&&
      response.request().postDataJSON()?.point?.every((value,index)=>Math.abs(value-[x,y][index])<.005));
    await page.mouse.click(rect.x+x*rect.width,rect.y+y*rect.height);
    const response=await hit;
    assert.equal(response.status(),200);
    return (await response.json()).hit;
  };
  assert.equal(await viewClick(.20,.17),'pick-foreground');
  await row('pick-foreground').locator('xpath=self::*[@data-active]').waitFor();
  await row('pick-group').getByRole('button',{name:'收起 点选组',exact:true}).click();
  await row('pick-base').waitFor({state:'hidden'});
  await page.keyboard.down('Shift');
  try{assert.equal(await viewClick(.50,.17),'pick-base');}finally{await page.keyboard.up('Shift');}
  await row('pick-base').locator('xpath=self::*[@data-active][@data-selected]').waitFor();
  assert.equal(await row('pick-foreground').getAttribute('data-selected'),'');
  assert.equal(await row('pick-group').getByRole('button',{name:'收起 点选组',exact:true}).getAttribute('aria-expanded'),'true');
  assert.equal((await api(route)).revision,doc.revision);
  await page.screenshot({path:path.join(data,'layer-pick-compositing-order.png')});
  await row('pick-group').getByRole('button',{name:'收起 点选组',exact:true}).click();
  await row('pick-base').waitFor({state:'hidden'});
  assert.equal(await row('pick-base').getAttribute('data-active'),'');

  await commands(...layers(doc).filter(item=>item.visible)
    .map(item=>op('updateLayer',{layerId:item.id,patch:{visible:false}})),
    add('tone-base','底图明暗','pixel'),
    op('stroke',{layerId:'tone-base',target:'pixels',stroke:{uv:true,rect:[.25,.30,.5,.70],opacity:1,color:'#202020',erase:false}}),
    op('stroke',{layerId:'tone-base',target:'pixels',stroke:{uv:true,rect:[.5,.30,.75,.70],opacity:1,color:'#e0e0e0',erase:false}}),
    add('tone-ink','明暗混合标识','pixel',{blendIf:{source:[0,0,255,255],backdrop:[130,130,255,255]}}),
    op('stroke',{layerId:'tone-ink',target:'pixels',stroke:{uv:true,rect:[.35,.40,.65,.60],opacity:1,color:'#fa7835',erase:false}}),
    add('detail-line','细分割线','pixel'),
    op('stroke',{layerId:'detail-line',target:'pixels',stroke:{uv:true,rect:[.499,.43,.501,.57],opacity:1,color:'#28c5ff',erase:false}}));
  assert.deepEqual(await sampleArtwork([[.4,.5],[.6,.5]]),[[32,32,32,255],[250,120,53,255]]);
  assert.deepEqual(await pick(.4,.5),{hit:'tone-base'});
  assert.deepEqual(await pick(.6,.5),{hit:'tone-ink'});
  assert.deepEqual(await pick(.5,.5,1024),{hit:'detail-line'});
  const detail=await api(paint+'/image-layout-probe',{revision:doc.revision,documentId:'layout',layerIds:['detail-line']});
  assert.ok(detail.bounds['detail-line'][0]<.5&&detail.bounds['detail-line'][2]>.5);
  await page.reload();await select('tone-base').click();
  await editor.getByRole('button',{name:'移动图层',exact:true}).click();
  await editor.getByRole('button',{name:'实际像素',exact:true}).click();
  const center=await canvas.boundingBox();
  const closePick=page.waitForResponse(response=>response.url().endsWith('/image-layout-probe')&&
    response.request().postDataJSON()?.point);
  await page.mouse.click(center.x+center.width/2,center.y+center.height/2);
  const closeResponse=await closePick;
  assert.equal(closeResponse.request().postDataJSON().resolution,1024);
  assert.deepEqual(await closeResponse.json(),{hit:'detail-line'});
  await row('detail-line').locator('xpath=self::*[@data-active]').waitFor();
  await canvas.focus();await page.keyboard.press('ArrowRight');
  await waitRevision('微移点中的细线');
  assert.equal(layer('detail-line').strokes.at(-1).transformUV.offset[0],1/4096);
  await canvas.focus();await page.keyboard.press(modifier+'+z');
  await waitRevision('撤销细线微移');
  assert.equal(layer('detail-line').strokes.length,1);
  await stage.locator('xpath=self::*[@data-preview-size="4096"][@data-preview-revision="'+doc.revision+'"]').waitFor({timeout:90000});
  await page.screenshot({path:path.join(data,'layout-fine-line-pick.png')});
  assert.deepEqual(errors,[]);
  console.log('PASS joint layout, four editable warps, linked and independent masks, named selections, pixels, undo and reopen');
}
try{await run();}finally{
  try{await browser?.close();}finally{
    if(server.exitCode===null&&server.signalCode===null){const stopped=once(server,'exit');server.kill();await stopped;}
  }
}
