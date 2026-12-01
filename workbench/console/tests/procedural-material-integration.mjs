import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {once} from 'node:events';
import {spawn,execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {defaultMaterialGraph,makeNode} from '../public/material-graph.mjs';
import {materialLinkKey} from '../public/material-graph-edit.mjs';
import {pythonExecutable} from './python-runtime.mjs';

const data=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-procedural-'));
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const port=socket.address().port,base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:new URL('..',import.meta.url),stdio:'inherit',
  env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',PYTHONDONTWRITEBYTECODE:'1'}});
let browser;
const headers={Origin:base,'Content-Type':'application/json'};
async function until(read,label){
  for(let i=0;i<320;i++){const result=await read();if(result)return result;await delay(100);}
  throw Error('等待超时：'+label);
}
async function api(route,body,status=200){
  const response=await fetch(base+route,body===undefined?{}:{method:'POST',headers,body:JSON.stringify(body)});
  const result=await response.json();
  assert.equal(response.status,status,JSON.stringify(result).slice(0,500));
  return result;
}
try{
  await until(()=>fetch(base+'/api/health').then(r=>r.ok,()=>false),'工作台启动');
  const project=await api('/api/projects',{workflowType:'pbr_paint',name:'渐变材质试板',modelTemplate:'plane'},201);
  const route='/api/projects/'+project.id,paint=route+'/paint';
  // Build the registered surface through the same endpoint used by the viewport.
  const initial=await fetch(base+paint+'/live',{method:'POST',headers,
    body:JSON.stringify({revision:project.revision,resolution:256,format:'pbr8'})});
  assert.equal(initial.status,200,initial.ok?'':await initial.text());
  assert.equal((await initial.arrayBuffer()).byteLength,256*256*15);
  execFileSync(pythonExecutable(),['-B','-c',`
import json,sys,weakref
from pathlib import Path
import numpy as np
from tests.python_reference.paint_worker import geometry
from tests.python_reference.paint_kernel import read_registration_cache

source=json.loads(sys.argv[1])
args=(source['cacheRun'],source['bundle'],source['material'],'material-atlas-test',16)
surface,protected,collision,eligible,uv,shape=geometry(*args)
cache=Path(source['cacheRun'])
report=json.loads((cache/'geometry_report.json').read_bytes())
member=next(slot['file'] for slot in report['materials'] if slot['name']==source['material'])
old=read_registration_cache(cache/'mapping'/(member+'.npz'),'owner','protected','collision','xyz',step=16,atlas=True)
assert shape==(256,256) and eligible.any() and (eligible<=surface.allowed).all()
np.testing.assert_array_equal(surface.allowed,(old['owner'].ravel()>=0)&~protected&~collision)
np.testing.assert_array_equal(surface.ids,np.flatnonzero(surface.allowed))
np.testing.assert_array_equal(surface.xyz,old['xyz'].reshape(-1,3))
np.testing.assert_array_equal(protected,old['protected'].ravel().astype(bool))
np.testing.assert_array_equal(collision,old['collision'].ravel().astype(bool))
retained=surface.owner[::71]
reference=old['owner'].ravel()[::71]
backing=retained
while isinstance(backing,np.ndarray):
    backing=backing.base
owner=weakref.ref(backing.obj.owner)
assert not retained.flags.writeable
del backing,surface,protected,collision,eligible,uv
geometry.cache_clear()
assert owner() is not None
np.testing.assert_array_equal(retained,reference)
del retained
assert owner() is None
`,JSON.stringify(project.source)],{cwd:new URL('..',import.meta.url),stdio:'inherit'});
  const graph=defaultMaterialGraph();
  graph.nodes.push(makeNode('ramp',100,310,'ramp'));
  graph.links=graph.links.filter(link=>link.to.port!=='color');
  graph.links.push({from:{node:'ramp',port:'color'},to:{node:'pbr',port:'color'}});
  await api(paint+'/commands',{revision:project.revision,operations:[{op:'shader',graph}]});
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/paint.html?project='+project.id);
  await page.locator('[data-area-mode=modeling]').click();
  const shader=page.locator('.editor-area[data-editor=shader]').first();
  const stage=shader.locator('.shader-stage');
  await stage.focus();await page.keyboard.press('Home');
  const ramp=shader.locator('[data-node=ramp]'),add=ramp.getByRole('button',{name:'添加色标'});
  const frame=shader.getByRole('button',{name:'全部显示',exact:true});
  const getStops=async()=>((await api(route)).paint.materialGraph.nodes.find(n=>n.id==='ramp').params.stops??[]);
  async function changed(action,endpoint='commands'){
    const response=page.waitForResponse(r=>r.url().endsWith('/paint/'+endpoint)&&r.request().method()==='POST');
    await action();assert.ok((await response).ok());
    await until(()=>frame.isEnabled(),'节点恢复编辑');
  }
  await changed(()=>add.click());
  assert.deepEqual(await getStops(),[{position:.5,color:'#bcbcbc'}]);
  await changed(()=>ramp.getByLabel('色标 1 颜色').fill('#c63018'));
  await changed(()=>add.click());
  await changed(()=>ramp.getByLabel('色标 1 位置（%）').fill('80').then(()=>ramp.getByLabel('色标 1 位置（%）').press('Enter')));
  const arranged=await getStops();
  assert.deepEqual(arranged.map(s=>s.position),[.5,.8]);
  assert.equal(arranged[0].color,'#c63018');
  await changed(()=>ramp.getByRole('button',{name:'移除色标 2'}).click());
  async function editMenu(id){
    await page.locator('.paint-menu summary').getByText('编辑',{exact:true}).click();
    await page.locator('#'+id).click();
  }
  await changed(()=>editMenu('undo'),'undo');assert.deepEqual(await getStops(),arranged);
  await changed(()=>editMenu('redo'),'redo');assert.deepEqual(await getStops(),arranged.slice(0,1));
  await page.reload();
  await ramp.getByLabel('色标 1 颜色').waitFor();
  assert.equal(await ramp.getByLabel('色标 1 颜色').inputValue(),'#c63018');
  await stage.focus();await page.keyboard.press('Control+Space');
  await stage.focus();await page.keyboard.press('Home');
  await ramp.locator('.shader-node-title').click();
  await shader.getByRole('button',{name:'聚焦所选节点'}).click();
  await ramp.screenshot({path:path.join(data,'渐变节点.png')});
  async function bake(doc,requestId){
    const job=await api(paint+'/preview',{revision:doc.revision,requestId},202);
    return until(async()=>{
      const j=await api(route+'/jobs/'+job.id);
      if(j.status==='failed')throw Error(j.error);return j.status==='completed'&&j;
    },requestId);
  }
  const baked=await bake(await api(route),'ramp-bake');
  const file=path.join(data,'色标-4K.png');
  await fs.writeFile(file,Buffer.from(await (await fetch(base+baked.colorUrl)).arrayBuffer()));
  execFileSync(pythonExecutable(),['-c',`from PIL import Image
import sys
with Image.open(sys.argv[1]) as im:
    assert im.size==(4096,4096)
    assert im.getpixel((2048,2048))==(198,48,24), im.getpixel((2048,2048))
`,file]);
  await shader.getByRole('button',{name:'添加材质节点'}).click();
  await changed(()=>page.getByRole('option',{name:'噪声纹理',exact:true}).click());
  const noise=shader.locator('[data-type=noise].shader-node');
  await stage.focus();await page.keyboard.press('Home');
  async function wire(source,output,target,port,{fromDirection='out',toDirection='in',modifier,valid}={}){
    const socketFor=(node,direction,name)=>node.locator('[data-direction='+direction+'][data-port='+name+']');
    async function socketBox(socket,direction,name){
      assert.ok(await socket.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),direction+' '+name+' socket is visible for drag');
      return socket.boundingBox();
    }
    const from=await socketBox(socketFor(source,fromDirection,output),fromDirection,output);
    const destination=socketFor(target,toDirection,port),to=await socketBox(destination,toDirection,port);
    await page.mouse.move(from.x+from.width/2,from.y+from.height/2);
    if(modifier==='Control')await page.keyboard.down(modifier);
    await page.mouse.down();
    if(modifier==='Alt')await page.keyboard.down(modifier);
    await page.mouse.move(to.x+to.width/2,to.y+to.height/2,{steps:8});
    if(valid!==undefined)await destination.locator('xpath=self::*[@data-link-'+(valid?'target':'invalid')+']').waitFor({timeout:5000});
    await page.mouse.up();
    if(modifier)await page.keyboard.up(modifier);
  }
  await changed(()=>wire(noise,'value',ramp,'value'));
  await changed(()=>wire(noise,'value',shader.locator('[data-node=pbr]'),'roughness'));
  async function preview(file){
    const current=await api(route);
    const response=await fetch(base+paint+'/live',{method:'POST',headers,body:JSON.stringify({revision:current.revision,resolution:256,format:'pbr8'})});
    assert.equal(response.status,200);
    const raw=Buffer.from(await response.arrayBuffer());assert.equal(raw.length,256*256*15);
    await fs.writeFile(path.join(data,file),raw);
    return current;
  }
  await preview('scale-5.raw');
  const scale=noise.getByLabel('噪声纹理 缩放');
  await changed(async()=>{await scale.fill('11');await scale.press('Enter');});
  const scaled=await preview('scale-11.raw');
  await changed(()=>editMenu('undo'),'undo');assert.equal(await scale.inputValue(),'5');
  await changed(()=>editMenu('redo'),'redo');
  await page.reload();assert.equal(await scale.inputValue(),'11');
  const reopened=await api(route);
  assert.deepEqual(reopened.paint.materialGraph,scaled.paint.materialGraph);
  const noiseBake=await bake(reopened,'noise-bake');
  for(const [key,url] of [['color',noiseBake.colorUrl],['roughness',noiseBake.materialUrls.roughness]]){
    const response=await fetch(base+url);assert.ok(response.ok);
    await fs.writeFile(path.join(data,key+'.png'),Buffer.from(await response.arrayBuffer()));
  }
  execFileSync(pythonExecutable(),['-c',`import sys
import numpy as np
from pathlib import Path
from PIL import Image
root=Path(sys.argv[1])
load=lambda name: np.fromfile(root/name,dtype=np.uint8).reshape(256,256,15)
old,new=load('scale-5.raw'),load('scale-11.raw')
color=np.asarray(Image.open(root/'color.png')).astype(int)
rough=np.asarray(Image.open(root/'roughness.png')).astype(int)
assert color.shape==(4096,4096,3) and rough.shape==(4096,4096)
assert np.mean(abs(old[:,:,4].astype(int)-new[:,:,4]))>5
assert np.mean(abs(old[:,:,:3].astype(int)-new[:,:,:3]))>5
# Baked centers are within half of a 4K texel of each live sample.
delta=abs(color[8::16,8::16]-new[:,:,:3])
assert np.percentile(delta,99)<4, np.percentile(delta,[50,99,100])
dr=abs(rough[8::16,8::16]-new[:,:,4])
assert dr.max()<=2,(dr.mean(),dr.max())
`,data]);
  console.log('PASS 单个噪声分支驱动渐变颜色和粗糙度，修改尺度、撤销重做、重开及同 UV 的实时与 4K 像素。');
  await shader.getByRole('button',{name:'添加材质节点'}).click();
  await changed(()=>page.getByRole('option',{name:'波纹纹理',exact:true}).click());
  await stage.focus();await page.keyboard.press('Control+Space');
  const wave=shader.locator('.shader-node[data-type=wave]'),pbr=shader.locator('[data-node=pbr]');
  await stage.focus();await page.keyboard.press('Home');
  await changed(()=>wire(wave,'color',pbr,'color'));
  await changed(()=>wire(wave,'value',pbr,'roughness'));
  await preview('bands.raw');
  async function option(node,label,value){
    await node.getByRole('button',{name:label,exact:true}).click();
    await changed(()=>page.getByRole('option',{name:value,exact:true}).click());
  }
  await option(wave,'波纹纹理 图案','条纹 · 沿 V');
  await preview('v.raw');
  await option(wave,'波纹纹理 图案','同心环');
  await option(wave,'波纹纹理 波形','三角');
  const phase=wave.getByLabel('波纹纹理 相位（弧度）');
  await changed(async()=>{await phase.fill('1.5');await phase.press('Enter');});
  const rings=await preview('rings.raw');
  await changed(()=>editMenu('undo'),'undo');assert.equal(await phase.inputValue(),'0');
  await changed(()=>editMenu('redo'),'redo');await page.reload();
  assert.equal(await phase.inputValue(),'1.5');
  assert.deepEqual((await api(route)).paint.materialGraph,rings.paint.materialGraph);
  const ringBake=await bake(await api(route),'rings-bake');
  for(const [key,url] of [['rings-color',ringBake.colorUrl],['rings-rough',ringBake.materialUrls.roughness]]){
    const response=await fetch(base+url);assert.ok(response.ok);
    await fs.writeFile(path.join(data,key+'.png'),Buffer.from(await response.arrayBuffer()));
  }
  execFileSync(pythonExecutable(),['-c',`import sys
from pathlib import Path
import numpy as np
from PIL import Image
root=Path(sys.argv[1])
read=lambda name: np.fromfile(root/name,dtype=np.uint8).reshape(256,256,15)
u,v,rings=map(read,['bands.raw','v.raw','rings.raw'])
assert np.array_equal(u[0,:,4],u[127,:,4]) and np.ptp(u[0,:,4])>240
assert np.array_equal(v[:,0,4],v[:,127,4]) and np.ptp(v[:,0,4])>240
rough=np.asarray(Image.open(root/'rings-rough.png')).astype(int)
color=np.asarray(Image.open(root/'rings-color.png')).astype(int)
assert color.shape==(4096,4096,3) and rough.shape==(4096,4096)
assert np.max(abs(rough[8::16,8::16]-rings[:,:,4]))<=2
assert np.percentile(abs(color[8::16,8::16]-rings[:,:,:3]),99)<=3
assert np.array_equal(color[...,0],color[...,1]) and np.array_equal(color[...,1],color[...,2])
`,data]);
  console.log('PASS 波纹沿 U/V 切换，环纹相位及波形可编辑，双通道 4K 像素、撤销重做和重开。');
  await stage.focus();await page.keyboard.press('Control+Space');
  await stage.focus();await page.keyboard.press('Home');
  await pbr.locator('.shader-node-title').click();
  await stage.focus();
  await changed(()=>page.keyboard.press('Shift+D'));
  const duplicated=(await api(route)).paint.materialGraph;
  const copy=duplicated.nodes.find(n=>n.type==='pbr'&&n.id!=='pbr');
  assert.ok(copy);
  assert.equal(copy.x,duplicated.nodes.find(n=>n.id==='pbr').x+32);
  assert.deepEqual(duplicated.links.filter(l=>l.to.node===copy.id).map(l=>l.from),
    duplicated.links.filter(l=>l.to.node==='pbr').map(l=>l.from));
  assert.equal(duplicated.links.find(l=>l.to.node==='output').from.node,'pbr');
  await stage.focus();await changed(()=>page.keyboard.press('Delete'));
  assert.deepEqual((await api(route)).paint.materialGraph,rings.paint.materialGraph);
  await changed(()=>editMenu('undo'),'undo');
  assert.deepEqual((await api(route)).paint.materialGraph,duplicated);
  await changed(()=>editMenu('undo'),'undo');
  assert.deepEqual((await api(route)).paint.materialGraph,rings.paint.materialGraph);
  await changed(()=>editMenu('redo'),'redo');
  await page.reload();await shader.locator(`[data-node="${copy.id}"]`).waitFor();
  assert.deepEqual((await api(route)).paint.materialGraph,duplicated);
  console.log('PASS 从节点编辑器复制和删除节点，保留输入连线和原输出，撤销、重做、重开一致。');

  // Keep one isolated wire to exercise the gestures on its actual SVG curve.
  const wireGraph=defaultMaterialGraph();
  wireGraph.nodes=[makeNode('value',40,60,'value'),makeNode('pbr',520,60,'pbr'),
    makeNode('output',890,60,'output'),makeNode('math',270,460,'math')];
  const editableWire={from:{node:'value',port:'value'},to:{node:'pbr',port:'roughness'}};
  wireGraph.links=[editableWire,wireGraph.links.at(-1)];
  await api(paint+'/commands',{revision:(await api(route)).revision,operations:[{op:'shader',graph:wireGraph}]});
  await page.reload();
  await shader.getByRole('button',{name:'最大化着色器编辑器',exact:true}).click();
  await stage.focus();await page.keyboard.press('Home');
  const key=materialLinkKey(editableWire);
  const wirePath=shader.locator('path[data-link='+JSON.stringify(key)+']');
  const middle=()=>wirePath.evaluate(path=>{
    const local=path.getPointAtLength(path.getTotalLength()/2);
    const screen=local.matrixTransform(path.getScreenCTM());
    return {x:screen.x,y:screen.y};
  });
  const math=shader.locator('[data-node=math]'),title=math.locator('.shader-node-title');
  const box=await math.boundingBox(),grip=await title.boundingBox(),mid=await middle();
  const start={x:grip.x+grip.width/2,y:grip.y+grip.height/2};
  await changed(async()=>{
    await page.mouse.move(start.x,start.y);
    await page.mouse.down();
    await page.mouse.move(mid.x+start.x-box.x-box.width/2,mid.y+start.y-box.y-box.height/2,{steps:8});
    await wirePath.and(shader.locator('path.inserting')).waitFor({timeout:5000});
    await page.mouse.up();
  });
  const spliced=(await api(route)).paint.materialGraph;
  assert.deepEqual(spliced.links.find(l=>l.to.node==='math')?.from,editableWire.from);
  assert.deepEqual(spliced.links.find(l=>l.to.port==='roughness')?.from,{node:'math',port:'value'});
  await changed(()=>editMenu('undo'),'undo');
  assert.deepEqual((await api(route)).paint.materialGraph,wireGraph);
  async function traceWire(modifier,cancel=false){
    const {x,y}=await middle();
    await page.mouse.move(x,y-20);
    await page.keyboard.down(modifier);
    await page.mouse.down({button:'right'});
    await page.mouse.move(x,y+20,{steps:8});
    await wirePath.and(shader.locator('path.cut')).waitFor({timeout:5000});
    if(cancel)await page.keyboard.press('Escape');
    await page.mouse.up({button:'right'});
    await page.keyboard.up(modifier);
  }
  await traceWire('Shift',true);
  assert.deepEqual((await api(route)).paint.materialGraph,wireGraph);
  await changed(()=>traceWire('Shift'));
  const routed=(await api(route)).paint.materialGraph,reroute=routed.nodes.find(n=>n.type==='reroute');
  assert.ok(reroute);
  assert.deepEqual(routed.links.find(l=>l.to.node===reroute.id)?.from,editableWire.from);
  assert.deepEqual(routed.links.find(l=>l.to.port==='roughness')?.from,{node:reroute.id,port:'output'});
  await changed(()=>editMenu('undo'),'undo');
  await changed(()=>traceWire('Control'));
  const cut=(await api(route)).paint.materialGraph;
  assert.deepEqual(cut.links,[wireGraph.links.at(-1)]);
  await changed(()=>editMenu('undo'),'undo');
  assert.deepEqual((await api(route)).paint.materialGraph,wireGraph);
  await changed(()=>editMenu('redo'),'redo');
  await page.reload();await shader.locator('[data-node=math]').waitFor();
  assert.deepEqual((await api(route)).paint.materialGraph,cut);
  console.log('PASS 拖动自动插入、划线切断及重定向，取消、撤销重做和重开一致。');

  const dragGraph=structuredClone(wireGraph);
  dragGraph.nodes.push(makeNode('value',40,280,'two'));
  dragGraph.links.push({from:{node:'two',port:'value'},to:{node:'pbr',port:'metallic'}},
    {from:{node:'value',port:'value'},to:{node:'math',port:'a'}});
  await api(paint+'/commands',{revision:(await api(route)).revision,operations:[{op:'shader',graph:dragGraph}]});
  await page.reload();
  await shader.getByRole('button',{name:'最大化着色器编辑器',exact:true}).click();
  await stage.focus();await page.keyboard.press('Home');
  const one=shader.locator('[data-node=value]'),two=shader.locator('[data-node=two]');
  const baseGraph=async()=> (await api(route)).paint.materialGraph;
  const sourceFor=(g,node,port)=>g.links.find(l=>l.to.node===node&&l.to.port===port)?.from.node;
  await changed(()=>wire(pbr,'roughness',pbr,'metallic',{fromDirection:'in',modifier:'Alt',valid:true}));
  const swapped=await baseGraph();
  assert.equal(sourceFor(swapped,'pbr','metallic'),'value');
  assert.equal(sourceFor(swapped,'pbr','roughness'),'two');
  await changed(()=>editMenu('undo'),'undo');assert.deepEqual(await baseGraph(),dragGraph);
  await changed(()=>editMenu('redo'),'redo');assert.deepEqual(await baseGraph(),swapped);
  await changed(()=>wire(one,'value',two,'value',{toDirection:'out',modifier:'Control',valid:true}));
  const replaced=await baseGraph();
  assert.equal(sourceFor(replaced,'pbr','metallic'),'two');
  assert.equal(sourceFor(replaced,'math','a'),'two');
  await changed(()=>wire(math,'b',one,'value',{fromDirection:'in',toDirection:'out',valid:true}));
  const reversed=await baseGraph();
  assert.equal(sourceFor(reversed,'math','b'),'value');
  const beforeInvalid=(await api(route)).revision;
  await wire(one,'value',pbr,'color',{valid:false});
  await shader.locator('.shader-error').filter({hasText:'类型不匹配'}).waitFor();
  assert.equal((await api(route)).revision,beforeInvalid);
  await page.reload();await shader.locator('[data-node=math]').waitFor();
  assert.deepEqual(await baseGraph(),reversed);
  console.log('PASS Alt 交换、Ctrl 批量换源、反向连线及不兼容插口，预览、撤销重做和重开一致。');
  assert.deepEqual(errors,[]);
  console.log('PASS 添加、调色、移动并重排色标，移除、撤销、重做和重开。4K 烘焙中心为 (198,48,24)。');
}finally{
  await browser?.close();server.kill('SIGTERM');
}
