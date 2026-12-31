import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createTestRun} from './test-run-directory.mjs';
import net from 'node:net';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {gunzipSync,gzipSync,inflateSync} from 'node:zlib';
import {pythonExecutable} from './python-runtime.mjs';
import {captureRenderPreset,restoreArchivedPaint,updateDeliveryOptions} from '../public/paint-delivery-options.mjs';
import {renderLightingDefaults} from '../public/render-lighting.mjs';
import {processMaterialDelivery} from '../public/uv-selection-geometry.mjs';
import {defaultMaterialGraph,makeNode} from '../public/material-graph.mjs';
import {renderPathTrace} from '../path-trace-render.mjs';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {verifyRegisteredViewport} from '../model-binding.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';

await using runDirectory=await createTestRun('arachne-texture-sets-');
const data=runDirectory.path;
const hiddenRenderSmoke=process.argv.includes('--hidden-render-smoke');
const hiddenBakeSmoke=process.argv.includes('--hidden-bake-smoke');
const cliWorkbench=process.argv.includes('--material-cli-ui');
const materialCli=cliWorkbench||process.argv.includes('--material-cli');
const commandsOnly=materialCli||hiddenRenderSmoke||hiddenBakeSmoke||process.argv.includes('--commands-only');
async function launchFixture(directory){
  const probe=net.createServer().listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port=probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  const server=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:new URL('..',import.meta.url),stdio:'inherit',
    env:{...process.env,ARACHNE_DATA_DIR:directory,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}});
  return {server,origin:'http://127.0.0.1:'+port};
}
async function stopFixture(server){
  if(server.exitCode!==null||server.signalCode!==null)return;
  const stopped=once(server,'exit');
  server.kill();
  await stopped;
}
let {server,origin}=await launchFixture(data);
let browser;
async function until(read,label){
  const end=Date.now()+120000;
  while(Date.now()<end){const value=await read();if(value)return value;await delay(125);}
  throw Error('等待超时 '+label);
}
async function json(route,body){
  const r=await fetch(origin+route,body?{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  const obj=await r.json();assert.ok(r.ok,JSON.stringify(obj));return obj;
}
const panelFixtureColor='iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAOklEQVR4nO3OMQ0AIBAEsFeCKQwxnQjMQnDAQMLSoXsryXqpzX5rHCUgICAgICAgICAgICAgIPA7sAHTJVpIv2mwBwAAAABJRU5ErkJggg==';
// The two panels deliberately occupy identical UVs and have separate material slots.
function panels(separate=false,wide=false,textured=true){
  const arrays=[new Float32Array([-.47,-.5,0,.47,-.5,0,.47,.5,0,-.47,.5,0]),
    new Float32Array([0,0,1,0,0,1,0,0,1,0,0,1]),new Float32Array([0,1,1,1,1,0,0,0]),new Uint16Array([0,1,2,0,2,3])];
  const left=arrays[0],right=left.slice();
  for(let i=0;i<left.length;i+=3){left[i]-=.5;right[i]+=.5;}
  arrays.push(right);
  const bytes=Buffer.concat(arrays.map(a=>Buffer.from(a.buffer)));let offset=0;
  const gltf={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],
    nodes:[{name:'Twin panels',mesh:0}],
    meshes:[{primitives:[0,1].map(material=>({attributes:{POSITION:material?4:0,NORMAL:1,TEXCOORD_0:2},indices:3,material}))}],
    materials:['Shell','Latch'].map(name=>({name,doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[.24,.24,.24,1],roughnessFactor:.65,metallicFactor:0}})),
    buffers:[{uri:'panels.bin',byteLength:bytes.length}],bufferViews:arrays.map(a=>{const view={buffer:0,byteOffset:offset,byteLength:a.byteLength};offset+=a.byteLength;return view;}),
    accessors:arrays.map((a,i)=>({bufferView:i,componentType:i===3?5123:5126,count:i===3?6:4,type:['VEC3','VEC3','VEC2','SCALAR','VEC3'][i],...([0,4].includes(i)?{min:[a[0],-.5,0],max:[a[3],.5,0]}:{})}))};
  // Latch starts with real base-color and roughness textures. Pulling back its
  // paint mask must expose these maps, including the green stripe at the right.
  gltf.materials[1].alphaMode='BLEND';
  if(textured){
    gltf.images=[{uri:'original.png'},{uri:'orm.png'}];
    gltf.textures=[{source:0},{source:1}];
    Object.assign(gltf.materials[1].pbrMetallicRoughness,{baseColorFactor:[1,1,1,1],baseColorTexture:{index:0},metallicRoughnessTexture:{index:1}});
  }
  if(separate){
    gltf.meshes=gltf.meshes[0].primitives.map(primitive=>({primitives:[primitive]}));
    gltf.scenes[0].nodes=[0,1];
    gltf.nodes=[{name:'Shell panel',mesh:0},{name:'Hidden assembly',children:[2]},{name:'Latch panel',mesh:1}];
  }
  const form=new FormData();form.append('model',new Blob([JSON.stringify(gltf)]),'panels.gltf');form.append('attachment',new Blob([bytes]),'panels.bin');
  const encoded=[
    wide?'iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAYAAACinX6EAAAATUlEQVR4nO3QQQ0AIBAEsVOCKQytDsyCiSOEpI8RMK0k+6fGmq3V6yEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADgPsABl8zUj9Cx/iwAAAAASUVORK5CYII=':panelFixtureColor,
    'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR4nO3NsQ0AAAjDsP5/Gz/BE3SzlDnOTqp17wAAAAAAAAAAAOCxA1SvLGow048dAAAAAElFTkSuQmCC'
  ];
  if(textured)for(const [i,file] of ['original.png','orm.png'].entries())form.append('attachment',new Blob([Buffer.from(encoded[i],'base64')]),file);
  return form;
}
async function verifySlotBase(){
  const imported=await fetch(origin+'/api/projects/gltf-import?name=Base',{method:'POST',headers:{Origin:origin},body:panels(false,false,false)});
  assert.equal(imported.status,201);
  let doc=await imported.json();
  const paint='/api/projects/'+doc.id+'/paint',name='Latch',slot=()=>doc.paint.textureSets?.Latch;
  const edit=async(...edits)=>doc=await json(paint+'/commands',{revision:doc.revision,
    operations:edits.map(edit=>({op:'textureSet',name,edit}))});
  const pixel=async()=>{
    const response=await fetch(origin+paint+'/live',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:doc.revision,resolution:256,textureSet:name,format:'pbr8'})});
    assert.ok(response.ok);
    const bytes=Buffer.from(await response.arrayBuffer()),i=(128*256+128)*15;
    return [...bytes.subarray(i,i+4),bytes[i+13]];
  };
  const add={op:'add',kind:'fill',patch:{visible:false}};
  const remove=()=>edit({op:'remove',id:slot().layers.at(-1).id});
  await edit(add);
  await remove();
  assert.equal(slot(),undefined);
  await edit({op:'baseChannels',patch:{roughness:false}},add);
  await remove();
  assert.deepEqual(slot().baseChannels,{roughness:false});
  doc=await json(paint+'/undo',{revision:doc.revision});
  doc=await json(paint+'/undo',{revision:doc.revision});
  assert.equal(slot(),undefined);
  await edit({op:'base',patch:{color:'#ed1234',alpha:.25,metallic:.6}},add);
  const base=slot().base;
  await remove();
  assert.deepEqual(slot(),{base,layers:[]});
  assert.deepEqual(await pixel(),[237,18,52,153,64]);
  await edit({op:'shader',graph:defaultMaterialGraph()});
  await edit({op:'shader',graph:null});
  assert.deepEqual(slot(),{base,layers:[]});
  await edit({op:'baseChannels',patch:{metallic:false}},add);
  await remove();
  const empty={base,layers:[],baseChannels:{metallic:false}};
  assert.deepEqual(slot(),empty);
  assert.deepEqual(await pixel(),[237,18,52,0,64]);
  doc=await json(paint+'/undo',{revision:doc.revision});
  assert.equal(slot().layers.length,1);
  doc=await json(paint+'/redo',{revision:doc.revision});
  assert.deepEqual(slot(),empty);
  await edit(add);
  assert.deepEqual(await pixel(),[237,18,52,0,64]);
  console.log('PASS secondary slot retains base color, alpha and channel switches after deleting its last layer');
}
async function verifyHiddenRender(doc){
  const visible=path.join(data,'visible.png'),coverage='b'.repeat(64);
  await fs.writeFile(visible,Buffer.from(panelFixtureColor,'base64'));
  const camera={projection:'orthographic',eye:[0,0,3],target:[0,0,0],up:[0,1,0],fov:40,orthoHeight:2};
  const config={settings:{width:128,height:128,samples:1,maxBounces:4,transparent:true,device:'cpu',fileFormat:'PNG',bitDepth:8,camera},
    material:'Shell',maps:{color:'/input/visible.png'},textureSets:{Latch:{color:'/input/hidden.png'}},
    visibility:{'Hidden assembly':false,'Latch panel':true},defaultVisibility:{},
    sourceMaterials:{Latch:{mark:{coverage}}}};
  const files={'/input/model.glb':doc.source.reviewSource,'/input/visible.png':visible,
    '/input/hidden.png':path.join(data,'missing-hidden.png'),['/input/mark-'+coverage+'.png']:path.join(data,'missing-mark.png')};
  const requests=[];
  const result=await renderPathTrace(config,files,{onSample(){},registerBrowser(browser){
    if(!browser)return;
    const open=browser.newPage.bind(browser);
    browser.newPage=async(...args)=>{
      const page=await open(...args);
      page.on('request',event=>{
        const address=new URL(event.url());
        if(address.pathname.startsWith('/input/'))requests.push(address.pathname);
      });
      return page;
    };
  }}).catch(error=>{throw Error(`渲染输入请求：${requests.join(', ')}`,{cause:error});});
  assert.deepEqual(requests.sort(),['/input/model.glb','/input/visible.png']);
  assert.deepEqual(result.camera,camera);
  assert.deepEqual(result.textureSampling.sources,[[32,32]]);
  assert.deepEqual([result.png.readUInt32BE(16),result.png.readUInt32BE(20)],[128,128]);
  console.log('PASS hidden parent skips both baked maps and projected marks without changing the camera');
  // A visible texture must identify the failing slot and channel, including
  // the distinction between a missing file and a successful but invalid PNG.
  const missing={...files,'/input/visible.png':path.join(data,'missing.png')};
  await assert.rejects(renderPathTrace(config,missing,{onSample(){}}),/Shell.*底色.*文件未找到.*404/);
  const broken={...files,'/input/visible.png':doc.source.reviewSource};
  await assert.rejects(renderPathTrace(config,broken,{onSample(){}}),/Shell.*底色.*解码/);
  console.log('PASS renderer distinguishes missing and corrupt textures');
}
async function verifyHiddenBake(doc,route){
  const paint=route+'/paint';
  const {reviewSource,files}=doc.source;
  const planned=await verifyRegisteredViewport(reviewSource,files[reviewSource],
    {renderVisibility:{'Hidden assembly':false,'Latch panel':true}});
  assert.deepEqual(planned.hiddenMaterials,['Latch']);
  const add=(name,color)=>({op:'textureSet',name,edit:{op:'add',kind:'fill',
    patch:{channels:{color:true,metallic:false,roughness:true},values:{color,metallic:0,roughness:.5}}}});
  doc=await json(paint+'/commands',{revision:doc.revision,operations:[
    add('Shell','#d92820'),add('Latch','#1876eb'),{op:'renderVisibility',visibility:{'Shell panel':false}}
  ]});
  const camera={projection:'orthographic',eye:[0,0,3],target:[0,0,0],up:[0,1,0],fov:40,orthoHeight:2};
  const started=performance.now();
  const submitted=await json(paint+'/render',{revision:doc.revision,
    settings:{width:128,height:128,samples:1,transparent:true,device:'cpu',camera}});
  const job=await until(async()=>{
    const result=await json(route+'/jobs/'+submitted.id);
    if(['failed','interrupted','cancelled'].includes(result.status))throw Error(result.error);
    return result.status==='completed'&&result;
  },submitted.id);
  const paintDir=path.join(data,'projects',doc.id,'jobs',job.id,'paint');
  console.log('4K bake entries',await fs.readdir(paintDir),'render ms',Math.round(performance.now()-started));
  assert.equal(job.paintReport,undefined);
  assert.deepEqual(await fs.readdir(paintDir),['sets']);
  assert.deepEqual(Object.keys(job.textureSetBakes),['Latch']);
  assert.deepEqual(job.render.textures,{});
  assert.deepEqual(Object.keys(job.render.textureSets),['Latch']);
  assert.deepEqual(job.render.camera,camera);
  const png=Buffer.from(await (await fetch(origin+job.renderUrl)).arrayBuffer());
  const chunks=[];
  for(let offset=8;offset<png.length;){
    const size=png.readUInt32BE(offset);
    if(png.toString('ascii',offset+4,offset+8)==='IDAT')chunks.push(png.subarray(offset+8,offset+8+size));
    offset+=size+12;
  }
  const stride=128*4+1,row=inflateSync(Buffer.concat(chunks)).subarray(64*stride,65*stride);
  assert.equal(row[0],1);
  for(let i=5;i<row.length;i++)row[i]+=row[i-4];
  assert.equal(row[1+32*4+3],0);
  const [red,,blue,alpha]=row.subarray(1+96*4,5+96*4);
  assert.ok(alpha>127&&blue>red+20);
  console.log('PASS formal render bakes only the visible texture slot and retains its pixel placement');
}
async function verifyTextureCommands(doc,route){
  const paint=route+'/paint';
  const commands=async(...operations)=>doc=await json(paint+'/commands',{revision:doc.revision,operations});
  const scoped=(name,edit)=>({op:'textureSet',name,edit});
  const add=(name,color,roughness)=>scoped(name,{op:'add',kind:'fill',
    patch:{...(materialCli?{name:name==='Latch'?'卡扣表面':'外壳表面'}:{}),
      channels:{color:true,metallic:materialCli&&name==='Latch',roughness:true},values:{color,metallic:0,roughness}}});
  const sample=(bytes,x)=>Array.from(bytes.subarray((128*256+x)*6,(128*256+x)*6+5));
  const frame=async (textureSet,operation)=>{
    const r=await fetch(origin+paint+'/live',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:doc.revision,resolution:256,textureSet,operation})});
    if(!r.ok){
      const state=await json(paint+'/model-state');
      assert.fail(await r.text()+(state.logUrl?'\n'+await fetch(origin+state.logUrl).then(log=>log.text()):''));
    }
    return Buffer.from(await r.arrayBuffer());
  };
  await assert.rejects(commands(add('不存在','#1876eb',.81)),/没有可绘制的原 UV/);
  const scene=await json(paint+'/render-objects');
  assert.deepEqual(scene.materials,['Shell','Latch']);
  assert.deepEqual(scene.visibility,{'Twin panels':true});
  await commands({op:'renderVisibility',visibility:{'Twin panels':false}});
  assert.deepEqual(doc.paint.renderVisibility,{'Twin panels':false});
  await commands({op:'renderVisibility',visibility:{'Twin panels':true}},
    {op:'sourceMaterial',name:'Latch',patch:{roughness:.5}});
  assert.equal(doc.paint.renderVisibility,undefined);
  await commands(add('Shell','#d92820',.17),add('Latch','#1876eb',.81),add('Latch','#1876eb',.81));
  const {base,layers:[original,discard,ink]}=doc.paint.textureSets.Latch;
  assert.deepEqual(await json(route+'?fields=previewSlots'),{
    revision:doc.revision,material:'Shell',textureSets:['Latch']
  });
  assert.equal(base.roughness,.5);
  assert.equal(original.name,'源材质贴图');
  assert.ok(original.maps.color&&original.maps.roughness);
  assert.equal(doc.paint.layers.length,1);
  const shell=await frame('Shell');
  await commands(scoped('Latch',{op:'remove',id:discard.id}),scoped('Latch',{op:'update',id:ink.id,patch:{maskEnabled:true}}));
  await commands(scoped('Latch',{op:'stroke',id:ink.id,target:'mask',
    stroke:{uv:true,rect:[.55,0,1,1],value:0,opacity:1}}));
  const masked=await frame('Latch');
  assert.deepEqual(sample(masked,69),[24,118,235,0,207]);
  assert.deepEqual(sample(masked,186),[30,154,83,0,102]);
  if(!materialCli){
    const surfaces=async()=>fs.readdir(path.join(data,'model-geometry')).catch(error=>{
      if(error.code==='ENOENT')return [];
      throw error;
    });
    assert.deepEqual(await surfaces(),[]);
    const detail=async cache=>{
      const response=await fetch(origin+paint+'/live',{method:'POST',
        headers:{Origin:origin,'Content-Type':'application/json','Accept-Encoding':'gzip'},
        body:JSON.stringify({revision:doc.revision,textureSet:'Latch',resolution:4096,format:'pbr8',uvGuide:true})});
      if(!response.ok)assert.fail(await response.text());
      assert.equal(response.headers.get('content-encoding'),'gzip');
      assert.equal(response.headers.get('x-paint-cache'),cache);
      const hash=createHash('sha256');
      let bytes=0;
      for await(const chunk of response.body){bytes+=chunk.length;hash.update(chunk);}
      assert.equal(bytes,4096*4096*15);
      return hash.digest('hex');
    };
    assert.equal(await detail('miss'),await detail('hit'));
    assert.deepEqual(await surfaces(),[]);
    console.log('PASS secondary 4K preview with UV guide reuses compressed pixels without building geometry');
  }
  if(cliWorkbench){
    browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    const page=await browser.newPage({viewport:{width:1350,height:860}});
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin+'/paint.html?project='+doc.id);
    await page.locator('[data-area-mode=material]').click();
    const view=page.locator('.editor-viewport[data-state=ready]').first();await view.waitFor();
    const sets=page.locator('.texture-set-editor').first(),panel=page.locator('.texture-slot-properties').first();
    const slot=sets.locator('.texture-set-row[aria-pressed=true]');
    await sets.getByRole('button',{name:'Shell',pressed:true,exact:true}).waitFor();
    // The red X axis crosses a blue antialiased edge. Hide overlays before
    // classifying pixels by material color, keeping the zero-change assertion.
    const overlays=page.getByRole('button',{name:'显示叠加层',exact:true}).first();
    if(await overlays.getAttribute('aria-pressed')==='true')await overlays.click();
    const exe=path.join(path.dirname(paintToolsExecutable()),process.platform==='win32'?'arachne.exe':'arachne');
    const set=value=>JSON.parse(execFileSync(exe,['--data-dir',data,'material','set','--project',doc.id,
      '--slot','Latch','--layer-id',ink.id,'--roughness',value,'--json'],{encoding:'utf8'}));
    const notice=page.locator('#cli-material-notice');
    const displayed=value=>page.waitForFunction(value=>{
      const output=document.querySelector('#cli-material-notice output')?.textContent??'';
      return output.includes('→ '+value)&&output.includes('材质视口已更新');
    },value,{timeout:30000});
    await page.locator('#project-save-button').click();
    doc=await json(route);
    await until(async()=>(await json(paint+'/save-checkpoint')).revision===doc.revision,'保存工作台工程');
    set('.80');await displayed('0.8');
    // Compare the scene pixels; the orientation widget also contains red and blue.
    const scenePixels=()=>view.locator('canvas').first().screenshot({style:'.editor-viewport > :not(canvas){visibility:hidden !important}'});
    const before=await scenePixels();
    const saved=set('.37');await displayed('0.37');
    assert.equal(await slot.getAttribute('aria-label'),'Shell');
    const after=await scenePixels();
    const changed=await page.evaluate(async urls=>{
      const images=await Promise.all(urls.map(async url=>{
        const image=new Image();image.src='data:image/png;base64,'+url;await image.decode();
        const canvas=new OffscreenCanvas(image.width,image.height),ctx=canvas.getContext('2d');
        ctx.drawImage(image,0,0);return ctx.getImageData(0,0,image.width,image.height);
      }));
      const [a,b]=images;if(a.width!==b.width||a.height!==b.height)throw Error('视口尺寸变化');
      const counts={shell:0,latch:0,changedShell:0,changedLatch:0};
      for(let i=0;i<a.data.length;i+=4){
        const r=a.data[i],g=a.data[i+1],blue=a.data[i+2];
        const different=r!==b.data[i]||g!==b.data[i+1]||blue!==b.data[i+2];
        if(r>g+25&&r>blue+25){counts.shell++;if(different)counts.changedShell++;}
        if(blue>r+25&&blue>g+20){counts.latch++;if(different)counts.changedLatch++;}
      }
      return counts;
    },[before,after].map(image=>image.toString('base64')));
    console.log('Twin Panels viewport pixels',changed);
    assert.ok(changed.shell>100&&changed.latch>100&&changed.changedLatch>100);
    assert.equal(changed.changedShell,0);
    await notice.getByText('核对结果').click();
    assert.match(await notice.locator('details span').innerText(),/Latch.*0\.37/);
    assert.doesNotMatch(await notice.locator('details span').innerText(),/未改动|未修改/);
    await notice.getByRole('button',{name:'定位图层'}).click();
    assert.equal(await slot.getAttribute('aria-label'),'Latch');assert.equal(await page.locator('.layer-row[data-active-layer]').getAttribute('data-layer-id'),ink.id);
    assert.equal(await page.locator('[data-editor=properties] form.editor-properties [data-channel=roughness] input[type=number]').inputValue(),'0.37');
    const edited=structuredClone(doc.paint);edited.textureSets.Latch.layers.at(-1).values.roughness=.37;
    doc=await json(route);
    assert.deepEqual(doc.paint,edited);
    assert.deepEqual(await frame('Shell'),shell);
    assert.deepEqual(sample(await frame('Latch'),186),sample(masked,186));
    for(const [direction,value] of [['undo',.8],['redo',.37]]){
      await page.getByText('编辑',{exact:true}).filter({visible:true}).first().click();
      await page.locator('#'+direction).click();
      await page.waitForFunction(value=>document.querySelector('[data-editor=properties] form.editor-properties [data-channel=roughness] input[type=number]')?.value===String(value),value);
      edited.textureSets.Latch.layers.at(-1).values.roughness=value;
      assert.deepEqual((await json(route)).paint,edited);
    }
    assert.equal(await notice.isVisible(),false);assert.deepEqual(errors,[]);
    // The accessible name also reports the live connection and follow state.
    const follow=page.getByRole('button',{name:/^跟随智能体(?: · .+)?$/});
    const modeling=page.locator('[data-area-mode=modeling]'),material=page.locator('[data-area-mode=material]');
    assert.equal(await follow.getAttribute('aria-pressed'),'false');
    await modeling.click();
    await follow.click();
    const fill=name=>JSON.parse(execFileSync(exe,['--data-dir',data,'material','fill','--project',doc.id,
      '--slot','Latch','--layer',name,'--color','#ef8125','--json'],{encoding:'utf8'}));
    const applied=fill('自动跟随');
    await notice.locator('output').filter({hasText:'Latch / 自动跟随'}).waitFor();
    assert.equal(await material.getAttribute('aria-pressed'),'true');
    assert.equal(await slot.getAttribute('aria-label'),'Latch');
    assert.equal((await json(route)).revision,applied.revision);
    await modeling.click();
    assert.equal(await follow.getAttribute('aria-pressed'),'false');
    const paused=fill('手动接管');
    await notice.locator('output').filter({hasText:'手动接管'}).waitFor();
    assert.equal(await modeling.getAttribute('aria-pressed'),'true');
    await follow.click();
    await notice.locator('output').filter({hasText:'Latch / 手动接管'}).waitFor();
    assert.equal(await material.getAttribute('aria-pressed'),'true');
    await page.keyboard.press('Escape');
    assert.equal(await follow.getAttribute('aria-pressed'),'false');
    assert.equal((await json(route)).revision,paused.revision);
    assert.deepEqual(errors,[]);
    console.log('PASS CLI follow, manual takeover and resume without an extra edit');
    console.log('PASS CLI r'+saved.revision+' rendered in open viewport, Shell selection preserved, locate Latch, UI undo/redo and full paint equality');
    return;
  }
  if(materialCli){
    const {checkMaterialCli}=await import('./material-cli-check.mjs');
    return checkMaterialCli({data,doc,paint,json,frame,shell,masked,ink,stop:()=>stopFixture(server),
      start:async()=>{({server,origin}=await launchFixture(data));await until(()=>fetch(origin+'/api/health').then(r=>r.ok,()=>false),'重开工作台');},
      refresh:async()=>doc=await json(route)});
  }
  assert.deepEqual(await frame('Shell'),shell);
  doc=await json(paint+'/undo',{revision:doc.revision});
  assert.deepEqual(sample(await frame('Latch'),186),[24,118,235,0,207]);
  doc=await json(paint+'/redo',{revision:doc.revision});
  doc=await json(route);
  assert.deepEqual(await frame('Latch'),masked);
  assert.deepEqual(await frame('Shell'),shell);

  // Exercise the shipped Rust CLI entry, discovering the target from its inventory.
  const cliBin=path.join(path.dirname(paintToolsExecutable()),process.platform==='win32'?'arachne.exe':'arachne');
  const cli=args=>JSON.parse(execFileSync(cliBin,['--data-dir',data,'--project',doc.id,'--json',...args],{encoding:'utf8'}));
  await json(paint+'/save-checkpoint',{revision:doc.revision});
  const inventory=cli(['material','inspect']);
  assert.equal(inventory.writeBlocker,null);
  const object=inventory.objects.find(object=>object.name==='Twin panels');
  assert.deepEqual(object.slots,['Shell','Latch']);
  const latch=inventory.slots.find(set=>set.name==='Latch'&&object.slots.includes(set.name));
  const finish=latch.layers.find(layer=>layer.mask?.enabled&&layer.mask.strokes===1&&layer.values?.roughness===.81);
  assert.ok(finish,'expected masked Latch finish layer');
  const beforeEdit=structuredClone(doc.paint);
  assert.throws(()=>cli(['material','set','--slot','Shell','--layer-id',finish.id,'--roughness','0.37','--if-revision',String(inventory.revision)]),/.+/);
  const expected=structuredClone(doc.paint);
  expected.textureSets[latch.name].layers.find(layer=>layer.id===finish.id).values.roughness=.37;
  const setReceipt=cli(['material','set','--slot',latch.name,'--layer-id',finish.id,'--roughness','0.37','--if-revision',String(inventory.revision)]);
  assert.equal(setReceipt.changed,true);
  doc=await json(route);
  assert.deepEqual(doc.paint,expected);
  const checked=cli(['material','inspect']);
  assert.equal(checked.revision,inventory.revision+1);
  const revised=await frame('Latch');
  assert.deepEqual(sample(revised,69),[24,118,235,0,94]);
  assert.deepEqual(sample(revised,186),sample(masked,186));
  assert.deepEqual(await frame('Shell'),shell);
  const hist=cli(['project','history']);
  assert.ok(Array.isArray(hist.undo)&&hist.undo.length>=1);
  const undone=cli(['project','undo','--if-revision',String(checked.revision)]);
  assert.equal(undone.action,'undo');
  doc=await json(route);
  assert.deepEqual(doc.paint,beforeEdit);
  assert.deepEqual(await frame('Latch'),masked);
  const redone=cli(['project','redo','--if-revision',String(doc.revision)]);
  assert.equal(redone.action,'redo');
  doc=await json(route);
  assert.deepEqual(doc.paint,expected);
  cli(['project','undo','--if-revision',String(doc.revision)]);
  doc=await json(route);
  console.log('PASS CLI: discover slots and mask, edit one roughness, history/undo/redo; Shell identical, Latch roughness 207 -> 94, masked 102 -> 102');
  const graph=defaultMaterialGraph();
  assert.deepEqual(await frame('Latch',{op:'shader',graph}),masked);
  graph.links=graph.links.filter(link=>!(link.to.node==='pbr'&&link.to.port==='roughness'));
  graph.nodes.find(node=>node.type==='pbr').params.roughness=.28;
  const draft=await frame('Latch',{op:'shader',graph});
  assert.deepEqual(sample(draft,69),[24,118,235,0,71]);
  await commands(scoped('Latch',{op:'shader',graph}));
  assert.deepEqual((await json(route)).paint.textureSets.Latch.materialGraph,graph);
  assert.equal(doc.paint.materialGraph,undefined);
  assert.deepEqual(await frame('Latch'),draft);
  assert.deepEqual(await frame('Shell'),shell);
  doc=await json(paint+'/undo',{revision:doc.revision});
  assert.deepEqual(await frame('Latch'),masked);
  doc=await json(paint+'/redo',{revision:doc.revision});
  assert.deepEqual(await frame('Latch'),draft);
  doc=await json(paint+'/undo',{revision:doc.revision});
  console.log('PASS textured slot seeding, source roughness, independent UV masks, undo, redo and reopened pixels');
  await verifySlotBase();
  const finished=({id})=>until(async()=>{
    const job=await json(route+'/jobs/'+id);
    if(['failed','interrupted','cancelled'].includes(job.status))throw Error(job.error);
    return job.status==='completed'&&job;
  },id);
  if(process.argv.includes('--render-smoke')){
    const camera={projection:'perspective',eye:[0,0,3],target:[0,0,0],up:[0,1,0],fov:42,orthoHeight:2};
    const base={width:160,height:128,samples:2,transparent:true};
    const lighting={...renderLightingDefaults,lightStrength:.75};
    const flatNormal={op:'add',kind:'fill',patch:{channels:{color:false,metallic:false,roughness:false,normal:true},
      values:{color:'#000000',metallic:0,roughness:.5,normal:'#8080ff'}}};
    await commands(scoped('Shell',flatNormal),scoped('Latch',flatNormal),
      {op:'renderRegion',region:{enabled:true,crop:true,x0:.125,y0:.25,x1:.875,y1:.75}},
      {op:'renderCamera',camera},{op:'renderBookmark',action:'add',id:'front',patch:{name:'  正面  ',camera,lighting,optics:'source'}},
      {op:'renderPreset',preset:captureRenderPreset(updateDeliveryOptions({},{...base,framing:'saved',bitDepth:16,pngSpace:'display-p3'}))});
    doc=await json(route);
    assert.equal(doc.paint.renderBookmarks[0].name,'正面');
    for(const output of [{fileFormat:'PNG',bitDepth:16,pngSpace:'display-p3'},
      {fileFormat:'OPEN_EXR',bitDepth:16,exrSpace:'lin_ap1_scene'}]){
      const pngOutput=output.fileFormat==='PNG';
      const submitted=pngOutput
        ?await json(paint+'/render',{revision:doc.revision,useProjectPreset:true,useProjectCamera:true,settings:{device:'cpu'}})
        :(await json(paint+'/render-batch',{revision:doc.revision,requestId:'smoke',bookmarkIds:['front'],
          settings:{...base,device:'cpu',...output}})).jobs[0];
      const job=await finished(submitted);
      const render=job.render,response=await fetch(origin+job.renderUrl);
      assert.equal(response.status,200);
      const png=Buffer.from(await response.arrayBuffer());
      assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20),png[24],png[25]],
        [120,64,output.fileFormat==='PNG'?16:8,6]);
      assert.deepEqual(render.resolution,[120,64]);
      assert.deepEqual(render.camera,camera);
      assert.equal(render.samples,2);
      assert.equal(render.pngSha256,createHash('sha256').update(png).digest('hex'));
      const download=async (filename,expected)=>{
        const file=path.join(data,filename);
        cli(['render','status','--job',job.id,'--output',file]);
        assert.deepEqual(await fs.readFile(file),expected);
      };
      await download(output.fileFormat+'.png',png);
      const bytesPerPixel=png[24]===16?8:4,scanline=120*bytesPerPixel+1;
      const chunks=[];
      for(let offset=8;offset<png.length;){
        const size=png.readUInt32BE(offset);
        if(png.toString('ascii',offset+4,offset+8)==='IDAT')chunks.push(png.subarray(offset+8,offset+8+size));
        offset+=size+12;
      }
      const rows=inflateSync(Buffer.concat(chunks)),blue=bytesPerPixel/2,alpha=3*bytesPerPixel/4;
      let redShell=0,blueLatch=0;
      for(let y=20;y<44;y++){
        const row=rows.subarray(y*scanline,(y+1)*scanline);
        assert.equal(row[0],1); // Native render PNG uses the Sub filter.
        for(let i=1+bytesPerPixel;i<row.length;i++)row[i]+=row[i-bytesPerPixel];
        // Several hundred samples inside each panel avoid relying on an
        // individual two-sample path through the preview's specular lighting.
        for(let x=20;x<100;x++){
          const i=1+x*bytesPerPixel;
          if(row[i+alpha]<128)continue;
          if(x<51&&row[i]>row[i+blue]+20)redShell++;
          if(x>69&&row[i+blue]>row[i]+20)blueLatch++;
        }
      }
      assert.ok(redShell>50&&blueLatch>50,`panel colors for ${output.fileFormat}: red ${redShell}, blue ${blueLatch}`);
      assert.equal(render.textureSets.Latch.color,job.textureSetBakes.Latch.report.files['f_16xl_BaseColor.png']);
      assert.equal(render.textureSets.Latch.normal,render.textures.normal);
      const plan=processMaterialDelivery({action:'render',report:job.paintReport,sets:{Latch:job.textureSetBakes.Latch.report}});
      assert.equal(plan.textureSets.Latch.normal,plan.maps.normal);
      const bakedSources=render.textureSampling.sources.filter(([w,h])=>w===4096&&h===4096);
      assert.equal(bakedSources.length,Object.keys(plan.files).length);
      const bindings=Object.keys(plan.maps).length+Object.keys(plan.textureSets.Latch).length;
      assert.ok(bakedSources.length<bindings);
      if(output.fileFormat==='PNG'){
        console.log('4K map bindings '+bindings+', distinct uploads '+bakedSources.length);
        assert.equal(render.pngSpace,'display-p3');
        assert.notEqual(png.indexOf(Buffer.from('display-p3')), -1);
      }else{
        assert.deepEqual(render.cameraBookmark,{id:'front',name:'正面'});
        assert.deepEqual(render.lighting,lighting);
        assert.equal(render.optics,null);
        const response=await fetch(origin+job.outputUrl);
        assert.equal(response.status,200);
        const exr=Buffer.from(await response.arrayBuffer());
        assert.equal(exr.readUInt32LE(0),20000630);
        await download('result.EXR',exr);
        assert.equal(render.colorInteropID,'lin_ap1_scene');
        assert.equal(render.alphaMode,'premultiplied');
        assert.equal(render.exrSha256,createHash('sha256').update(exr).digest('hex'));
      }
    }
    console.log('PASS cropped 16-bit Display P3 PNG and ACEScg EXR with distinct slots and shared 4K textures');
  }
  const glbSmoke=process.argv.includes('--glb-smoke'),archiveSmoke=process.argv.includes('--archive-smoke');
  if(!glbSmoke&&!archiveSmoke)return;
  if(archiveSmoke){
    const camera={projection:'orthographic',eye:[0,0,3],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:1.55};
    await commands(scoped('Latch',{op:'stroke',id:ink.id,target:'mask',stroke:{
      uv:true,radius:.012,hardness:1,opacity:1,value:0,stamps:Array.from({length:1024},()=>[.8,.5])
    }}),{op:'renderCamera',camera},
    {op:'renderBookmark',action:'add',id:'archive-camera',patch:{name:'  双面板 🔍  ',camera,optics:'source'}},
    {op:'sceneCursor',position:[.5,-.25,.125]},
    {op:'renderPreset',preset:captureRenderPreset({width:160,height:128,framing:'saved'})});
    assert.deepEqual(await frame('Latch'),masked);
  }
  let preview=await finished(await json(paint+'/preview',{revision:doc.revision}));
  if(glbSmoke){
    const originalPreview=preview;
    await commands({op:'renderVisibility',visibility:{'Twin panels':false}});
    preview=await finished(await json(paint+'/preview',{revision:doc.revision}));
    assert.deepEqual(preview.reusedPaintBake,{jobId:originalPreview.id,revision:originalPreview.revision});
    assert.equal(preview.paintReport.revision,doc.revision);
    assert.deepEqual(preview.paintReport.files,originalPreview.paintReport.files);
    assert.equal(preview.textureSetBakes.Latch.report.revision,doc.revision);
    assert.deepEqual(preview.textureSetBakes.Latch.report.files,originalPreview.textureSetBakes.Latch.report.files);

    const request={revision:doc.revision,previewId:preview.id,confirmed:true};
    const {directory,report}=preview.textureSetBakes.Latch;
    const map=path.join(data,'projects',doc.id,'jobs',preview.id,'paint',directory,Object.keys(report.files)[0]);
    const file=await fs.open(map,'r+'),original=Buffer.alloc(1);
    try{
      assert.equal((await file.read(original,0,1,24)).bytesRead,1);
      await file.write(Buffer.from([original[0]^1]),0,1,24);
      await assert.rejects(json(paint+'/export-glb',request),/预览贴图尺寸或指纹变化/);
      const originalMap=path.join(data,'projects',doc.id,'jobs',originalPreview.id,'paint',directory,path.basename(map));
      const unchanged=await fs.open(originalMap,'r');
      try{
        const sourceByte=Buffer.alloc(1);
        await unchanged.read(sourceByte,0,1,24);
        assert.deepEqual(sourceByte,original);
      }finally{await unchanged.close();}
    }finally{
      await file.write(original,0,1,24);
      await file.close();
    }
    const delivery=await finished(await json(paint+'/export-glb',request));
    const response=await fetch(origin+delivery.glbUrl);
    assert.equal(response.status,200);
    const bytes=Buffer.from(await response.arrayBuffer()),jsonSize=bytes.readUInt32LE(12);
    const gltf=JSON.parse(bytes.toString('utf8',20,20+jsonSize));
    assert.equal(delivery.glbSha256,createHash('sha256').update(bytes).digest('hex'));
    assert.equal(gltf.asset.extras.arachne.revision,doc.revision);
    assert.equal(gltf.asset.extras.arachne.uvSha256,doc.source.uvSha256);
    const uvBytes=model=>{
      const size=model.readUInt32LE(12),json=JSON.parse(model.toString('utf8',20,20+size));
      return json.meshes.flatMap(mesh=>mesh.primitives.map(primitive=>{
        const uv=json.accessors[primitive.attributes.TEXCOORD_0],view=json.bufferViews[uv.bufferView];
        assert.equal(uv.componentType,5126);
        const stride=view.byteStride??8,offset=28+size+(view.byteOffset??0)+(uv.byteOffset??0);
        return Buffer.concat(Array.from({length:uv.count},(_,i)=>model.subarray(offset+i*stride,offset+i*stride+8)));
      }));
    };
    assert.deepEqual(uvBytes(bytes),uvBytes(await fs.readFile(doc.source.reviewSource)));
    assert.deepEqual(gltf.materials.map(({name})=>name),['Shell','Latch']);
    const viewFor=index=>gltf.bufferViews[gltf.images[gltf.textures[index].source].bufferView];
    assert.deepEqual(preview.reusedTextureSets,['Shell','Latch']);
    const solid=gltf.materials[0].pbrMetallicRoughness;
    assert.equal(solid.baseColorTexture,undefined);
    assert.equal(solid.metallicRoughnessTexture,undefined);
    assert.equal(solid.metallicFactor,0);
    assert.equal(solid.roughnessFactor,43/255);
    const srgb=v=>Math.round(255*(v<=.0031308?12.92*v:1.055*Math.pow(v,1/2.4)-.055));
    assert.deepEqual(solid.baseColorFactor.slice(0,3).map(srgb),[217,40,32]);
    assert.equal(solid.baseColorFactor[3],1);
    const starts=new Set();
    for(const {pbrMetallicRoughness:pbr} of gltf.materials.slice(1)){
      for(const map of [pbr.baseColorTexture,pbr.metallicRoughnessTexture]){
        const view=viewFor(map.index),start=28+jsonSize+(view.byteOffset??0);
        assert.equal(bytes.toString('ascii',start+12,start+16),'IHDR');
        assert.deepEqual([bytes.readUInt32BE(start+16),bytes.readUInt32BE(start+20)],[4096,4096]);
        starts.add(start);
      }
    }
    assert.equal(starts.size,2);
    if(!archiveSmoke){
      await commands(scoped('Latch',{op:'update',id:ink.id,patch:{values:{...ink.values,roughness:.62}}}));
      const revised=await finished(await json(paint+'/preview',{revision:doc.revision}));
      assert.deepEqual(revised.reusedTextureSets,['Shell']);
      assert.deepEqual(revised.paintReport.files,preview.paintReport.files);
      assert.notDeepEqual(revised.textureSetBakes.Latch.report.files,preview.textureSetBakes.Latch.report.files);
    }
    console.log('PASS 4K cache reused across revisions, copied maps verified independently and both stacks embedded in GLB');
  }
  if(archiveSmoke){
    const {unzipSync,zipSync}=await import('three/addons/libs/fflate.module.js');
    const readArchive=async url=>{
      const response=await fetch(origin+url);
      assert.equal(response.status,200);
      return Buffer.from(await response.arrayBuffer());
    };
    const backup=await finished(await json(paint+'/backup',{revision:doc.revision}));
    const inspect=async bytes=>{
      const response=await fetch(origin+'/api/archive-inspect',{
        method:'POST',headers:{Origin:origin,'Content-Type':'application/zip'},body:bytes
      });
      assert.equal(response.status,200);
      const summary=await response.json();
      assert.equal(summary.supported,true);
      return summary;
    };
    const backupBytes=await readArchive(backup.archiveUrl);
    const backupSummary=await inspect(backupBytes);
    assert.ok(backupSummary.thumbnail?.length>100);
    const backupZip=unzipSync(backupBytes);
    const backupReport=JSON.parse(Buffer.from(backupZip['project-report.json']));
    assert.equal(backup.portable,true);
    assert.equal(backupReport.revision,doc.revision);
    assert.ok(backupReport.registration.files['registration/model.glb']);
    const {version,paint:archivedPaint}=JSON.parse(Buffer.from(backupZip['editable/manifest.json']));
    assert.equal(version,2,'compact strokes in a secondary texture set require version 2');
    assert.deepEqual(archivedPaint.textureSets,doc.paint.textureSets);
    const emptyVisibility=restoreArchivedPaint({...archivedPaint,renderVisibility:{}});
    assert.equal(emptyVisibility.renderVisibility,undefined);
    assert.equal(emptyVisibility.renderBookmarks.find(bookmark=>bookmark.id==='archive-camera').name,'双面板 🔍');
    const {renderCamera:omittedCamera,...missingCamera}=archivedPaint;
    assert.ok(omittedCamera);
    assert.throws(()=>restoreArchivedPaint(missingCamera),/需要已保存的相机/);
    const altered=structuredClone(archivedPaint);
    const block=altered.textureSets.Latch.layers.find(layer=>layer.id===ink.id).maskStrokes.find(stroke=>stroke.strokeBlock);
    assert.ok(block,'backup contains compact secondary mask strokes');
    const encoded=block.strokeBlock;
    block.strokeBlock='AAAA';
    assert.throws(()=>restoreArchivedPaint(altered),/无法读取压实笔触/);
    const strokes=JSON.parse(gunzipSync(Buffer.from(encoded,'base64')).toString('utf8'));
    strokes.find(stroke=>stroke.stamps).stamps[0][0]=2;
    block.strokeBlock=gzipSync(JSON.stringify(strokes)).toString('base64');
    assert.throws(()=>restoreArchivedPaint(altered),/表面笔触参数无效/);
    for(const [texturePreset,mask,normal,bands] of [
      ['unreal-orm','ORM.png','Normal_DirectX.png',['ao','roughness','metallic']],
      ['unity-hdrp','MaskMap.png','Normal_OpenGL.png',['metallic','ao',0,'!roughness']]
    ]){
      const delivery=await finished(await json(paint+'/export-textures',{
        revision:doc.revision,previewId:preview.id,confirmed:true,texturePreset
      }));
      const bytes=await readArchive(delivery.packageUrl);
      const archive=unzipSync(bytes,{filter:({name})=>name==='project-report.json'||name.endsWith('.png')});
      const report=JSON.parse(Buffer.from(archive['project-report.json']));
      const latch=report.textureSets.Latch;
      assert.equal(latch.directory,'texture-sets/01-Latch');
      for(const [stack,prefix] of [[report,''],[latch,latch.directory+'/']]){
        const member=prefix+'presets/'+texturePreset+'/';
        const outputs=stack.textureOutput.files;
        assert.deepEqual(outputs[member+mask].bands,bands);
        for(const name of [mask,normal,'BaseColor.png','Emissive.png','Height.png']){
          const file=member+name,png=Buffer.from(archive[file]);
          const hash=createHash('sha256').update(png).digest('hex');
          assert.equal(outputs[file].sha256,hash);
          assert.equal(report.fileSha256[file],hash);
          assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[4096,4096]);
        }
        if(texturePreset==='unity-hdrp')
          assert.deepEqual(archive[member+normal],archive[prefix+'textures/f_16xl_normal.png']);
      }
      assert.notDeepEqual(archive['presets/'+texturePreset+'/BaseColor.png'],
        archive[latch.directory+'/presets/'+texturePreset+'/BaseColor.png']);
      if(texturePreset==='unity-hdrp'){
        const restored=await fetch(origin+'/api/projects/paint-import',{
          method:'POST',headers:{Origin:origin,'Content-Type':'application/zip'},body:bytes
        });
        const next=await restored.json();
        assert.equal(restored.status,201,JSON.stringify(next).slice(0,200));
        assert.equal(next.source.reviewSource,doc.source.reviewSource);
        assert.deepEqual(next.paint.textureSets.Latch,doc.paint.textureSets.Latch);
      }
    }
    console.log('PASS Unreal and Unity ZIP members match both frozen 4K texture stacks and the project reopens');
    const delivery=await finished(await json(paint+'/export',{
      revision:doc.revision,previewId:preview.id,confirmed:true,texturePreset:'separate',
      settings:{width:160,height:128,samples:2,transparent:true,device:'cpu',
        fileFormat:'OPEN_EXR',bitDepth:16,exrSpace:'lin_ap1_scene'}
    }));
    const deliveryBytes=await readArchive(delivery.packageUrl);
    const published=unzipSync(deliveryBytes,{
      filter:({name})=>['project-report.json','model.glb','render.png','render.exr','render-report.json','materials.json'].includes(name)
    });
    const report=JSON.parse(Buffer.from(published['project-report.json']));
    const materials=JSON.parse(Buffer.from(published['materials.json']));
    assert.ok(report.delivery.registration['registration/model.glb']);
    const deliverySummary=await inspect(deliveryBytes);
    for(const summary of [backupSummary,deliverySummary]){
      assert.equal(summary.sets,2);
      assert.equal(summary.layers,doc.paint.layers.length);
      assert.equal(summary.totalLayers,doc.paint.layers.length+doc.paint.textureSets.Latch.layers.length);
    }
    assert.equal(deliverySummary.model,backupSummary.model);
    assert.ok(deliverySummary.thumbnail===backupSummary.thumbnail,'delivery must preview the same registered model as its backup');
    const channels=[materials.channels.color,materials.textureSets.Latch.channels.roughness];
    const deliveryMaps=unzipSync(deliveryBytes,{filter:({name})=>channels.some(channel=>channel.file===name)});
    for(const channel of channels){
      const bytes=Buffer.from(deliveryMaps[channel.file]);
      assert.deepEqual([bytes.readUInt32BE(16),bytes.readUInt32BE(20)],[4096,4096]);
      assert.equal(createHash('sha256').update(bytes).digest('hex'),channel.sha256);
      assert.equal(report.fileSha256[channel.file],channel.sha256);
    }
    assert.equal(materials.uvSha256,doc.source.uvSha256);
    assert.equal(materials.revision,doc.revision);
    assert.equal(report.fileSha256['model.glb'],createHash('sha256').update(published['model.glb']).digest('hex'));
    const png=Buffer.from(published['render.png']);
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[160,128]);
    assert.equal(report.fileSha256['render.png'],createHash('sha256').update(png).digest('hex'));
    const exr=Buffer.from(published['render.exr']);
    assert.equal(exr.readUInt32LE(0),20000630);
    const renderReport=JSON.parse(Buffer.from(published['render-report.json']));
    assert.equal(renderReport.colorInteropID,'lin_ap1_scene');
    assert.deepEqual(renderReport.resolution,[160,128]);
    assert.equal(report.delivery.render.file,'render.exr');
    assert.equal(report.delivery.render.sha256,createHash('sha256').update(exr).digest('hex'));
    assert.equal(report.fileSha256['render.exr'],report.delivery.render.sha256);
    const clean=path.join(data,'clean-restore');
    const fixture=await launchFixture(clean);
    try{
      await until(()=>fetch(fixture.origin+'/api/health').then(r=>r.ok,()=>false),'独立恢复服务');
      const restore=bytes=>fetch(fixture.origin+'/api/projects/paint-import',{
        method:'POST',headers:{Origin:fixture.origin,'Content-Type':'application/zip'},body:bytes
      });
      const manifestPath='editable/manifest.json',reportPath='project-report.json';
      const editBackup=edit=>{
        const manifest=JSON.parse(Buffer.from(backupZip[manifestPath]));
        const report=structuredClone(backupReport);
        edit(manifest);
        const bytes=Buffer.from(JSON.stringify(manifest));
        report.editable.geometry=manifest.geometry;
        report.fileSha256[manifestPath]=createHash('sha256').update(bytes).digest('hex');
        return zipSync({...backupZip,[manifestPath]:bytes,[reportPath]:Buffer.from(JSON.stringify(report))},{level:1});
      };
      const wrongModel=await restore(editBackup(manifest=>{manifest.geometry.registrationSha256='0'.repeat(64);}));
      assert.equal(wrongModel.status,400);
      assert.match((await wrongModel.json()).error,/包内登记模型与工程清单不一致/);
      const unlistedSlot=await restore(editBackup(manifest=>{
        manifest.paint.textureSets={'外壳备用':manifest.paint.textureSets.Latch};
      }));
      assert.equal(unlistedSlot.status,400);
      assert.match((await unlistedSlot.json()).error,/纹理集与登记的材质槽不匹配/);
      assert.deepEqual(await (await fetch(fixture.origin+'/api/projects')).json(),[]);
      const registrations=await fs.readdir(path.join(clean,'model-sources'))
        .catch(error=>{if(error.code==='ENOENT')return [];throw error;});
      assert.deepEqual(registrations,[]);
      const restored=await restore(deliveryBytes);
      const next=await restored.json();
      assert.equal(restored.status,201,JSON.stringify(next).slice(0,200));
      const response=await fetch(fixture.origin+'/api/projects/'+next.id);
      assert.equal(response.status,200);
      const reopened=await response.json();
      assert.deepEqual(reopened.paint.textureSets,doc.paint.textureSets);
      for(const field of ['renderCamera','renderBookmarks','renderPreset','sceneCursor'])
        assert.deepEqual(reopened.paint[field],doc.paint[field]);
      assert.equal(reopened.source.uvSha256,doc.source.uvSha256);
      const mask=await fetch(fixture.origin+'/api/projects/'+reopened.id+'/paint/live',{
        method:'POST',headers:{Origin:fixture.origin,'Content-Type':'application/json'},
        body:JSON.stringify({revision:reopened.revision,resolution:256,textureSet:'Latch'})
      });
      assert.equal(mask.status,200,mask.ok?'':await mask.text());
      assert.deepEqual(Buffer.from(await mask.arrayBuffer()),masked);
      const installed=await fs.realpath(reopened.source.reviewSource);
      assert.match(path.relative(await fs.realpath(clean),installed),/^model-sources[/\\]/);
      assert.equal(createHash('sha256').update(await fs.readFile(installed)).digest('hex'),
        doc.source.files[doc.source.reviewSource]);
    }finally{await stopFixture(fixture.server);}
    console.log('PASS rendered delivery reopens in a clean workspace with its original model, UV and both texture sets');
  }
}

