// Run after building the native and WASM kernels. Always edit an isolated copy.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {unpack} from '../mesh-glb.mjs';
import {arachneCliPath} from '../paint-tools.mjs';
import {makeNode,defaultMaterialGraph} from '../public/material-graph.mjs';
import sharp from 'sharp';
import {createTestRun} from './test-run-directory.mjs';

await using store=await createTestRun('nodes-m01-');
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const {port}=socket.address(),base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{
  stdio:['pipe','inherit','inherit'],env:{...process.env,ARACHNE_SERVICE_STDIN:'1',
    ARACHNE_DATA_DIR:store.path,ARACHNE_ALLOW_EXTERNAL_DATA:'1'}
});
const stopped=once(server,'close');
async function until(check){
  for(let i=0;i<600;i++){
    const result=await check();if(result)return result;
    await delay(200);
  }
  throw Error('M-01 表面操作超时');
}
const cli=async(...args)=>JSON.parse((await promisify(execFile)(arachneCliPath(),
  [...args,'--data-dir',store.path,'--json'])).stdout);
let browser;
try{
  await until(()=>fetch(base+'/api/health').then(r=>r.ok,()=>false));
  const {project}=await cli('project','open',path.resolve('../../examples/m01/M-01.arcd'));
  const url=base+'/api/projects/'+project;
  const read=async(id=project)=>(await fetch(base+'/api/projects/'+id)).json();
  async function send(route,body){
    const response=await fetch(url+'/paint/'+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},
      body:JSON.stringify({revision:(await read()).revision,...body})});
    if(!response.ok)throw Error(await response.text());
    return response.json();
  }
  const out=process.env.ARACHNE_NODE_PROOFS||store.path;
  await fs.mkdir(out,{recursive:true});
  const graph=defaultMaterialGraph(),slot=(await read()).source.material;
  const add=(type,x,y,params={})=>{
    const n=makeNode(type,x,y,type);Object.assign(n.params,params);graph.nodes.push(n);
  };
  const connect=(from,a,to,b)=>{
    graph.links=graph.links.filter(l=>l.to.node!==to||l.to.port!==b);
    graph.links.push({from:{node:from,port:a},to:{node:to,port:b}});
  };
  const p=graph.nodes.find(n=>n.type==='pbr');
  Object.assign(p,makeNode('principled',590,50,p.id));
  Object.assign(p.params,{coat:.45,coatRoughness:.17,sheen:.12,sheenRoughness:.4});
  graph.nodes.find(n=>n.type==='output').x=910;
  add('voronoi',-270,370,{scale:32});
  add('mapRange',32,380,{toMin:.14,toMax:.56});
  add('bump',316,410,{strength:.001});
  add('curves',320,58,{mid:.55});
  connect('voronoi','value','mapRange','value');connect('mapRange','value','pbr','roughness');
  connect('voronoi','value','bump','height');connect('paint','normal','bump','normal');
  connect('bump','normal','pbr','normal');connect('paint','color','curves','color');connect('curves','color','pbr','color');
  await send('commands',{operations:[{op:'shader',graph}]});
  console.log('M-01',slot,(await read()).revision);
  const live=async resolution=>{
    const r=await fetch(url+'/paint/live',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({revision:(await read()).revision,resolution,format:'pbr8'})});
    if(!r.ok)throw Error(await r.text());
    return Buffer.from(await r.arrayBuffer());
  };
  if(!process.env.ARACHNE_UI_ONLY){
    const bytes=await live(4096);
    assert.equal(bytes.length,4096*4096*15);
    console.log('Live ready',bytes.length);
    const glb=path.join(store.path,'material.glb');
    await cli('export','glb','--project',project,'--size','4096','--output',glb);
    const {doc,bin}=unpack(await fs.readFile(glb));
    const material=doc.materials.find(m=>m.name===slot);
    console.log('GLB',JSON.stringify(material));
    assert.equal(material.extensions.KHR_materials_clearcoat.clearcoatFactor,.45);
    assert.equal(material.extensions.KHR_materials_sheen.sheenRoughnessFactor,.4);
    const pbr=material.pbrMetallicRoughness;
    for(const [name,map,offset,col,n] of [['metallic',pbr.metallicRoughnessTexture,3,2,1],['roughness',pbr.metallicRoughnessTexture,4,1,1],['base',pbr.baseColorTexture,0,0,3],['normal',material.normalTexture,6,0,3]]){
      const view=doc.bufferViews[doc.images[doc.textures[map.index].source].bufferView],start=view.byteOffset||0;
      const image=bin.subarray(start,start+view.byteLength);
      const {data,info}=await sharp(image).raw().toBuffer({resolveWithObject:true});
      let max=0,diff=0,samples=0;
      assert.equal(info.width,4096);
      for(let j=0;j<4096*4096;j++){

        for(let k=0;k<n;k++){
          const delta=Math.abs(bytes[j*15+offset+k]-data[j*info.channels+col+k]);
          max=Math.max(max,delta);diff+=delta;samples++;
        }
      }
      console.log(name,{samples,max,mean:diff/samples});
      assert.equal(samples,4096*4096*n);assert.equal(max,0,name);
      await fs.writeFile(path.join(out,name+'.png'),image);
    }
    if(!process.env.ARACHNE_NO_RENDER){
      console.log('Trace start');
      const output=path.join(store.path,'trace.png');
      const jobs=path.join(store.path,'projects',project,'jobs');
      const previous=new Set(await fs.readdir(jobs));
      await cli('render','start','--project',project,...(process.env.ARACHNE_PROOF_OIDN?['--width','960','--height','720','--samples','16','--oidn']:['--width','640','--height','480','--samples','8']),'--use-project-camera','--output',output);
      const fresh=(await fs.readdir(jobs)).filter(name=>!previous.has(name));
      assert.equal(fresh.length,1);
      const frozen=path.join(jobs,fresh[0],'paint');
      for(const [suffix,offset,n] of [['BaseColor',0,3],['metallic',3,1],['roughness',4,1],['normal',6,3]]){
        const file=(await fs.readdir(frozen)).find(name=>name.endsWith('_'+suffix+'.png'));
        assert.ok(file,suffix);
        const {data,info}=await sharp(path.join(frozen,file)).raw().toBuffer({resolveWithObject:true});
        let max=0;
        assert.equal(info.width,4096);
        for(let j=0;j<4096*4096;j++)for(let k=0;k<n;k++)
          max=Math.max(max,Math.abs(bytes[j*15+offset+k]-data[j*info.channels+k]));
        console.log('Path trace input',file,max);assert.equal(max,0);
      }
      await fs.copyFile(output,path.join(out,'M01-trace.png'));
      console.log('Trace done');
    }
  }
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1560,height:1040}});
  page.setDefaultTimeout(22000);
  const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.log('browser',e.message);});
  await page.goto(base+'/paint.html?project='+project);
  await page.locator('[data-area-mode=modeling]').click();
  const editor=page.locator('.editor-area[data-editor=shader]').first(),stage=editor.locator('.shader-stage');
  await stage.waitFor();await stage.focus();await page.keyboard.press('Home');
  await page.locator('.editor-viewport[data-state=ready]:visible').first().waitFor();
  await delay(1200);
  await page.screenshot({path:path.join(out,'M01-ui.png')});
  const draft=page.waitForResponse(r=>r.url().endsWith('/paint/live')&&r.request().postData()?.includes('"op":"shader"'));
  await stage.locator('[data-node=voronoi] .shader-node-title').click({modifiers:['Control','Shift']});
  const response=await draft;
  console.log('Interactive draft',response.status(),response.request().postDataJSON().resolution);
  assert.ok(response.ok());await response.finished();await delay(500);
  assert.equal(await page.locator('[aria-label=节点上下文菜单]:visible').count(),0);
  await page.screenshot({path:path.join(out,'M01-preview.png')});
  await page.keyboard.press('Escape');
  await stage.focus();await page.keyboard.press('Control+Space');
  await delay(400);await stage.focus();await page.keyboard.press('Home');await delay(250);
  const title=id=>stage.locator('[data-node="'+id+'"] .shader-node-title');
  const before=(await read()).revision;
  await title('voronoi').click({modifiers:['Control','Shift']});
  await stage.locator('.shader-preview-exit').waitFor();
  await delay(450);
  // Esc belongs to the active transform before the background preview.
  // Releasing the mouse after cancellation must not write the moved graph.
  const node=title('voronoi'),start=await node.boundingBox();
  const xy=async()=>{const {x,y}=await node.boundingBox();return [x,y];};
  for(const cancel of ['Escape','right']){
    await page.mouse.move(start.x+start.width/2,start.y+start.height/2);
    await page.mouse.down();
    await page.mouse.move(start.x+start.width/2+48,start.y+start.height/2-16,{steps:4});
    assert.notDeepEqual(await xy(),[start.x,start.y]);
    if(cancel==='Escape')await page.keyboard.press('Escape');
    else {await page.mouse.down({button:'right'});await page.mouse.up({button:'right'});}
    await page.mouse.up();
    assert.deepEqual(await xy(),[start.x,start.y],cancel+' must cancel the node drag');
    assert.ok(await stage.locator('.shader-preview-exit').isVisible());
  }
  await page.keyboard.press('Escape');
  await stage.locator('.shader-preview-exit').waitFor({state:'hidden'});
  assert.equal((await read()).revision,before);
  await title('voronoi').click();await title('mapRange').click({modifiers:['Shift']});
  const canvas=await stage.boundingBox();
  await page.mouse.move(canvas.x+10,canvas.y+10);
  await page.mouse.down();
  await page.mouse.move(canvas.x+20,canvas.y+22,{steps:3});
  assert.equal(await stage.locator('.shader-node.selected').count(),0);
  await page.keyboard.press('Escape');await page.mouse.up();
  assert.equal(await stage.locator('.shader-node.selected').count(),2,'restore the pre-marquee selection');
  await stage.focus();await page.keyboard.press('Control+g');await stage.locator('.shader-group').waitFor();
  await page.screenshot({path:path.join(out,'M01-nodes.png')});
  const saved=(await read()).paint.materialGraph;
  const members=saved.nodes.filter(n=>n.ui?.group);
  assert.deepEqual(members.map(n=>n.id).sort(),['mapRange','voronoi']);
  console.log('Node solo and group verified');
  // An unrelated earlier node must not become the target of Tab or ungroup.
  await title('paint').click();await title('voronoi').click({modifiers:['Shift']});
  const fold=page.waitForResponse(r=>r.url().endsWith('/paint/commands'));
  await stage.focus();await page.keyboard.press('Tab');
  assert.ok((await fold).ok());
  const folded=(await read()).paint.materialGraph;
  assert.deepEqual(folded.nodes.filter(n=>n.ui?.fold).map(n=>n.id).sort(),['mapRange','voronoi']);
  await stage.focus();await page.keyboard.press('Control+Alt+g');
  await stage.locator('.shader-group').waitFor({state:'hidden'});
  const ungrouped=(await read()).paint.materialGraph;
  assert.equal(ungrouped.nodes.some(n=>n.ui?.group),false);
  assert.deepEqual(ungrouped.links,saved.links);
  await stage.focus();await page.keyboard.press('Control+z');
  await stage.locator('.shader-group').waitFor();
  assert.deepEqual((await read()).paint.materialGraph,folded);
  console.log('PASS mixed node selection targets the active group, undo restores the folded group');
  if(process.env.ARACHNE_NODE_PROOFS){
    const file=path.join(store.path,'M01-graph.arcd');
    await cli('project','save','--project',project,'--output',file);
    await fs.copyFile(file,path.join(out,'M01-graph.arcd'));
  }
  await editor.locator('select[aria-label=着色器类型]').selectOption('world',{force:true});
  const source=stage.locator('select[aria-label=光源]');
  await source.waitFor({state:'attached'});
  await source.selectOption('daylight',{force:true});
  await until(async()=> (await read()).paint.renderLighting?.world?.sky==='daylight');
  console.log('World lighting transaction verified');
  assert.deepEqual(errors,[]);
}finally{
  await browser?.close();server.stdin.end();await stopped;
}
