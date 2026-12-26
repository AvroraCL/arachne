import {renderLightingDefaults,presetRenderLights} from '../public/render-lighting.mjs';
import {renderOpticsDefaults} from '../public/render-optics.mjs';
import assert from 'node:assert/strict';
import {createTestRun} from './test-run-directory.mjs';
import net from 'node:net';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright-core';

await using runDirectory=await createTestRun('arachne-camera-bookmarks-');
const data=runDirectory.path;
const socket=net.createServer().listen(0,'127.0.0.1');
await once(socket,'listening');
const port=socket.address().port,base='http://127.0.0.1:'+port;
await new Promise(resolve=>socket.close(resolve));
const server=spawn(process.execPath,['server.mjs','--port',String(port)],{cwd:new URL('..',import.meta.url),stdio:'inherit',
  env:{...process.env,ARACHNE_DATA_DIR:data,ARACHNE_ALLOW_EXTERNAL_DATA:'1',PYTHONDONTWRITEBYTECODE:'1'}});
let browser;
const headers={Origin:base,'Content-Type':'application/json'};
async function until(read,label){
  for(let i=0;i<180;i++){const result=await read();if(result)return result;await delay(100);}
  throw Error('等待超时：'+label);
}
async function api(route,body,status=200){
  const response=await fetch(base+route,body===undefined?{}:{method:'POST',headers,body:JSON.stringify(body)});
  const result=await response.json();
  assert.equal(response.status,status,JSON.stringify(result).slice(0,500));
  return result;
}
try{
  await until(()=>fetch(base+'/api/health').then(res=>res.ok,()=>false),'本地服务');
  let doc=await api('/api/projects',{workflowType:'pbr_paint',name:'同机位切换布光',modelTemplate:'cube'},201);
  const route='/api/projects/'+doc.id,paint=route+'/paint';
  const camera={projection:'perspective',eye:[0,0,600],up:[0,1,0],target:[0,0,0],fov:38,orthoHeight:10};
  const macro={...camera,eye:[.33333333,0,2.005],target:[.33333333,0,2]};
  const lighting={...renderLightingDefaults,preset:'studio'};
  const studio={...lighting,preset:'custom',lights:presetRenderLights('studio')};
  const shots=[
    {id:'a',name:'摄影棚',lighting:studio,optics:'source'},
    {id:'b',name:'日光',lighting:{...lighting,preset:'daylight'},optics:{...renderOpticsDefaults,fStop:8}}
  ];
  doc=await api(paint+'/commands',{revision:doc.revision,operations:[
    {op:'renderCamera',camera},{op:'renderLighting',lighting:studio},
    ...shots.map(({id,...patch})=>({op:'renderBookmark',action:'add',id,patch:{...patch,camera}})),
    {op:'renderBookmark',action:'add',id:'macro',patch:{name:'微距',camera:macro}}
  ]});
  browser=await chromium.launch({executablePath:process.env.ARACHNE_BROWSER,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  const page=await browser.newPage({viewport:{width:1640,height:980}}),errors=[];
  page.on('pageerror',error=>{errors.push(error.message);console.error(error);});
  await page.goto(base+'/paint.html?project='+doc.id);

  const stage=page.locator('.editor-viewport-stage').first();
  await stage.locator('.editor-viewport[data-state=ready]').waitFor();
  await stage.locator('button[title^="进入相机视图"]').click();
  const picker=stage.locator('.camera-hud-picker');
  assert.equal(await picker.inputValue(),'a');
  for(const [step,index] of [['下',1],['上',0]]){
    await stage.getByRole('button',{name:step+'一个摄像机'}).click();
    const updated=await until(async()=>{const next=await api(route);return next.revision>doc.revision&&next;},'切换机位');
    assert.equal(updated.revision,doc.revision+1);
    doc=updated;
    assert.deepEqual(doc.paint.renderCamera,camera);
    assert.equal(doc.paint.renderLighting.preset,shots[index].lighting.preset);
    assert.deepEqual(doc.paint.renderOptics,index?shots[index].optics:undefined);
    await until(async()=>await picker.inputValue()===shots[index].id,'活动机位');
  }
  console.log('PASS switching cameras with identical poses restores independent lighting and optics');
  await stage.locator('.camera-hud-lock').click();
  await stage.locator('.model-sidebar-handle').click({timeout:5000});
  await stage.locator('[role=tab][data-tab=view]').click({timeout:5000});
  const focal=stage.getByRole('spinbutton',{name:'视口相机焦距 (mm)'});
  await focal.click({timeout:5000});
  const entry=focal.locator('input');
  await entry.fill('70');
  await entry.press('Enter');
  const saved=await until(async()=>{const next=await api(route);return next.revision>doc.revision&&next;},'锁定跟随时调整焦距');
  const [w,h]=(await stage.locator('.camera-hud-size').innerText()).split(' × ').map(Number);
  const expectedFov=360/Math.PI*Math.atan(18/Math.max(1,w/h)/70);
  assert.ok(Math.abs(saved.paint.renderCamera.fov-expectedFov)<.00001);
  assert.deepEqual({...saved.paint.renderCamera,fov:38},camera);
  assert.deepEqual(saved.paint.renderBookmarks,doc.paint.renderBookmarks);
  await stage.locator('.camera-hud-exit').click();
  await stage.locator('button[title^="进入相机视图"]').click();
  assert.equal(await focal.getAttribute('aria-valuenow'),'70');
  assert.equal(await focal.getAttribute('aria-disabled'),'true');
  console.log('PASS locked lens edits survive re-entering the frame and keep saved bookmarks untouched');
  const selectLight=id=>page.locator('[data-scene-light-id="'+id+'"] .editor-layer-name').first().click({timeout:5000});
  await selectLight('key');
  await stage.locator('[role=tab][data-tab=item]').click({timeout:5000});
  const lockX=stage.getByRole('button',{name:'锁定位置 X'});
  await lockX.click({timeout:5000});
  const positionX=stage.getByRole('spinbutton',{name:'位置 X'});
  assert.equal(await positionX.getAttribute('aria-disabled'),'true');
  await selectLight('fill');
  assert.equal(await positionX.getAttribute('aria-valuenow'),String(studio.lights[1].position[0]));
  assert.equal(await positionX.getAttribute('aria-disabled'),'false');
  await positionX.click();
  await positionX.locator('input').fill('-2.3');
  await positionX.locator('input').press('Enter');
  const modified=await until(async()=>{const next=await api(route);return next.revision>saved.revision&&next;},'补光 X 轴');
  assert.deepEqual(modified.paint.renderLighting.lights[0],studio.lights[0]);
  assert.equal(modified.paint.renderLighting.lights[1].position[0],-2.3);
  await selectLight('key');
  assert.equal(await positionX.getAttribute('aria-disabled'),'true');
  console.log('PASS position locks stay on the targeted light');
  await stage.locator('.editor-viewport canvas').first().press('Control+Alt+Digit0');
  const aligned=await until(async()=>{const next=await api(route);return next.revision>modified.revision&&next;},'保存远处取景');
  assert.ok(Math.abs(aligned.paint.renderCamera.eye[2]-camera.eye[2])<1e-6,JSON.stringify(aligned.paint.renderCamera));
  console.log('PASS distant camera stays at the saved eye when aligning to the restored view');
  await page.locator('[data-scene-camera-bookmark="b"] .editor-layer-name').first().click();
  await page.keyboard.press('F3');
  await page.locator('#command-search').fill('渲染设置');
  await page.keyboard.press('Enter');
  const props=page.locator('.editor-area[data-editor=renderSettings]').first();
  await props.getByRole('tab',{name:'摄像机属性'}).click({timeout:5000});
  const projection=props.getByRole('radiogroup',{name:'相机投影方式'});
  const span=2*camera.eye[2]*Math.tan(camera.fov*Math.PI/360);
  let previous=aligned;
  for(const [label,kind] of [['正交','orthographic'],['透视','perspective']]){
    await projection.getByRole('radio',{name:label}).click({timeout:5000});
    const next=await until(async()=>{const next=await api(route);return next.revision>previous.revision&&next;},'书签投影');
    const view=next.paint.renderBookmarks[1].camera;
    assert.equal(view.projection,kind);
    assert.ok(Math.abs(view.orthoHeight-span)<1e-6,JSON.stringify(view));
    assert.ok(Math.abs(view.eye[2]-camera.eye[2])<1e-6);
    assert.deepEqual(next.paint.renderCamera,aligned.paint.renderCamera);
    assert.deepEqual(next.paint.renderBookmarks[0],aligned.paint.renderBookmarks[0]);
    previous=next;
  }
  console.log('PASS changing a bookmarked lens projection keeps its visible span');
  await page.locator('[data-scene-camera-bookmark="macro"] .editor-layer-name').first().click();
  const rotationX=stage.getByRole('spinbutton',{name:'旋转 X'});
  await rotationX.click({timeout:5000});
  await rotationX.locator('input').fill('30');
  await rotationX.locator('input').press('Enter');
  const rotated=await until(async()=>{const next=await api(route);return next.revision>previous.revision&&next;},'旋转微距机位');
  const shot=rotated.paint.renderBookmarks[2].camera;
  assert.deepEqual(shot.eye,macro.eye);
  assert.notDeepEqual(shot.target,macro.target);
  assert.ok(Math.abs(Math.hypot(...shot.eye.map((n,i)=>n-shot.target[i]))-.005)<1e-10);
  assert.deepEqual(rotated.paint.renderCamera,aligned.paint.renderCamera);
  console.log('PASS rotating a macro camera preserves the eye and target focus distance');
  assert.deepEqual(errors,[]);
}finally{
  try{await browser?.close();}finally{
    if(server.exitCode===null&&server.signalCode===null){const done=once(server,'exit');server.kill();await done;}
  }
}
