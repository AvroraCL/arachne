import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import {createTestRun} from './test-run-directory.mjs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';
import {paintToolsExecutable} from '../paint-tools.mjs';
import {meshHistory} from '../hard-surface.mjs';
import {unpack,writer,loadPart,boundary} from '../mesh-glb.mjs';
import {verifyMeshWeld} from './mesh-weld-integration.mjs';
import {verifyMeshDeletion} from './mesh-delete-integration.mjs';
import {pythonExecutable} from './python-runtime.mjs';

const root=path.resolve(import.meta.dirname,'..');
await using runDirectory=await createTestRun('阿拉克涅-网格-');
const data=runDirectory.path;
const socket=net.createServer().listen(0,'127.0.0.1');await once(socket,'listening');
const {port}=socket.address();await new Promise(done=>socket.close(done));
const origin='http://127.0.0.1:'+port,env={...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1'};
const child=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
let logs='',browser;
for(const stream of [child.stdout,child.stderr])stream.on('data',b=>logs=(logs+b).slice(-4000));
const cli=(...args)=>JSON.parse(execFileSync(path.join(path.dirname(paintToolsExecutable()),process.platform==='win32'?'arachne.exe':'arachne'),
  [...args,'--data-dir',data,'--json'],{cwd:root,env,windowsHide:true,encoding:'utf8'}));
async function until(check,limit=45000){
  for(const end=Date.now()+limit;Date.now()<end;){const result=await check();if(result)return result;await delay(200);}
  throw Error('等待网格验收超时 '+logs);
}
async function post(route,data,format='application/json'){
  const res=await fetch(origin+route,{method:'POST',headers:{Origin:origin,'Content-Type':format},body:format==='application/json'?JSON.stringify(data):data});
  if(!res.ok)throw Error(await res.text());return res;
}
async function verifyAddMesh(original){
  const route='/api/projects/'+original.id+'/paint/';
  const cursor=[2,-3,1];
  await post(route+'commands',{revision:original.revision,operations:[{op:'sceneCursor',position:cursor}]});
  const page=await browser.newPage({viewport:{width:1500,height:950}});
  try{
    await page.goto(origin+'/paint.html?project='+original.id);
    await page.locator('[data-area-mode=modeling]').click();
    const area=page.locator('.editor-area[data-editor=viewport]').first(),view=area.locator('.editor-viewport[data-state=ready]');
    const canvas=view.locator('canvas').first(),add=area.getByRole('button',{name:'添加',exact:true});
    const choose=async label=>{
      await page.getByRole('menuitem',{name:'网格',exact:true}).click();
      const result=page.waitForResponse(r=>r.url().endsWith('/paint/mesh-edit'));
      await page.getByRole('menuitem',{name:label,exact:true}).click();
      const response=await result,body=await response.json();assert.ok(response.ok(),JSON.stringify(body));return body;
    };
    await canvas.press('Shift+a');
    const made=await choose('立方体'),node=made.meshSelection.node;
    await until(async()=>await view.getAttribute('data-active-object')===String(node));
    const glb=async revision=>unpack(Buffer.from(await (await post(route+'model-glb',{revision})).arrayBuffer()));
    const object=(await glb(made.revision)).doc.nodes[node];assert.deepEqual(object.translation??object.matrix.slice(12,15),[2,1,3]);
    await canvas.press('Tab');
    await add.click();
    const edited=await choose('平面');
    await area.locator('.editor-message').filter({hasText:/已选 [1-9]\d* 点/}).waitFor();
    const file=await glb(edited.revision);
    assert.equal(file.doc.nodes.length,2);assert.equal(file.doc.meshes[file.doc.nodes[node].mesh].primitives.length,2);
    const undone=await (await post(route+'undo',{revision:edited.revision})).json();
    assert.equal(undone.source.reviewSource,made.source.reviewSource);
    const redone=await (await post(route+'redo',{revision:undone.revision})).json();
    const archive=path.join(data,'游标建模.zip');cli('project','save','--project',original.id,'--output',archive);
    const reopened=cli('project','open',archive);
    const restored=unpack(Buffer.from(await (await post('/api/projects/'+reopened.project+'/paint/model-glb',{revision:reopened.revision})).arrayBuffer()));
    assert.deepEqual(restored.doc.nodes,file.doc.nodes);
    assert.deepEqual(restored.doc.meshes,file.doc.meshes);
    assert.equal(redone.source.reviewSource,edited.source.reviewSource);
    console.log('PASS 游标处添加物体、编辑模式添加几何、自动选择、撤销重做与工程 ZIP 重开');
  }finally{await page.close();}
}
try{
  await until(()=>fetch(origin+'/api/health').then(r=>r.ok,()=>false));
  const cube=execFileSync(paintToolsExecutable(),['primitive-glb','cube','盖板']);
  const create=async()=>await (await post('/api/projects/model-import',cube,'model/gltf-binary')).json();
  const original=await create(),route='/api/projects/'+original.id,paint=route+'/paint/';
  const layer=await (await post(paint+'commands',{revision:original.revision,operations:[
    {op:'add',kind:'fill',patch:{name:'盖板编号',maskEnabled:true,maskBase:.6}}]})).json();
  const doc=await (await post(paint+'commands',{revision:layer.revision,operations:[{op:'stroke',target:'mask',
    id:layer.paint.layers[0].id,stroke:{radius:.12,hardness:.9,opacity:1,value:1,stamps:[[0,1,0,0,1,0]]}}]})).json();
  const read=async()=>await (await fetch(origin+route)).json();
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  await verifyAddMesh(await create());
  const curveProject=await create(),curvePage=await browser.newPage({viewport:{width:1500,height:950}});
  try{
    await curvePage.goto(origin+'/paint.html?project='+curveProject.id);
    const canvas=curvePage.locator('.editor-viewport[data-state=ready] canvas').first();
    await canvas.press('Shift+a');
    await curvePage.getByRole('menuitem',{name:'曲线放样'}).click();
    const dialog=curvePage.locator('dialog.mesh-smoothing-dialog[open]');
    await dialog.getByRole('button',{name:'添加截面'}).click();
    await dialog.getByRole('button',{name:'预览',exact:true}).click();
    await dialog.getByRole('alert').filter({hasText:'386 个面'}).waitFor();
    await dialog.getByRole('button',{name:'应用',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    await canvas.press('F9');
    await dialog.locator('.loft-grid input').nth(19).waitFor();
    await dialog.getByLabel('截面段数').fill('12');
    await dialog.getByRole('button',{name:'预览',exact:true}).click();
    await dialog.getByRole('alert').filter({hasText:'290 个面'}).waitFor();
    console.log('PASS 曲线放样新增截面、登记后 F9 回改和重新预览');
  }finally{await curvePage.close();}
  await verifyMeshDeletion(browser,origin,post,until,cli,data);
  const page=await browser.newPage({viewport:{width:1500,height:950}});page.setDefaultTimeout(45000);
  const seamPage=await browser.newPage({viewport:{width:1500,height:950}});
  try{await verifyMeshWeld(seamPage,origin,post,until);}
  finally{await seamPage.close();}
  await page.goto(origin+'/paint.html?project='+doc.id);
  await page.locator('[data-area-mode=modeling]').click();
  const area=page.locator('.editor-area[data-editor=viewport]').first(),canvas=area.locator('.editor-viewport[data-state=ready] canvas').first();
  await canvas.click();
  await area.getByRole('button',{name:'交互模式',exact:true}).click();
  await page.getByRole('option',{name:'编辑模式',exact:true}).click();
  const elements=area.getByRole('group',{name:'选择类型'}),pressed=elements.getByRole('button',{pressed:true});
  await elements.getByRole('button',{name:'选择边',exact:true}).click();
  assert.equal(await pressed.getAttribute('aria-label'),'选择边');
  await canvas.press('1');
  assert.equal(await pressed.getAttribute('aria-label'),'选择顶点');
  await canvas.press('3');
  assert.equal(await pressed.getAttribute('aria-label'),'选择面');
  await until(async()=>{await canvas.click();return (await area.locator('.editor-message').innerText()).includes('已选 1 面');});
  await area.getByRole('button',{name:'网格',exact:true}).click();
  await page.getByRole('menuitem',{name:'挤出面区域'}).click();
  const dialog=page.getByRole('dialog',{name:'挤出面区域'});
  await page.evaluate(async()=>{
    const {Mesh}=await import('three'),before=Mesh.prototype.onBeforeRender;
    Mesh.prototype.onBeforeRender=function(renderer,scene,camera,geometry,material,...rest){
      if(this.userData.meshPaintPreview)window.checkedMeshPaint={
        map:!!material.map,uv:geometry.attributes.uv?.count,index:geometry.index?.count,
        highlight:this.children.some(child=>child.isLineSegments)
      };
      return before.call(this,renderer,scene,camera,geometry,material,...rest);
    };
  });
  await dialog.getByRole('button',{name:'预览',exact:true}).click();
  await dialog.getByRole('alert').filter({hasText:'10 个面'}).waitFor();
  assert.match(await dialog.getByRole('alert').innerText(),/核对 1 层涂装/);
  assert.match(await dialog.getByRole('alert').getAttribute('title'),/盖板编号/);
  await page.waitForFunction(()=>window.checkedMeshPaint?.map&&window.checkedMeshPaint?.highlight&&
    window.checkedMeshPaint.uv>0&&window.checkedMeshPaint.index>0,{},{timeout:30000});
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal((await read()).revision,doc.revision);
  await canvas.press('Control+b');
  const hud=area.locator('.area-header .mesh-gesture');
  const hints=page.locator('.workbench-status [data-stat=hints]');
  const feedback=area.locator('.editor-preview-status .mesh-feedback');
  await hud.filter({hasText:'边倒角'}).waitFor();
  assert.equal(await area.locator('.editor-viewport-stage .mesh-gesture').count(),0);
  await hints.filter({hasText:'调整段数'}).waitFor();
  await page.keyboard.type('12.5');
  await page.mouse.wheel(0,-100);
  await hud.filter({hasText:/宽度 12\.5 mm.*段数 2.*轮廓/}).waitFor();
  assert.doesNotMatch(await hud.innerText(),/取消|确认|滚轮|个面/);
  await page.keyboard.press('Escape');
  await feedback.waitFor({state:'hidden'});
  await area.locator('.area-header-tools').waitFor();
  await hints.filter({hasText:'调整段数'}).waitFor({state:'hidden'});
  await canvas.press('Control+r');
  await hud.filter({hasText:'环切'}).waitFor();
  await page.mouse.wheel(0,-100);
  await hud.filter({hasText:'切割 2'}).waitFor();
  await page.keyboard.press('Escape');
  await canvas.press('e');
  await hud.waitFor();
  await page.keyboard.type('10');
  await feedback.filter({hasText:'10 个面'}).waitFor();
  await page.keyboard.press('Enter');
  await hud.waitFor({state:'hidden'});
  const edited=await read();assert.equal(edited.revision,doc.revision+1);
  await area.locator('.editor-message').filter({hasText:'已选 1 面'}).waitFor();
  assert.ok(Object.hasOwn(edited.paint.surfaceBindings,doc.source.files[doc.source.reviewSource]));
  const glb=Buffer.from(await (await post(paint+'model-glb',{revision:edited.revision})).arrayBuffer());
  const [op]=meshHistory(glb);assert.equal(op.type,'extrude');
  const external=await fetch(origin+paint+'update-glb?revision='+edited.revision,{method:'POST',
    headers:{Origin:origin,'Content-Type':'model/gltf-binary'},body:cube});
  assert.ok(!external.ok);assert.equal((await read()).revision,edited.revision);
  const undo=await (await post(paint+'undo',{revision:edited.revision})).json();
  assert.equal(undo.source.files[undo.source.reviewSource],doc.source.files[doc.source.reviewSource]);
  const redo=await (await post(paint+'redo',{revision:undo.revision})).json();
  assert.equal(redo.source.files[redo.source.reviewSource],edited.source.files[edited.source.reviewSource]);
  console.log('PASS 浏览器选面、预览、取消、快捷键确认、撤销和重做');
  const other=await create(),file=path.join(data,'编辑.json');
  await fs.writeFile(file,JSON.stringify({revision:other.revision,operation:op}));
  const fromCli=cli('mesh','--project',other.id,'--request',file);
  assert.equal(fromCli.source.files[fromCli.source.reviewSource],edited.source.files[edited.source.reviewSource]);
  const archive=path.join(data,'盖板.zip');cli('project','save','--project',other.id,'--output',archive);
  const reopened=cli('project','open',archive);
  await fs.writeFile(file,JSON.stringify({revision:reopened.revision,history:true}));
  assert.deepEqual(cli('mesh','--project',reopened.project,'--request',file),[op]);
  console.log('PASS CLI 与网页几何哈希一致，ZIP 重开保留操作，导出 GLB 可读取');
  await post(paint+'model-prepare',{revision:redo.revision});
  await until(async()=>{
    const state=await (await fetch(origin+paint+'model-state')).json();
    if(state.status==='failed')throw Error(state.error+' '+(state.logUrl?await (await fetch(origin+state.logUrl)).text():logs));return state.status==='ready';
  },180000);
  console.log('PASS 重新生成涂装表面');
  async function finished(job,projectRoute=route){
    return until(async()=>{
      const url=origin+projectRoute+'/jobs/'+job.id,state=await (await fetch(url)).json();
      if(['failed','cancelled','interrupted'].includes(state.status))throw Error(state.error+' '+await (await fetch(url+'/files/run.log')).text());
      return state.status==='completed'&&state;
    },300000);
  }
  const baked=await finished(await (await post(paint+'preview',{revision:redo.revision,requestId:crypto.randomUUID()})).json());
  const delivered=await finished(await (await post(paint+'export-glb',{revision:redo.revision,previewId:baked.id,confirmed:true,requestId:crypto.randomUUID()})).json());
  const paintedGlb=unpack(Buffer.from(await (await fetch(origin+delivered.glbUrl)).arrayBuffer()));
  assert.ok(paintedGlb.doc.images?.length);assert.equal(loadPart(paintedGlb,0).faces.size,10);
  console.log('PASS 带历史蒙版笔触的 4K PBR 烘焙与内嵌贴图 GLB 导出');
  const deleted=await (await post(paint+'mesh-edit',{revision:redo.revision,
    operation:{type:'deleteElements',node:0,mode:'face',parts:[{primitive:0,selected:[0]}]}})).json();
  assert.deepEqual(deleted.paint.layers,redo.paint.layers);
  const afterDelete=unpack(Buffer.from(await (await post(paint+'model-glb',{revision:deleted.revision})).arrayBuffer()));
  assert.equal(loadPart(afterDelete,0).faces.size,9);
  const restored=await (await post(paint+'undo',{revision:deleted.revision})).json();
  assert.deepEqual(restored.paint.layers,redo.paint.layers);
  assert.equal(restored.source.reviewSource,redo.source.reviewSource);
  console.log('PASS 挤出后删面保留历史蒙版笔触，撤销恢复原网格');
  const fixture=unpack(cube);fixture.doc.nodes[0].scale=[1,.05,.5];
  fixture.doc.nodes.push({mesh:0,name:'切割体',scale:[.03,.15,.04],translation:[-.75,0,0]});fixture.doc.scenes[0].nodes.push(1);
  const housing=await (await post('/api/projects/model-import',writer(fixture.doc,fixture.bin).finish(),'model/gltf-binary')).json();
  const endpoint='/api/projects/'+housing.id+'/paint/';
  const array={type:'array',node:1,count:6,axis:'X',mm:200};
  const row=await (await post(endpoint+'mesh-edit',{revision:housing.revision,operation:array})).json();
  const six=await (await post(endpoint+'mesh-edit',{revision:row.revision,operation:{node:0,type:'difference',cutter:1}})).json();
  const png=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=canvas.height=32;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#e04025';ctx.fillRect(8,4,6,24);ctx.fillRect(14,4,8,6);
    return canvas.toDataURL().split(',')[1];
  });
  const asset=await (await post(endpoint+'assets',{revision:six.revision,name:'盖板标记.png',data:png})).json();
  const marked=await (await post(endpoint+'commands',{revision:asset.document.revision,operations:[{op:'add',kind:'decal',
    patch:{name:'盖板编号',image:asset.asset.id,projector:{center:[.75,-.35,.05],normal:[0,0,1],up:[0,1,0],size:.18,depth:.08,rotation:0}}}]})).json();
  async function bakeMark(revision,id=housing.id){
    const projectRoute='/api/projects/'+id;
    const preview=await finished(await (await post(projectRoute+'/paint/preview',{revision,requestId:crypto.randomUUID()})).json(),projectRoute);
    const file=path.join(data,id+'-编号-'+revision+'.png');await fs.writeFile(file,Buffer.from(await (await fetch(origin+preview.colorUrl)).arrayBuffer()));
    return file;
  }
  const sixPixels=await bakeMark(marked.revision),change={revision:marked.revision,index:0,operation:{...array,count:8}};
  const ghost=await (await post(endpoint+'mesh-edit',{...change,preview:true})).json();
  assert.deepEqual(ghost.parts.map(p=>p.node),[0]);assert.ok(ghost.parts[0].affected.length);
  const eight=await (await post(endpoint+'mesh-edit',change)).json();
  const shell=Buffer.from(await (await post(endpoint+'model-glb',{revision:eight.revision})).arrayBuffer());
  assert.deepEqual(unpack(shell).doc.scenes[0].nodes,[0]);
  assert.equal(boundary([...loadPart(unpack(shell),0).faces.values()]).length,0);
  const eightPixels=await bakeMark(eight.revision);
  const compareMark=(before,after)=>execFileSync(pythonExecutable(),['-c',[
    'from PIL import Image','import numpy as np, sys',
    'def mark(path):','    rgb=np.asarray(Image.open(path).convert("RGB"))',
    '    return (rgb[:,:,0]>150) & (rgb[:,:,1]<110) & (rgb[:,:,2]<100)',
    'a,b=map(mark,sys.argv[1:])','assert a.sum()>100, "projected label missing"',
    'assert np.array_equal(a,b), "painted label moved"'
  ].join('\n'),before,after]);
  compareMark(sixPixels,eightPixels);
  const lid=await create(),lidRoute='/api/projects/'+lid.id+'/paint/';
  const meshEdit=async(revision,operation,index)=>(await post(lidRoute+'mesh-edit',{revision,operation,index})).json();
  const insetOp={node:0,primitive:0,type:'inset',mm:50,triangles:[0]};
  const inset=await meshEdit(lid.revision,insetOp);
  const groove=await meshEdit(inset.revision,{node:0,primitive:0,type:'extrude',mm:-10,triangles:inset.meshSelection.triangles});
  const label=await (await post(lidRoute+'assets',{revision:groove.revision,name:'编号.png',data:png})).json();
  const painted=await (await post(lidRoute+'commands',{revision:label.document.revision,operations:[{op:'add',kind:'decal',
    patch:{name:'盖板编号',image:label.asset.id,projector:{center:[0,0,1],normal:[0,0,1],up:[0,1,0],size:.25,depth:.08,rotation:0}}}]})).json();
  const before=await bakeMark(painted.revision,lid.id);
  const wider=await meshEdit(painted.revision,{...insetOp,mm:60},0);
  compareMark(before,await bakeMark(wider.revision,lid.id));
  const model=Buffer.from(await (await post(lidRoute+'model-glb',{revision:wider.revision})).arrayBuffer());
  assert.deepEqual(meshHistory(model).map(s=>s.mm),[60,-10]);
  const reverted=await (await post(lidRoute+'undo',{revision:wider.revision})).json();
  assert.equal(reverted.source.files[reverted.source.reviewSource],painted.source.files[painted.source.reviewSource]);
  console.log('PASS 带编号盖板由 50 改 60 mm、保留 10 mm 凹深、编号像素和一步撤销');
  console.log('PASS 六孔改八孔后，重新烘焙的 4K 贴图中投影编号像素逐点一致');
  console.log('PASS 已登记工程中调整隐藏切割体的阵列，预览高亮孔壁，导出封闭外壳');
}finally{
  await browser?.close();if(child.exitCode===null){const exit=once(child,'exit');child.kill();await exit;}
}
