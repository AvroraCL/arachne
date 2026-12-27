// Run from workbench/console with node tests/viewport-backend-browser.mjs.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const browser=await chromium.launch(process.env.CHROME_PATH?
  {executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
try{
  const page=await browser.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const html=readFileSync(new URL('../public/paint.html',import.meta.url),'utf8')
    .replace(/<script type="module"[^>]*>[\s\S]*?<\/script>/g,'');
  const manifest=JSON.parse(readFileSync(new URL('../../../examples/plugins/surface-light/manifest.json',import.meta.url)));
  await page.route('**/*',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/')return route.fulfill({contentType:'text/html',body:html});
    if(!/^\/[\w.\/-]+\.(m?js|wasm|css)$/.test(path))return route.abort();
    const file=path.startsWith('/vendor/')?'../node_modules/'+path.slice(8):'../public'+path;
    return route.fulfill({path:fileURLToPath(new URL(file,import.meta.url))});
  });
  await page.goto('http://localhost/');
  const result=await page.evaluate(async()=>{
    const T=await import('three');
    const {create}=await import('/viewport-surface-light.mjs');
    const {previewChannels}=await import('/viewport-backend.mjs');
    const renderer=new T.WebGLRenderer();
    renderer.setSize(128,128);
    const gl=renderer.getContext(),uploads=[];
    for(const key of ['bufferData','bufferSubData','texImage2D','texSubImage2D']){
      const fn=gl[key].bind(gl);
      gl[key]=(...args)=>{uploads.push([key,args.at(-1)?.byteLength]);return fn(...args);};
    }
    function texture(size,pixel){
      const bytes=new Uint8Array(size*size*4);
      if(!pixel)bytes.fill(255);
      else for(let i=0;i<size*size;i++)bytes.set(pixel(i%size,i/size|0),i*4);
      const t=new T.DataTexture(bytes,size,size);t.needsUpdate=true;return t;
    }
    const map=texture(4096);map.colorSpace=T.SRGBColorSpace;
    const normalMap=texture(128,x=>[64+x,128,240,255]);
    const roughnessMap=texture(128,(x,y)=>[0,y*2,0,255]);
    const m=new T.MeshStandardMaterial({map,normalMap,roughnessMap,color:0x999999});
    const root=new T.Mesh(new T.PlaneGeometry(2,2),m);
    const camera=new T.OrthographicCamera(-1,1,1,-1,.1,10);camera.position.z=2;
    const preview=create(),parameters={angle:45,power:1};
    let revision=1;
    const draw=()=>{
      preview.draw({root,camera,renderer,parameters,visible:()=>true,
        readMaterial:source=>previewChannels(source,{map,normalMap,roughnessMap},revision)});
      const pixel=new Uint8Array(4);
      gl.readPixels(96,64,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
      return pixel[0];
    };
    const a=draw(),initial=uploads.splice(0);
    parameters.angle=145;
    const b=draw();
    camera.position.x=.1;camera.lookAt(0,0,0);draw();
    renderer.setSize(144,128);const preEdit=draw();
    const motion=uploads.splice(0);
    for(let i=0;i<normalMap.image.data.length;i+=4)normalMap.image.data[i]=40;
    normalMap.needsUpdate=true;revision++;
    const c=draw(),edit=uploads.splice(0);
    parameters.power=0;const dark=draw();
    const textures=renderer.info.memory.textures;
    preview.dispose();
    const restored=root.material===m&&renderer.info.memory.textures===textures;
    const error=gl.getError();
    root.geometry.dispose();m.dispose();map.dispose();normalMap.dispose();roughnessMap.dispose();renderer.dispose();
    return {a,b,preEdit,c,dark,initial,motion,edit,restored,error};
  });
  console.log(result);
  assert.ok(result.initial.some(([,n])=>n===4096*4096*4));
  assert.notEqual(result.a,result.b);
  assert.notEqual(result.preEdit,result.c);
  assert.notEqual(result.c,result.dark);
  assert.deepEqual(result.motion,[]);
  assert.deepEqual(result.edit,[['texSubImage2D',128*128*4]]);
  assert.ok(result.restored);assert.equal(result.error,0);
  const boundary=await page.evaluate(async manifest=>{
    const T=await import('three');
    const {connectExtensions,toggleAep}=await import('/extension-center.mjs');
    const {createViewport}=await import('/viewport3d.mjs');
    const {createViewportDisplayControls}=await import('/viewport-display-controls.mjs');
    const pkg={id:manifest.id,enabled:true,digest:'a',manifest};
    const other={id:'other',enabled:true,digest:'b',manifest:{...manifest,commands:[]}};
    const original=window.fetch;
    window.fetch=(url,options)=>url==='/api/extensions'?
      Promise.resolve(Response.json({plugins:[pkg,other]})):original(url,options);
    await connectExtensions({report:message=>{throw Error(message)},changed(){}});
    const view=document.createElement('div'),tools=document.createElement('div');
    view.style.cssText='width:250px;height:180px;position:fixed;inset:0';
    document.body.append(view,tools);
    const viewport=createViewport({host:view,previewOnly:true,localUI:true});
    const plane=()=>new T.Mesh(new T.PlaneGeometry(),new T.MeshStandardMaterial());
    viewport.showPreviewModel(plane());viewport.setActive(true);
    function sync(){
      viewport.setRenderPreview({enabled:display.mode==='path-traced',backend:display.backend,
        suspended:!!display.channel,restrictions:{excluded:[],holdout:[]}});
    }
    const display=createViewportDisplayControls({ctx:{areaId:'test',tools,state:{},onChange(){}},
      viewport,view,onMode:sync,change:({mode})=>viewport.setDisplay(mode,false,false),
      renderPlayback:document.createElement('button'),isModeling:()=>false,isEditing:()=>false});
    display.refresh();
    const controls=tools.nextElementSibling;
    const select=controls.querySelector('select[aria-label="预览引擎"]');
    const pick=()=>{select.value=pkg.id;select.dispatchEvent(new Event('change'));};
    const enter=()=>{controls.querySelector('[data-flow="viewport.shading.path-traced"]').click();pick();};
    const redraw=()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));
    const count=select.options.length;
    const before=viewport.readCamera(),nativeCapture=viewport.capture();
    enter();await redraw();
    for(let i=0;i<60&&viewport.renderPreviewState()?.phase==='loading';i++)await redraw();
    const active=viewport.renderPreviewState()?.phase;
    const saved=display.getState().display;
    const fixed=JSON.stringify(viewport.readCamera())===JSON.stringify(before);
    const captureUnchanged=viewport.capture()===nativeCapture;
    select.value='';select.dispatchEvent(new Event('change'));
    const native=!display.backend&&display.mode==='path-traced';
    pick();await redraw();
    other.enabled=false;await toggleAep({},'disable');
    const unrelated=!!display.backend;
    pkg.enabled=false;await toggleAep({},'disable');
    const disabled=display.mode;
    pkg.enabled=true;await toggleAep({},'enable');enter();await redraw();
    pkg.digest='c';await toggleAep({},'enable');
    const replaced=display.mode;
    enter();viewport.showPreviewModel(plane());await redraw();
    const changed=display.mode;
    const secondCapture=viewport.capture();
    enter();await redraw();
    const canvas=view.querySelector('canvas'),gl=canvas.getContext('webgl2');
    const extension=gl.getExtension('WEBGL_lose_context');
    const event=name=>new Promise(resolve=>canvas.addEventListener(name,resolve,{once:true}));
    const loss=event('webglcontextlost');
    extension.loseContext();await loss;
    const lost=display.mode;
    const restore=event('webglcontextrestored');
    await redraw();extension.restoreContext();await restore;await redraw();
    const recovered=!gl.isContextLost()&&viewport.capture()===secondCapture;
    display.dispose();viewport.dispose();
    return {count,active,saved,fixed,captureUnchanged,native,unrelated,disabled,replaced,changed,lost,recovered};
  },manifest);
  console.log(boundary,errors);
  assert.deepEqual(boundary,{count:2,active:'ready',saved:'material',fixed:true,captureUnchanged:true,
    native:true,unrelated:true,disabled:'material',replaced:'material',changed:'material',lost:'material',recovered:true});
  assert.deepEqual(errors,[]);
}finally{await browser.close();}