async function verifyUVFollow(doc,route){
  const page=await browser.newPage({viewport:{width:1530,height:960}});
  page.setDefaultTimeout(12000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/paint.html?project='+doc.id);
  await page.locator('[data-area-mode=modeling]').click();
  const area=page.locator('.editor-area[data-editor=viewport]:visible').first();
  const canvas=area.locator('.editor-viewport[data-state=ready] canvas').first();
  await canvas.waitFor();
  const dock=page.locator('.editor-area[data-editor=shader]:visible').first();
  await dock.getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('option',{name:'UV 编辑器',exact:true}).click();
  const uv=page.locator('.editor-area[data-editor=uv]:visible').first();
  const picker=uv.locator('select[aria-label="UV 纹理集"]');
  const stage=uv.locator('.uv-stage');
  const pick=async x=>{
    const box=await canvas.boundingBox();
    await canvas.click({position:{x:box.width*x,y:box.height*.50}});
  };
  await pick(.65);
  await area.getByRole('button',{name:'交互模式',exact:true}).click();
  await page.getByRole('option',{name:'编辑模式',exact:true}).click();
  await canvas.press('3');
  const previews=[];
  page.on('request',r=>{if(r.url().endsWith('/paint/live')&&r.postDataJSON()?.textureSet==='Latch')previews.push(r.postDataJSON().resolution);});
  await until(async()=>{await pick(.65);return (await area.innerText()).includes('已选 1 面');},'选中副材质面');
  await until(async()=>await picker.inputValue()==='Latch'&&await stage.getAttribute('data-uv-count')==='1','UV 跟随活动面');
  const checkOriginal=async()=>{
    const image=uv.getByLabel('UV 画布');
    assert.deepEqual(await image.evaluate(c=>[c.width,c.height]),[64,32]);
    const rect=await image.boundingBox();
    assert.ok(Math.abs(rect.width-rect.height*2)<1);
    assert.match(await uv.innerText(),/原图 64 × 32/);
    assert.deepEqual(previews,[],'Untouched GLB color uses the original image without requesting a square bake');
  };
  // Probe the green stripe in original.png, away from the shared gray region.
  const pixel=()=>uv.getByLabel('UV 画布').evaluate(c=>Array.from(c.getContext('2d').getImageData(Math.floor(c.width*.8),Math.floor(c.height*.5),1,1).data).slice(0,3));
  await until(async()=>String(await pixel())==='30,154,83','UV 显示原模型副材质贴图');
  await checkOriginal();
  const bounds=await uv.getByLabel('UV 画布').boundingBox();
  await page.mouse.move(bounds.x+bounds.width*.5,bounds.y+bounds.height*.25);
  const [u,v]=(await uv.locator('.uv-coordinates').textContent()).match(/[\d.]+/g).map(Number);
  assert.ok(Math.abs(u-.5)<.01&&Math.abs(v-.75)<.01,`Unexpected UV coordinates ${u}, ${v}`);
  await uv.getByRole('button',{name:'UV',exact:true}).click();
  const downloading=page.waitForEvent('download');
  await page.getByRole('menuitem',{name:'导出 UV 布局 PNG'}).click();
  const png=await fs.readFile(await (await downloading).path());
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[64,32]);
  await uv.getByRole('button',{name:'展开UV 侧栏'}).click();
  const sidebar=uv.getByRole('complementary',{name:'UV 侧栏'});
  await sidebar.getByText('64 × 32 px',{exact:true}).waitFor();
  await sidebar.getByRole('tab',{selected:true}).press('n');
  await sidebar.waitFor({state:'hidden'});
  const pin=async()=>{
    await uv.getByRole('button',{name:'视图',exact:true}).click();
    await page.getByRole('menuitem',{name:'固定当前贴图'}).click();
  };
  await pin();
  await pick(.35);
  await until(async()=>await stage.getAttribute('data-uv-count')==='0','固定贴图不显示其他材质的面');
  assert.equal(await picker.inputValue(),'Latch');
  await pin();
  await until(async()=>await picker.inputValue()===''&&await stage.getAttribute('data-uv-count')==='1','切回主材质面');
  await uv.getByRole('button',{name:'同步选择',exact:true}).click();
  await pick(.65);
  await until(async()=>await picker.inputValue()==='Latch'&&await stage.getAttribute('data-uv-count')==='1','开启同步选择后重新跟随副材质面');
  await checkOriginal();
  assert.equal((await json(route)).revision,doc.revision);
  assert.deepEqual(errors,[]);
  await page.close();
  console.log('PASS UV follows the active face across unpainted GLB slots without an edit');
}
async function verifySourceShader(doc,route){
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  await verifyUVFollow(doc,route);
  const page=await browser.newPage({viewport:{width:1530,height:960}});
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e);});
  page.on('console',message=>{if(message.type()==='error'&&/Shader Error|VALIDATE_STATUS|GL_INVALID/.test(message.text()))errors.push(message.text());});
  page.setDefaultTimeout(15000);
  const shader=page.locator('.editor-area[data-editor=shader]'),stage=shader.locator('.shader-stage');
  const add=shader.getByRole('button',{name:'添加材质节点',exact:true});
  async function selectSlot(){
    await page.locator('.editor-viewport[data-state=ready]').first().waitFor();
    const name=shader.getByRole('textbox',{name:'节点资源名称'});
    if(await name.inputValue()!=='Latch'){
      await shader.getByRole('button',{name:'节点编辑材质',exact:true}).click();
      await page.getByRole('option',{name:/Latch/}).click();
    }
    await shader.locator('[data-node=source-mapping]').waitFor();
    assert.equal(await name.inputValue(),'Latch');
    assert.ok(await add.isEnabled());
  }
  await page.goto(origin+'/paint.html?project='+doc.id);
  await page.locator('[data-area-mode=modeling]').click();
  await selectSlot();
  assert.equal((await json(route)).revision,doc.revision);
  const source=shader.locator('[data-node=source-color]');
  assert.deepEqual((await shader.locator('.shader-group-title').allTextContents()).sort(),['Mapping','Textures']);
  assert.equal(await shader.locator('[data-node=paint]').count(),0);
  assert.equal(await shader.locator('[data-node=source-fan]').count(),1);
  assert.equal(await shader.locator('.shader-node[data-type=image]').count(),4);
  assert.equal(await shader.locator('.shader-node[data-type=principled]').count(),1);
  const textureLayout=async()=>{
    const cards=await stage.locator('.shader-map-full').evaluateAll(nodes=>nodes.map(n=>({
      y:n.style.top,rect:n.getBoundingClientRect().toJSON(),fields:[...n.querySelectorAll('.shader-fixed')].map(f=>f.innerText)
    })));
    assert.equal(cards.length,4);
    assert.ok(cards.every(({rect},i)=>!i||rect.top>=cards[i-1].rect.bottom));
    for(const card of cards)assert.deepEqual(card.fields,['线性','平直','重复','单张图像']);
    assert.deepEqual(await stage.locator('.shader-vector-label').allTextContents(),['位置','旋转','缩放']);
    return cards.map(card=>card.y);
  };
  const docked=await textureLayout();
  assert.ok((await stage.boundingBox()).height<600);
  await stage.focus();await page.keyboard.press('Control+Space');
  await page.waitForFunction(()=>document.querySelector('.editor-area[data-editor=shader] .shader-stage').clientHeight>=600);
  assert.deepEqual(await textureLayout(),docked);
  await stage.locator('[data-frame=source-mapping-frame] .shader-group-title').click({trial:true,timeout:3000});
  await stage.focus();await page.keyboard.press('Control+Space');
  await page.waitForFunction(()=>document.querySelector('.editor-area[data-editor=shader] .shader-stage').clientHeight<600);
  assert.deepEqual(await textureLayout(),docked);
  assert.equal((await json(route)).revision,doc.revision);
  const frame=async revision=>{
    const response=await fetch(origin+route+'/paint/live',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision,textureSet:'Latch',resolution:256,format:'legacy'})});
    assert.ok(response.ok,response.ok?'':await response.text());
    return Buffer.from(await response.arrayBuffer());
  };
  // Import directly into the auto graph, before any explicit graph exists.
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),source.locator('.shader-image-open').click()]);
  const replacement=panels().getAll('attachment').find(file=>file.name==='orm.png');
  const buffer=Buffer.from(await replacement.arrayBuffer());
  const [response]=await Promise.all([
    page.waitForResponse(r=>r.url().includes('/paint/assets')&&r.request().method()==='POST'),
    chooser.setFiles({name:'替换.png',mimeType:'image/png',buffer})
  ]);
  assert.ok(response.ok(),response.ok()?'':await response.text());
  await source.locator('.shader-image-preview').waitFor();
  const replaced=await json(route),slot=replaced.paint.textureSets.Latch;
  assert.notEqual(slot.materialGraph.nodes.find(n=>n.id==='source-color').params.asset,slot.layers[0].maps.color);
  assert.deepEqual(replaced.paint.layers,doc.paint.layers);
  const changedPixels=await frame(replaced.revision);
  await stage.focus();await page.keyboard.press('Control+z');
  await source.locator('.shader-image-preview').waitFor({state:'detached'});
  doc=await json(route);
  assert.ok(!doc.paint.textureSets?.Latch);
  const inputs=shader.locator('[data-node=pbr] [data-direction=in][data-linked]');
  assert.deepEqual((await inputs.evaluateAll(nodes=>nodes.map(node=>node.dataset.port))).sort(),['alpha','color','metallic','roughness']);
  // The very first connection edit must target the original slot and only
  // disconnect the requested port. Undo restores the load-only graph.
  const roughness=shader.locator('[data-node=pbr] [data-port=roughness][data-direction=in]');
  await stage.focus();await page.keyboard.press('Home');
  await roughness.click({modifiers:['Alt']});
  await shader.locator('[data-node=pbr] [data-port=roughness]:not([data-linked])').waitFor();
  const disconnected=await json(route);
  assert.deepEqual(disconnected.paint.textureSets.Latch.materialGraph.links.filter(l=>l.from.node==='paint').map(l=>l.to.port).sort(),['alpha','color','metallic']);
  await stage.focus();await page.keyboard.press('Control+z');
  await shader.locator('[data-node=pbr] [data-port=roughness][data-linked]').waitFor();
  doc=await json(route);
  assert.ok(!doc.paint.textureSets?.Latch);
  await stage.focus();await page.keyboard.press('Shift+A');
  await page.getByRole('searchbox',{name:'搜索可添加的节点'}).fill('波纹');
  const saved=page.waitForResponse(r=>r.url().endsWith('/paint/commands')&&r.request().method()==='POST');
  await page.getByRole('menuitem',{name:'波纹纹理',exact:true}).click();
  const result=await saved;assert.ok(result.ok(),result.ok()?'':await result.text());
  const wave=shader.locator('.shader-node[data-type=wave]');await wave.waitFor();
  const updated=await json(route),stack=updated.paint.textureSets.Latch;
  assert.equal(updated.revision,doc.revision+1);
  assert.deepEqual(updated.paint.layers,doc.paint.layers);
  assert.deepEqual(updated.paint.materialGraph,doc.paint.materialGraph);
  assert.deepEqual(Object.keys(stack.layers[0].maps).sort(),['alpha','color','metallic','roughness']);
  assert.deepEqual(stack.materialGraph.links.filter(link=>link.from.node==='paint').map(link=>link.to.port).sort(),Object.keys(stack.layers[0].maps).sort());
  assert.ok(stack.materialGraph.nodes.some(node=>node.type==='wave'));
  const originalPixels=await frame(updated.revision);
  const sample=(pixels,x)=>[...pixels.subarray((128*256+x)*6,(128*256+x)*6+5)];
  assert.notDeepEqual(sample(changedPixels,186).slice(0,3),sample(originalPixels,186).slice(0,3));
  assert.deepEqual(sample(changedPixels,186).slice(3),sample(originalPixels,186).slice(3));
  await stage.focus();await page.keyboard.press('Control+z');
  await wave.waitFor({state:'detached'});
  assert.ok(!(await json(route)).paint.textureSets?.Latch);
  assert.ok(await add.isEnabled());
  await stage.focus();await page.keyboard.press('Control+Shift+z');
  await wave.waitFor();
  assert.deepEqual((await json(route)).paint.textureSets.Latch,stack);
  await page.reload();await selectSlot();await wave.waitFor();
  assert.equal(await inputs.count(),4);
  assert.deepEqual(errors,[]);
  console.log('PASS direct source graph, GLB map links, isolated save, undo/redo and reopen');
  if(process.argv.includes('--glass'))await verifyGlass(page,shader,route,selectSlot,errors);
  await shader.getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('option',{name:'UV 编辑器',exact:true}).click();
  const uv=page.locator('.editor-area[data-editor=uv]:visible').first();
  await uv.getByRole('button',{name:'UV 纹理集',exact:true}).click();
  await page.getByRole('option',{name:'Latch',exact:true}).click();
  await until(()=>uv.getByLabel('UV 画布').evaluate(c=>c.width===64&&c.height===32),'已编辑的材质保持原图画布尺寸');
  assert.match(await uv.innerText(),/原图 64 × 32/);
  assert.deepEqual(errors,[]);
  console.log('PASS rectangular UV canvas after material edits');
}
async function verifyGlass(page,shader,route,selectSlot,errors){
  const stage=shader.locator('.shader-stage'),paint=route+'/paint';
  const frame=async()=>{await stage.focus();await page.keyboard.press('Home');};
  const commit=async action=>{
    const [response]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/paint/commands')&&r.request().method()==='POST'),
      action()
    ]);
    assert.ok(response.ok(),response.ok()?'':await response.text());
    await shader.locator('button.shader-port:enabled').first().waitFor();
  };
  await frame();await page.keyboard.press('Shift+A');
  await page.getByRole('searchbox',{name:'搜索可添加的节点'}).fill('玻璃');
  await commit(()=>page.getByRole('menuitem',{name:'玻璃 BSDF',exact:true}).click());
  const glass=shader.locator('.shader-node[data-type=glass]');
  const ior=glass.getByLabel('玻璃 BSDF 折射率',{exact:true});
  assert.equal(await ior.inputValue(),'1.5');
  assert.equal(await glass.locator('.shader-port[data-direction=in]').count(),4);
  await commit(async()=>{await ior.fill('1.62');await ior.press('Enter');});
  const stack=async()=>(await json(route)).paint.textureSets.Latch.materialGraph;
  const connected=g=>g.links.find(l=>l.to.node==='output').from.node;
  assert.equal(connected(await stack()),'pbr');
  await frame();
  const source=glass.locator('[data-direction=out][data-port=surface]');
  const target=shader.locator('[data-node=output] [data-direction=in][data-port=surface]');
  await commit(async()=>{
    const from=await source.boundingBox(),to=await target.boundingBox();
    await page.mouse.move(from.x+from.width/2,from.y+from.height/2);await page.mouse.down();
    await page.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:8});await page.mouse.up();
  });
  const saved=await json(route),graph=saved.paint.textureSets.Latch.materialGraph;
  assert.equal(connected(graph),graph.nodes.find(n=>n.type==='glass').id);
  assert.ok(graph.nodes.some(n=>n.type==='pbr'));
  const r=await fetch(origin+paint+'/live',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({revision:saved.revision,resolution:256,textureSet:'Latch'})});
  assert.ok(r.ok,r.ok?'':await r.text());
  const pixels=Buffer.from(await r.arrayBuffer());
  assert.deepEqual([...pixels.subarray(0,5)],[255,255,255,0,0]);
  await frame();await page.keyboard.press('Control+z');
  await until(async()=>connected(await stack())==='pbr','undo glass');
  await frame();await page.keyboard.press('Control+Shift+z');
  await until(async()=>connected(await stack())===connected(graph),'redo glass');
  await page.reload();await selectSlot();
  assert.equal(await ior.inputValue(),'1.62');
  assert.deepEqual(await stack(),graph);
  await page.getByRole('button',{name:'材质预览',exact:true}).click();
  const view=page.locator('.editor-viewport[data-state=ready]').first();
  const picture=()=>view.locator('canvas').first().screenshot({style:'.editor-viewport > :not(canvas){visibility:hidden !important}'});
  const before=await picture();
  await frame();
  await glass.locator('.shader-node-title').click();
  await page.getByRole('button',{name:'聚焦所选节点',exact:true}).click();
  await commit(async()=>{await ior.fill('2.4');await ior.press('Enter');});
  const after=await picture();
  assert.ok(!before.equals(after),'changing just glass IOR must change visible material pixels');
  await frame();await page.keyboard.press('Control+z');
  await until(async()=>await ior.inputValue()==='1.62','undo glass IOR');
  await until(async()=>before.equals(await picture()),'restore glass pixels');
  assert.deepEqual(errors,[]);
  console.log('PASS glass socket drag, native tint/roughness, undo, redo and reload');
  if(!process.argv.includes('--glb-smoke'))return;
  const finished=({id})=>until(async()=>{
    const job=await json(route+'/jobs/'+id);
    if(['failed','interrupted','cancelled'].includes(job.status))throw Error(job.error);
    return job.status==='completed'&&job;
  },id);
  const field=async(param,value)=>{
    const input=glass.locator('input[data-param="'+param+'"]');
    assert.ok((await input.boundingBox()).height>0,param+' has a usable control');
    await commit(async()=>{
      await input.fill(String(value));await input.press('Enter');
      const message=await shader.locator('.shader-error').textContent();
      if(message)throw Error(message);
    });
  };
  await frame();
  await field('ior',.8);
  assert.equal((await stack()).nodes.find(n=>n.type==='glass').params.ior,.8);
  await field('ior',1.62);
  await field('anisotropy',-.7);
  await glass.locator('.shader-node-title').click();
  await page.getByRole('button',{name:'聚焦所选节点',exact:true}).click();
  await field('anisotropyRotation',.125);
  await glass.locator('summary').click();
  await field('filmThickness',390);
  await field('filmIor',1.38);
  assert.ok(!before.equals(await picture()),'film changes reflection');
  const {revision}=await json(route);
  const preview=await finished(await json(paint+'/preview',{revision}));
  const delivery=await finished(await json(paint+'/export-glb',{revision,previewId:preview.id,confirmed:true}));
  const bytes=Buffer.from(await (await fetch(origin+delivery.glbUrl)).arrayBuffer());
  const scene=JSON.parse(bytes.toString('utf8',20,20+bytes.readUInt32LE(12)));
  const ext=scene.materials.find(m=>m.name==='Latch').extensions;
  assert.equal(ext.KHR_materials_transmission.transmissionFactor,1);
  assert.equal(ext.KHR_materials_ior.ior,1.62);
  assert.equal(ext.KHR_materials_anisotropy.anisotropyStrength,.7);
  assert.equal(ext.KHR_materials_anisotropy.anisotropyRotation,Math.PI*.75);
  assert.equal(ext.KHR_materials_iridescence.iridescenceIor,1.38);
  assert.equal(ext.KHR_materials_iridescence.iridescenceThicknessMaximum,390);
  assert.ok(scene.extensionsUsed.includes('KHR_materials_transmission')&&scene.extensionsUsed.includes('KHR_materials_ior'));
  assert.ok(!scene.materials.find(m=>m.name==='Shell').extensions?.KHR_materials_transmission);
  console.log('PASS GLB transmission and IOR only on the connected slot');
  if(process.argv.includes('--render-smoke')){
    const camera={projection:'orthographic',eye:[0,0,3],target:[0,0,0],up:[0,1,0],fov:40,orthoHeight:2};
    const settings={width:128,height:128,samples:4,device:'cpu',camera};
    const render=await finished(await json(paint+'/render',{revision,settings}));
    const png=Buffer.from(await (await fetch(origin+render.renderUrl)).arrayBuffer());
    assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[128,128]);
    assert.deepEqual(errors,[]);
    console.log('PASS path traced render with glass and opaque material');
    const mapped=await stack(),wave=mapped.nodes.find(n=>n.type==='wave');
    const math=makeNode('math',20,20,'adjust-index');
    math.params.operation='add';math.params.b=.8;
    mapped.nodes.push(math);
    mapped.links.push({from:{node:wave.id,port:'value'},to:{node:math.id,port:'a'}},
      {from:{node:math.id,port:'value'},to:{node:connected(mapped),port:'ior'}});
    // Exercise a registered PNG through the same scalar socket, without
    // changing the saved material or its PBR channels.
    const imageGraph=structuredClone(mapped);
    const image=makeNode('image',0,0,'index-image');
    image.params.asset=(await json(route)).paint.textureSets.Latch.layers[0].maps.color;
    image.params.colorSpace='linear';
    imageGraph.nodes.push(image);
    imageGraph.links.at(-2).from.node=image.id;
    const draft=await fetch(origin+paint+'/live',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision,resolution:512,textureSet:'Latch',glassIndexPass:true,format:'pbr8',operation:{op:'shader',graph:imageGraph}})});
    assert.ok(draft.ok,draft.ok?'':await draft.text());
    const sample=Buffer.from(await draft.arrayBuffer());
    assert.equal(sample.length,512*512*2);
    const pngIndex=1001**(sample.readUInt16BE(0)/65535)-1;
    assert.ok(pngIndex>.8&&pngIndex<1.8,String(pngIndex));
    console.log('PASS registered PNG index draft',pngIndex);
    const updated=await json(paint+'/commands',{revision,operations:[{op:'textureSet',name:'Latch',edit:{op:'shader',graph:mapped}}]});
    const optical=page.waitForResponse(r=>r.url().endsWith('/paint/live')&&r.request().postDataJSON()?.glassIndexPass,{timeout:45000});
    await page.reload();await selectSlot();
    const result=await optical;assert.ok(result.ok(),result.ok()?'':await result.text());
    const rg=await result.body();
    assert.equal(rg.length,2048*2048*2);
    let min=Infinity,max=0;
    for(let i=0;i<rg.length;i+=202){
      const code=rg.readUInt16BE(i);if(!code)continue;
      const value=1001**(code/65535)-1;
      min=Math.min(min,value);max=Math.max(max,value);
    }
    assert.ok(Math.abs(min-.8)<.001&&Math.abs(max-1.8)<.001,JSON.stringify({min,max}));
    assert.deepEqual(await stack(),mapped);
    const traced=await finished(await json(paint+'/render',{revision:updated.revision,settings}));
    const changed=Buffer.from(await (await fetch(origin+traced.renderUrl)).arrayBuffer());
    assert.ok(!changed.equals(png));
    assert.deepEqual(errors,[]);
    console.log('PASS mapped glass IOR, range',min,max,'and path trace');
  }
}
async function verifyBrowser(doc,route){
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1530,height:960}});
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e);});
  await page.goto(origin+'/paint.html?project='+doc.id);
  await page.locator('[data-area-mode=material]').click();
  await page.locator('.editor-viewport[data-state=ready]').first().waitFor({timeout:90000});
  assert.deepEqual((await json(route+'/paint/render-objects')).materials,['Shell','Latch']);
  const sets=page.locator('.editor-area[data-editor=textureSets] .texture-set-editor').first(),panel=page.locator('[data-editor=properties] .texture-slot-properties').first(),slot=sets.getByRole('button',{name:'Shell',exact:true});
  const viewport=page.locator('.editor-viewport[data-state=ready]').first();
  const slotList=sets.getByRole('group',{name:'纹理集材质槽'});
  await slotList.getByRole('button',{name:'Shell',exact:true}).waitFor();
  assert.equal(await slotList.locator('input,details,canvas,[data-solo]').count(),0);
  assert.equal(await sets.getByText('独显',{exact:true}).count(),0);
  await sets.getByRole('button',{name:'Latch',exact:true}).click();
  await page.locator('[data-editor=layers] .layer-stack-owner').getByText('Latch',{exact:true}).waitFor();
  assert.equal((await json(route)).revision,doc.revision);
  async function written(action){
    const revision=doc.revision;await action();
    doc=await until(async()=>{const snap=await json(route);return snap.revision>revision&&snap;},'写入纹理集');
    await until(()=>slot.isEnabled(),'面板就绪');console.log('已提交',doc.revision);
  }
  async function choose(name){
    await sets.getByRole('button',{name,exact:true}).click();
  }
  async function modify(name,color,roughness,x){
    await choose(name);
    const primary=name==='Shell';
    const layers=page.locator('[data-editor=layers]'),props=page.locator('[data-editor=properties] form.editor-properties');
    await written(()=>layers.getByRole('button',{name:'新建填充层',exact:true}).click());
    await written(()=>props.locator('[data-channel=color] input[type=color]').fill(color));
    if(!(primary?doc.paint:doc.paint.textureSets[name]).layers.at(-1).channels.roughness)await written(()=>props.locator('.property-channel-switch').filter({hasText:'粗糙度'}).click());
    const originalRoughness=(primary?doc.paint:doc.paint.textureSets[name]).layers.at(-1).values.roughness;
    await written(async()=>{
      const input=props.locator('[data-channel=roughness] input[type=number]');
      await input.fill(String(roughness));await input.blur();
    });
    await layers.getByRole('button',{name:'添加蒙版',exact:true}).click();
    await written(()=>page.getByText('添加白色蒙版',{exact:true}).filter({visible:true}).click());
    await panel.locator('[data-mask]').waitFor({state:'visible'});
    assert.equal(await props.isVisible(),true);
    const canvas=panel.getByLabel('纹理集 UV 蒙版');await canvas.scrollIntoViewIfNeeded();
    const box=await canvas.boundingBox();
    await written(async()=>{await page.mouse.move(box.x+x*box.width,box.y+box.height*.4);
      await page.mouse.down();await page.mouse.move(box.x+x*box.width,box.y+box.height*.6,{steps:12});await page.mouse.up();});
    return originalRoughness;
  }
  const channels=async (name,format='legacy')=>{
    const r=await fetch(origin+route+'/paint/live',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
      body:JSON.stringify({revision:doc.revision,resolution:256,textureSet:name,format})});
    assert.equal(r.status,200,r.ok?'':await r.text());return Buffer.from(await r.arrayBuffer());
  };
  const sample=(pixels,x,y)=>Array.from(pixels.subarray((y*256+x)*6,(y*256+x)*6+5));
  await modify('Shell','#d92820',.17,.27);
  const shell=structuredClone(doc.paint.layers),originalPixels=await channels('Shell');
  const latchRoughness=await modify('Latch','#1876eb',.81,.73);
  assert.deepEqual(doc.paint.layers,shell);
  const latch=structuredClone(doc.paint.textureSets.Latch);
  assert.equal(latch.layers[0].name,'源材质贴图');assert.ok(latch.layers[0].maps.color&&latch.layers[0].maps.roughness);
  assert.equal(latch.layers.at(-1).maskStrokes.length,1);
  await choose('Shell');
  await page.locator('[data-editor=layers] .layer-row').first().locator('.layer-select').click();
  assert.equal(await page.locator('[data-editor=properties] [data-channel=color] input[type=color]').inputValue(),'#d92820');
  await choose('Latch');await page.getByRole('button',{name:'选择图层内容 · '+latch.layers.at(-1).name}).click();assert.equal(await page.locator('[data-editor=properties] form.editor-properties [data-channel=roughness] input[type=number]').inputValue(),'0.81');
  assert.deepEqual(await channels('Shell'),originalPixels);
  const bluePixels=await channels('Latch');
  console.log('PIXELS',sample(originalPixels,186,128),sample(originalPixels,69,128),sample(bluePixels,69,128),sample(bluePixels,186,128));
  assert.deepEqual(sample(originalPixels,186,128),[217,40,32,0,43]);
  assert.deepEqual(sample(bluePixels,69,128),[24,118,235,0,207]);
  assert.deepEqual(sample(originalPixels,69,128),[134,134,134,0,166]);
  assert.deepEqual(sample(bluePixels,186,128),[30,154,83,0,133]);
  const extended=await channels('Latch','pbr8');assert.equal(extended[(128*256+248)*15+13],128);
  if(process.argv.includes('--editor-smoke')){
    const baseline=await until(async()=>{const pixels=await capture();return pixels[0]>300&&pixels[1]>300&&pixels;},'两个材质均可见');
    async function expectVisible(red,blue){
      await until(async()=>{
        const pixels=await capture();
        return [red,blue].every((visible,i)=>visible?pixels[i]>baseline[i]*.8:pixels[i]<baseline[i]*.35);
      },'材质视口可见性 '+[red,blue]);
    }
    await sets.getByRole('button',{name:'隐藏 Shell',exact:true}).click();await expectVisible(false,true);
    await choose('Shell');await expectVisible(false,true);
    await sets.getByRole('button',{name:'显示 Shell',exact:true}).click();await expectVisible(true,true);
    assert.equal((await json(route)).revision,doc.revision);
    await choose('Latch');
    await page.reload();await viewport.waitFor();
    await sets.getByRole('button',{name:'Latch',exact:true,pressed:true}).waitFor();
    await page.getByRole('button',{name:'选择图层内容 · '+latch.layers.at(-1).name,exact:true}).click();
    assert.equal(await page.locator('[data-editor=properties] form.editor-properties [data-channel=roughness] input[type=number]').inputValue(),'0.81');
    const stackPanel=page.locator('[data-editor=layers]');
    assert.equal(await panel.getByRole('button',{name:'新建填充层'}).count(),0);
    await stackPanel.getByRole('button',{name:'绘制蒙版 · '+latch.layers.at(-1).name,exact:true}).click();
    await panel.getByRole('button',{name:'视口画蒙版'}).click();
    assert.equal(await panel.getByRole('button',{name:'视口画蒙版'}).getAttribute('aria-pressed'),'true');
    const [,,,blueCenter]=await capture(),bounds=await viewport.boundingBox();
    await written(()=>page.mouse.click(bounds.x+blueCenter[0],bounds.y+blueCenter[1]));
    assert.equal(doc.paint.textureSets.Latch.layers.at(-1).maskStrokes.length,2);
    await written(()=>stackPanel.getByRole('button',{name:'新建填充层'}).click());
    const added=doc.paint.textureSets.Latch.layers.at(-1);
    if(!added.channels.roughness)await written(()=>page.locator('[data-editor=properties] form.editor-properties').locator('.property-channel-switch').filter({hasText:'粗糙度'}).click());
    const row=stackPanel.locator('[data-layer-id="'+added.id+'"].layer-row');
    const mix=row.getByRole('button',{name:added.name+' · 颜色混合模式',exact:true});
    await mix.click();
    await written(()=>page.getByRole('option',{name:'正片叠底',exact:true}).click());
    assert.equal(doc.paint.textureSets.Latch.layers.at(-1).blend,'multiply');
    const opacity=row.getByRole('slider',{name:added.name+' · 不透明度',exact:true});
    await written(()=>opacity.fill('65'));
    assert.equal(doc.paint.textureSets.Latch.layers.at(-1).opacity,.65);
    await stackPanel.getByRole('button',{name:'图层栈通道',exact:true}).click();
    await page.getByRole('option',{name:'粗糙度',exact:true}).click();
    await row.getByRole('button',{name:added.name+' · 粗糙度混合模式',exact:true}).click();
    await written(()=>page.getByRole('option',{name:'滤色',exact:true}).click());
    await written(()=>row.getByRole('slider',{name:added.name+' · 粗糙度不透明度',exact:true}).fill('45'));
    const updated=doc.paint.textureSets.Latch.layers.at(-1);
    assert.equal(updated.channelBlend.roughness,'screen');
    assert.equal(updated.channelOpacity.roughness,.45);
    assert.equal(updated.blend,'multiply');
    assert.equal(updated.opacity,.65);
    await stackPanel.getByRole('button',{name:'添加蒙版',exact:true}).click();
    await written(()=>page.getByText('添加黑色蒙版',{exact:true}).filter({visible:true}).click());
    const top=doc.paint.textureSets.Latch.layers.at(-1);assert.equal(top.maskBase,0);
    await written(()=>row.getByRole('button',{name:'隐藏 '+top.name,exact:true}).click());
    assert.equal(doc.paint.textureSets.Latch.layers.at(-1).visible,false);
    const label=row.locator('.layer-select'),rename=row.locator('.layer-inline-name');
    await label.click();
    await page.keyboard.press('F2');
    assert.equal(await rename.inputValue(),top.name);
    await rename.fill('取消改名');
    await rename.press('Escape');
    assert.equal(await label.evaluate(el=>document.activeElement===el),true);
    assert.equal((await json(route)).revision,doc.revision);
    await page.keyboard.press('F2');
    await rename.fill('副槽重命名');
    await written(()=>rename.press('Enter'));
    assert.equal(doc.paint.textureSets.Latch.layers.at(-1).name,'副槽重命名');
    await label.click({button:'right'});
    await written(()=>page.getByRole('menuitem',{name:'删除图层',exact:true}).click());
    assert.equal(doc.paint.textureSets.Latch.layers.at(-1).id,latch.layers.at(-1).id);
    assert.deepEqual(doc.paint.layers,shell);
    assert.deepEqual(errors,[]);console.log('PASS 纹理集纯列表、逐槽显隐、材质属性、蒙版和重开');return;
  }
  // Let the normal viewport finish drawing both actual PBR textures. Count colored
  // pixels in its rendered image, independent of material IDs or DOM status flags.
  async function capture(){
    await viewport.screenshot({path:path.join(data,'both-slots.png')});
    return JSON.parse(execFileSync(pythonExecutable(),['-c',`from PIL import Image
import numpy as np,sys,json
a=np.asarray(Image.open(sys.argv[1]).convert('RGB')).astype(int)
r,g,b=a.transpose(2,0,1)
red=(r>g+30)&(r>b+30); blue=(b>r+30)&(b>g+15)
points=[list(map(float,[np.where(mask)[1].mean(),np.where(mask)[0].mean()])) for mask in (red,blue) if mask.any()]
print(json.dumps([int(red.sum()),int(blue.sum()),*points]))`,path.join(data,'both-slots.png')],{encoding:'utf8'}));
  }
  await until(async()=>{const [red,blue]=await capture();return red>300&&blue>300;},'视口同时显示两种材质');
  console.log('VIEWPORT',await capture());
  async function travel(key){await written(async()=>{await viewport.click({position:{x:8,y:8}});await page.keyboard.press((process.platform==='darwin'?'Meta':'Control')+key);});}
  const surfaceButton=panel.getByRole('button',{name:'视口画蒙版',exact:true});
  await page.getByRole('button',{name:'绘制蒙版 · '+latch.layers.at(-1).name,exact:true}).click();
  await surfaceButton.click();
  assert.equal(await surfaceButton.getAttribute('aria-pressed'),'true');
  const [,,redCenter,blueCenter]=await capture(),vbox=await viewport.boundingBox();
  await page.mouse.click(vbox.x+redCenter[0],vbox.y+redCenter[1]);
  await panel.getByRole('status').filter({hasText:'请在「Latch」的可见表面绘制'}).waitFor();
  assert.equal((await json(route)).revision,doc.revision);
  await written(()=>page.mouse.click(vbox.x+blueCenter[0],vbox.y+blueCenter[1]));
  assert.deepEqual(doc.paint.layers,shell);assert.equal(doc.paint.textureSets.Latch.layers.at(-1).maskStrokes.length,2);
  const stamp=doc.paint.textureSets.Latch.layers.at(-1).maskStrokes.at(-1).stamps[0];
  const marked=sample(await channels('Latch'),Math.floor(stamp[0]*256),Math.floor(stamp[1]*256));
  assert.equal(marked[4],133);
  await surfaceButton.click();
  await travel('+z');assert.deepEqual(doc.paint.textureSets.Latch,latch);
  console.log('PASS 视口跨槽物体拒绝落笔，当前槽落笔及撤销');
  await travel('+z');assert.deepEqual(doc.paint.layers,shell);
  assert.equal(doc.paint.textureSets.Latch.layers.at(-1).maskStrokes?.length??0,0);
  assert.equal(doc.paint.textureSets.Latch.layers.at(-1).maskEnabled,true);
  assert.deepEqual(sample(await channels('Latch'),186,128),[24,118,235,0,207]);
  // Adding the white mask is its own edit, between roughness and the UV stroke.
  await travel('+z');assert.ok(!doc.paint.textureSets.Latch.layers.at(-1).maskEnabled);
  assert.equal(doc.paint.textureSets.Latch.layers.at(-1).values.roughness,.81);
  await travel('+z');assert.equal(doc.paint.textureSets.Latch.layers.at(-1).values.roughness,latchRoughness);
  assert.deepEqual(await channels('Shell'),originalPixels);
  await travel('+Shift+z');assert.equal(doc.paint.textureSets.Latch.layers.at(-1).values.roughness,.81);
  assert.ok(!doc.paint.textureSets.Latch.layers.at(-1).maskEnabled);
  await travel('+Shift+z');assert.equal(doc.paint.textureSets.Latch.layers.at(-1).maskEnabled,true);
  assert.equal(doc.paint.textureSets.Latch.layers.at(-1).maskStrokes?.length??0,0);
  await travel('+Shift+z');assert.deepEqual(doc.paint.textureSets.Latch,latch);
  assert.deepEqual(await channels('Latch'),bluePixels);
  await page.reload();await viewport.waitFor();await until(async()=>{const [red,blue]=await capture();return red>300&&blue>300;},'重开视口');
  doc=await json(route);assert.deepEqual(doc.paint.layers,shell);assert.deepEqual(doc.paint.textureSets.Latch,latch);
  const backup=await json(route+'/paint/backup',{requestId:'two-sets',revision:doc.revision});
  const done=await until(async()=>{const j=await json(route+'/jobs/'+backup.id);if(j.status==='failed')throw Error(j.error);return j.status==='completed'&&j;},'工程包');
  const bytes=Buffer.from(await (await fetch(new URL(done.archiveUrl,origin))).arrayBuffer());await fs.writeFile(path.join(data,'dual-panels.zip'),bytes);
  async function restore(bytes){const r=await fetch(origin+'/api/projects/paint-import',{method:'POST',headers:{Origin:origin,'Content-Type':'application/zip'},body:bytes});
    const saved=await r.json();assert.equal(r.status,201,JSON.stringify(saved).slice(0,180));return saved;}
  const copy=await restore(bytes);assert.deepEqual(copy.paint.textureSets.Latch,latch);assert.deepEqual(copy.paint.layers,shell);
  const jobFolder=id=>path.join(data,'projects',doc.id,'jobs',id);
  async function finished(type){
    return until(async()=>{
      const job=(await json(route+'/jobs')).find(j=>j.type===type&&j.revision===doc.revision);
      if(job&&['failed','interrupted','cancelled'].includes(job.status))throw Error(type+' '+job.error);
      return job?.status==='completed'&&job;
    },type);
  }
  await page.getByText('文件',{exact:true}).first().click();await page.locator('#open-delivery').click();
  await page.locator('#delivery-preview-button').click();const preview=await finished('paint-preview');
  await page.getByRole('button',{name:'查看纹理集',exact:true}).click();
  await page.getByRole('option',{name:'Latch',exact:true}).click();
  const secondary=preview.textureSetBakes.Latch,channelsView=page.locator('#delivery-channels a');
  await until(async()=>((await channelsView.first().getAttribute('href'))??'').includes(secondary.directory),'查看第二套 4K');
  assert.equal(await channelsView.count(),8);
  for(const href of await channelsView.evaluateAll(links=>links.map(link=>link.href))){
    const response=await fetch(href);assert.equal(response.status,200);await response.body.cancel();
  }
  await page.locator('#export-glb').click();const glb=await finished('paint-glb-export');
  const quality=JSON.parse(execFileSync(pythonExecutable(),['-c',`import io,json,sys
from pathlib import Path
from PIL import Image
from tests.glb_fixtures import read_glb
root,slot,out=sys.argv[1:]
scene,data=read_glb(Path(out).read_bytes())
def embedded(key):
 view=scene['bufferViews'][scene['images'][scene['textures'][key['index']]['source']]['bufferView']]
 start=view.get('byteOffset',0)
 return Image.open(io.BytesIO(data[start:start+view['byteLength']]))
results={}
for material in scene['materials']:
 name=material['name']; source=Path(root) if name=='Shell' else Path(root)/slot
 pbr=material['pbrMetallicRoughness']
 color=embedded(pbr['baseColorTexture']).convert('RGBA')
 metalrough=embedded(pbr['metallicRoughnessTexture'])
 raw=[Image.open(source/('f_16xl_'+c+'.png')) for c in ('BaseColor','metallic','roughness','alpha')]
 assert all(image.size==(4096,4096) for image in [color,metalrough,*raw])
 samples=[]
 for x in (69,186,248):
  point=(x*16+8,2056)
  rgb=raw[0].convert('RGB').getpixel(point)
  metal,rough,alpha=[image.getpixel(point) for image in raw[1:]]
  assert color.getpixel(point)==(*rgb,alpha),(name,point,color.getpixel(point),rgb,alpha)
  assert metalrough.getpixel(point)[1:]==(rough,metal)
  samples.append([*rgb,metal,rough,alpha])
 results[name]=samples
print(json.dumps(results))`,path.join(jobFolder(preview.id),'paint'),secondary.directory,path.join(jobFolder(glb.id),'model.glb')],{encoding:'utf8'}));
  for(const [name,pixels] of [['Shell',originalPixels],['Latch',bluePixels]]){
    for(const [index,x] of [69,186].entries())assert.deepEqual(quality[name][index].slice(0,5),sample(pixels,x,128));
  }
  assert.equal(quality.Latch[2][5],128);console.log('PASS 实际 4K 和 GLB 双槽材质、原 UV、透明度',quality);
  const camera={projection:'orthographic',eye:[0,0,3],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:1.55};
  await json(route+'/paint/render',{revision:doc.revision,requestId:'two-slot-render',settings:{width:384,height:256,samples:6,transparent:true,camera}});
  const frame=await finished('paint-render');
  assert.equal(frame.render.textureSets.Latch.roughness,secondary.report.files['f_16xl_roughness.png']);
  const counts=JSON.parse(execFileSync(pythonExecutable(),['-c',`from PIL import Image
import sys,json,numpy as np
im=np.asarray(Image.open(sys.argv[1]).convert('RGBA')).astype(int)
assert im.shape==(256,384,4)
r,g,b,a=im.transpose(2,0,1); red=(r>g+30)&(r>b+30)&(a>200); blue=(b>r+30)&(b>g+15)&(a>200)
print(json.dumps([int(red[:,:192].sum()),int(blue[:,192:].sum()),int(red[:,192:].sum()),int(blue[:,:192].sum())]))`,path.join(jobFolder(frame.id),'path-tracing','render.png')],{encoding:'utf8'}));
  assert.ok(counts[0]>300&&counts[1]>300&&counts[2]<counts[0]/10&&counts[3]<counts[1]/10,JSON.stringify(counts));
  console.log('PASS 正式出图左右两个面板分别显示涂装颜色',counts);
  await page.getByRole('button',{name:'贴图输出预设',exact:true}).click();
  await page.getByRole('option',{name:'Unreal · ORM',exact:true}).click();
  await page.locator('#export-textures').click();
  const bundle=await finished('paint-texture-export');
  const zip=path.join(jobFolder(bundle.id),'textures','project.zip'),damaged=path.join(data,'tampered.zip');
  const packaged=JSON.parse(execFileSync(pythonExecutable(),['-c',`import io,json,sys
from zipfile import ZipFile,ZIP_DEFLATED
from PIL import Image
with ZipFile(sys.argv[1]) as z, ZipFile(sys.argv[2],'w',ZIP_DEFLATED) as altered:
 report=json.loads(z.read('project-report.json'))
 outputs={}; member=None
 for name,stack in [('Shell',report),('Latch',report['textureSets']['Latch'])]:
  prefix=stack.get('directory','')
  p=prefix+'/' if prefix else ''
  assert len(stack['bake']['files'])==8 and len(stack['textureOutput']['files'])==5
  key=p+'presets/unreal-orm/'
  base=Image.open(io.BytesIO(z.read(key+'BaseColor.png')))
  orm=Image.open(io.BytesIO(z.read(key+'ORM.png')))
  outputs[name]=[]
  for x in (69,186,248):
   point=(x*16+8,2056); r,g,b,a=base.getpixel(point); _,rough,metal=orm.getpixel(point)
   outputs[name].append([r,g,b,metal,rough,a])
  if name=='Latch': member=key+'ORM.png'
 for entry in z.infolist():
  content=z.read(entry)
  altered.writestr(entry,content+b'x' if entry.filename==member else content)
print(json.dumps(outputs))`,zip,damaged],{encoding:'utf8'}));
  assert.deepEqual(packaged,quality);
  const packedCopy=await restore(await fs.readFile(zip));assert.deepEqual(packedCopy.paint.textureSets.Latch,latch);
  const invalid=await fetch(origin+'/api/projects/paint-import',{method:'POST',headers:{Origin:origin,'Content-Type':'application/zip'},body:await fs.readFile(damaged)});
  assert.equal(invalid.status,400);assert.match((await invalid.json()).error,/指纹/);
  console.log('PASS 两个槽的 4K ORM、颜色和透明度与 GLB 一致，完整包可重开，损坏副槽被拒绝');
  await json(route+'/paint/export',{revision:doc.revision,requestId:'native-two-slot',previewId:preview.id,confirmed:true,
    texturePreset:'unity-hdrp',settings:{width:384,height:256,samples:3,transparent:true,camera}});
  const delivery=await finished('paint-export');
  const packageFile=path.join(data,'two-slot-delivery.zip');
  await fs.writeFile(packageFile,Buffer.from(await (await fetch(new URL(delivery.packageUrl,origin))).arrayBuffer()));
  const nativeCheck=JSON.parse(execFileSync(pythonExecutable(),['-c',`from zipfile import ZipFile
from PIL import Image
from pathlib import Path
import hashlib,json,io,sys
with ZipFile(sys.argv[1]) as z:
 assert z.read('model.glb')==Path(sys.argv[2]).read_bytes()
 material=json.loads(z.read('materials.json'))
 report=json.loads(z.read('project-report.json'))
 slots=report['textureSets']['Latch']
 info=material['textureSets']['Latch']['channels']['roughness']
 assert hashlib.sha256(z.read(info['file'])).hexdigest()==info['sha256']
 mask=Image.open(io.BytesIO(z.read(slots['directory']+'/presets/unity-hdrp/MaskMap.png')))
 rendered=Image.open(io.BytesIO(z.read('render.png')))
 assert mask.size==(4096,4096) and rendered.size==(384,256)
 print(json.dumps([mask.getpixel((x*16+8,2056)) for x in (69,186,248)]))`,packageFile,path.join(jobFolder(glb.id),'model.glb')],{encoding:'utf8'}));
  for(const [i,[,,,metal,rough]] of quality.Latch.entries())assert.deepEqual(nativeCheck[i],[metal,255,0,255-rough]);
  const nativeCopy=await restore(await fs.readFile(packageFile));assert.deepEqual(nativeCopy.paint.textureSets.Latch,latch);
  console.log('PASS 原生交付包保留副槽的材质清单、HDRP 通道、成片与可继续编辑的工程');
  // The two panels overlap in UV space. Only the Latch reads this banner.
  const image=(action,fields)=>({op:'image',action,documentId:'banner',...fields});
  const ink=color=>image('stroke',{layerId:'label',target:'pixels',stroke:{rect:[0,0,1,1],uv:true,color,opacity:1,erase:false}});
  doc=await json(route+'/paint/commands',{revision:doc.revision,operations:[
    image('create',{patch:{width:2048,height:512,name:'机身标记'}}),
    image('addLayer',{layerId:'label',kind:'pixel'}),ink('#60b050')]});
  await page.reload();await viewport.waitFor();
  await choose('Latch');
  // The selected mask survives a reload. Map sources belong to the layer content.
  await page.getByRole('button',{name:'选择图层内容 · '+latch.layers.at(-1).name,exact:true}).click();
  const mapForm=page.locator('[data-editor=properties] form.editor-properties');
  for(const channel of ['color','roughness']){
    await written(async()=>{
      await mapForm.locator('[data-channel='+channel+'] .property-map-picker button.custom-select-button').click();
      await page.getByRole('option',{name:'图像文档 · 机身标记',exact:true}).click();
    });
    assert.equal(doc.paint.textureSets.Latch.layers.at(-1).documentMaps[channel],'banner');
  }
  // Wait for the actual viewport upload before requesting independent comparison frames.
  async function viewportBand(band){
    return until(async()=>{
      const bytes=await viewport.screenshot();
      const count=Number(execFileSync(pythonExecutable(),['-c',`from PIL import Image
import io,sys,numpy as np
r,g,b=np.asarray(Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGB')).astype(int).transpose(2,0,1)
test=(g>r+20)&(g>b+20) if sys.argv[1]=='green' else (b>g+25)&(r>g+12)
print(test.sum())`,band],{input:bytes,encoding:'utf8'}));
      return count>15000;
    },'视口横幅 '+band);
  }
  // Material notifications keep an event stream open even after rendering.
  const detailReady=()=>page.getByRole('status',{name:'实时材质 · r'+doc.revision,exact:true})
    .filter({hasText:'4096 × 4096'}).first().waitFor({state:'visible',timeout:60000});
  await viewportBand('green');await detailReady();
  const shelf=page.locator('.editor-area[data-editor=library]').first();
  await shelf.getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('option',{name:'图像图层',exact:true}).click();
  const imageLayers=page.locator('.editor-area[data-editor=imageLayers]').first();
  const row=imageLayers.locator('[data-image-layer-id=label] .document-layer-select');
  if(!await row.count()){
    await imageLayers.locator('.area-header-tools select').first().selectOption('banner',{force:true});
  }
  await row.click();
  const properties=page.locator('.editor-area[data-editor=properties]:visible').first();
  await properties.getByRole('button',{name:'编辑器类型',exact:true}).click();
  await page.getByRole('option',{name:'UV 编辑器',exact:true}).click();
  const uv=page.locator('.editor-area[data-editor=uv]:visible').first();
  await uv.getByRole('button',{name:'UV 纹理集',exact:true}).click();
  await page.getByRole('option',{name:'Latch',exact:true}).click();
  const uvPixel=()=>uv.getByLabel('UV 画布').evaluate(c=>Array.from(c.getContext('2d')
    .getImageData(Math.floor(c.width*.27),Math.floor(c.height*.5),1,1).data).slice(0,3));
  await until(async()=>String(await uvPixel())==='96,176,80','UV 副槽横幅原色');
  await viewportBand('green');await detailReady();
  const baseline=path.join(data,'banner-before.png');await viewport.screenshot({path:baseline});
  const changedPixels=async()=>Number(execFileSync(pythonExecutable(),['-c',`from PIL import Image
import sys,io,numpy as np
a=np.asarray(Image.open(sys.argv[1]).convert('RGB')).astype(int)
b=np.asarray(Image.open(io.BytesIO(sys.stdin.buffer.read())).convert('RGB')).astype(int)
print(np.count_nonzero(np.abs(a-b).max(axis=2)>8))`,baseline],{input:await viewport.screenshot(),encoding:'utf8'}));
  const targetSlots=[];
  function trackDraft(req){
    if(req.method()!=='POST'||!req.url().endsWith('/paint/live'))return;
    const body=req.postDataJSON();
    if(body.operation?.documentId==='banner')targetSlots.push(body.textureSet);
  }
  page.on('request',trackDraft);
  const opacity=imageLayers.locator('input[aria-label="不透明度"]').locator('..'),box=await opacity.boundingBox();
  const x=box.x+box.width*.75,y=box.y+box.height*.5;
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-115,y,{steps:5});
  await until(async()=>String(await uvPixel())!=='96,176,80','UV 显示未松手的透明度');
  await until(async()=>await changedPixels()>15000,'三维显示未松手的透明度');
  assert.equal((await json(route)).revision,doc.revision);
  assert.deepEqual([...new Set(targetSlots)],['Latch']);
  await page.keyboard.press('Escape');await page.mouse.up();
  await until(async()=>String(await uvPixel())==='96,176,80','取消后 UV 恢复原色');
  await until(async()=>await changedPixels()<100,'取消后三维恢复同机位像素');
  assert.equal((await json(route)).revision,doc.revision);
  page.off('request',trackDraft);
  const green=await channels('Latch');
  const update=ink('#8030d0');
  const draft=await fetch(origin+route+'/paint/live',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
    body:JSON.stringify({textureSet:'Latch',revision:doc.revision,resolution:256,operation:update})});
  assert.equal(draft.status,200);
  const purple=Buffer.from(await draft.arrayBuffer());
  assert.notDeepEqual(sample(green,69,128).slice(0,3),sample(purple,69,128).slice(0,3));
  assert.notEqual(sample(green,69,128)[4],sample(purple,69,128)[4]);
  doc=await json(route+'/paint/commands',{revision:doc.revision,operations:[update]});
  assert.deepEqual(await channels('Latch'),purple);
  assert.deepEqual(await channels('Shell'),originalPixels);
  doc=await json(route+'/paint/undo',{revision:doc.revision});
  assert.deepEqual(await channels('Latch'),green);
  doc=await json(route+'/paint/redo',{revision:doc.revision});
  await page.reload();await viewport.waitFor();await viewportBand('purple');
  await detailReady();
  assert.deepEqual(await channels('Latch'),purple);
  console.log('PASS 同一横幅驱动副槽颜色和粗糙度，草稿与提交逐字节一致，撤销、重做、重开保留主槽');
  if(process.argv[2]){
    const old=await restore(await fs.readFile(process.argv[2]));
    assert.equal(old.paint.textureSets,undefined);await page.goto(origin+'/paint.html?project='+old.id);
    await viewport.waitFor();const original=structuredClone(old.paint.layers);
    const oldRoute='/api/projects/'+old.id+'/paint';
    async function oldPixels(revision,textureSet){
      const r=await fetch(origin+oldRoute+'/live',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},
        body:JSON.stringify({revision,textureSet,resolution:256})});
      assert.equal(r.status,200);return Buffer.from(await r.arrayBuffer());
    }
    const legacy=await oldPixels(old.revision);
    assert.deepEqual(await oldPixels(old.revision,old.source.material),legacy);
    await page.locator('[data-area-mode=material]').click();
    await page.locator('[data-editor=layers]').getByRole('button',{name:'新建填充层',exact:true}).click();
    await until(async()=>(await json('/api/projects/'+old.id)).revision===old.revision+1,'旧工程写入');
    const undone=await json(oldRoute+'/undo',{revision:old.revision+1});
    assert.deepEqual(undone.paint.layers,original);assert.deepEqual(await oldPixels(undone.revision),legacy);
    console.log('PASS 旧单槽工程编辑与撤销，原有像素逐字节一致');

  }
  assert.deepEqual(errors,[]);
  console.log('PASS independent slots, viewport, masks, history and archive reopen');
}
try{
  await until(()=>fetch(origin+'/api/health').then(r=>r.ok,()=>false),'服务');
  if(process.argv.includes('--pager')){
    browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
    const page=await browser.newPage({viewport:{width:1350,height:860}});
    const {verifyPager,verifyResidentColor}=await import('./texture-pager-integration.mjs');
    await verifyPager(page,origin);
    const res=await fetch(origin+'/api/projects/gltf-import?name=Color%20detail',{method:'POST',headers:{Origin:origin},body:panels()});
    assert.equal(res.status,201);
    await verifyResidentColor(page,origin,(await res.json()).id);
  }else if(process.argv.includes('--slot-cli')){
    const {verifySlotCli}=await import('./slot-cli-check.mjs');
    await verifySlotCli({origin,data,panels:panels(),json,stop:()=>stopFixture(server)});
  }else{
    const r=await fetch(origin+'/api/projects/gltf-import?name=Twin%20Panels',{method:'POST',headers:{Origin:origin},body:panels(hiddenRenderSmoke||hiddenBakeSmoke,process.argv.includes('--source-shader'))});
    const doc=await r.json();assert.equal(r.status,201,JSON.stringify(doc));const route='/api/projects/'+doc.id;
    await (process.argv.includes('--source-shader')?verifySourceShader:hiddenRenderSmoke?verifyHiddenRender:hiddenBakeSmoke?verifyHiddenBake:commandsOnly?verifyTextureCommands:verifyBrowser)(doc,route);
  }
}finally{
  await browser?.close();
  await stopFixture(server);
}
