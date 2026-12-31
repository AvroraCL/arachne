import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {unpack,loadPart,writer} from '../mesh-glb.mjs';
import {seamModel} from './mesh-seam-fixture.mjs';

export async function verifyMeshWeld(page,origin,post,until){
  const pair=unpack(seamModel(.00005));
  pair.doc.nodes.push({mesh:0,name:'第二个网格'});
  pair.doc.scenes[0].nodes.push(1);
  const two=await(await post('/api/projects/model-import',writer(pair.doc,pair.bin).finish(),'model/gltf-binary')).json();
  await page.goto(origin+'/paint.html?project='+two.id);
  await page.locator('[data-area-mode=modeling]').click();
  const viewport=page.locator('.editor-area[data-editor=viewport]').first();
  const surface=viewport.locator('.editor-viewport[data-state=ready] canvas').first();
  await surface.press('a');
  await viewport.locator('.editor-message').filter({hasText:'已选 2 个物体'}).waitFor();
  await surface.press('Tab');
  await until(()=>viewport.getByRole('button',{name:'建模选择',exact:true}).isEnabled());
  await surface.press('1');
  await surface.press('a');
  await viewport.locator('.editor-message').filter({hasText:'已选 16 点'}).waitFor();
  const merge=page.getByRole('menuitem',{name:'按距离合并',exact:true});
  await surface.press('m');
  await merge.waitFor();
  await page.keyboard.press('Escape');
  await merge.waitFor({state:'hidden'});
  await surface.press('m');
  await merge.click();
  const batch=viewport.getByLabel('调整按距离合并');
  await batch.locator('output').filter({hasText:'已合并 4 个顶点'}).waitFor();
  await viewport.locator('.editor-message').filter({hasText:'已选 12 点'}).waitFor();
  assert.equal(await batch.getByRole('spinbutton').inputValue(),'0.1');
  console.log('PASS 多物体编辑全选 M 菜单、取消和一次按距离合并');
  const fixture=unpack(seamModel(.0005,{folded:true}));
  fixture.doc.nodes.push({mesh:0,name:'保持隐藏',scale:[.1,.1,.1]});
  fixture.doc.scenes[0].nodes.push(1);
  const imported=await(await post('/api/projects/model-import',writer(fixture.doc,fixture.bin).finish(),'model/gltf-binary')).json();
  const route='/api/projects/'+imported.id,url=origin+'/paint.html?project='+imported.id;
  const shot={projection:'perspective',eye:[3,2,4],target:[0,0,0],up:[0,1,0],fov:38,orthoHeight:4};
  const read=async()=>await(await fetch(origin+route)).json();
  async function model(){
    const document=await read(),response=await post(route+'/paint/model-glb',{revision:document.revision});
    const file=unpack(Buffer.from(await response.arrayBuffer()));
    const faces=[...loadPart(file,0,0,true).faces.values()];
    const image=file.doc.bufferViews[file.doc.images[0].bufferView];
    return {
      points:faces.map(face=>face.map(c=>c.p.toArray())),
      ids:faces.map(face=>face.map(c=>c.id)),
      normals:faces.map(face=>face.map(c=>c.n.toArray())),
      uv:faces.map(face=>face.map(c=>c.uv.toArray())),
      img:file.bin.subarray(image.byteOffset,image.byteOffset+image.byteLength)
    };
  }
  const before=await model();
  await page.goto(url);await page.locator('[data-area-mode=modeling]').click();
  const area=page.locator('.editor-area[data-editor=viewport]').first(),canvas=area.locator('.editor-viewport[data-state=ready] canvas').first(),msg=area.locator('.editor-message');
  await canvas.waitFor();
  const emptyCamera=area.getByRole('button',{name:'相机视图',exact:true});
  assert.equal(await emptyCamera.isDisabled(),true);
  const buttonBox=await emptyCamera.boundingBox();
  await page.mouse.click(buttonBox.x+buttonBox.width/2,buttonBox.y+buttonBox.height/2);
  assert.equal(await area.locator('[data-camera-frame]').count(),0);
  await canvas.press('Numpad0');
  assert.equal(await area.locator('[data-camera-frame]').count(),0);
  const doc=await(await post(route+'/paint/commands',{revision:imported.revision,operations:[{op:'renderCamera',camera:shot}]})).json();
  await page.reload();
  await canvas.waitFor();
  const tree=page.getByLabel('场景物体列表',{exact:true});
  const visibility=name=>tree.locator('[data-scene-object-id]').filter({hasText:name}).locator('.editor-eye-visibility');
  await visibility('保持隐藏').click();
  await tree.getByText('双面接缝',{exact:true}).click();
  await area.getByRole('button',{name:'交互模式',exact:true}).click();
  await page.getByRole('option',{name:'编辑模式',exact:true}).click();
  await until(()=>area.getByRole('button',{name:'建模选择',exact:true}).isEnabled());
  await canvas.press('1');
  await page.evaluate(async()=>{
    const {Mesh,Vector3}=await import('three');const prior=Mesh.prototype.onBeforeRender;
    Mesh.prototype.onBeforeRender=function(renderer,scene,camera,...args){
      if(this.userData.original&&this.isMesh&&this.geometry.attributes.position?.count===8){
        window.seamEye=camera.position.toArray();
        window.selectedSeamPoints=()=>{
          const points=[];
          scene.traverse(obj=>{
            if(!obj.isPoints||!obj.userData.indexedPosition||obj.renderOrder<5)return;
            for(const i of obj.geometry.index.array)points.push(new Vector3().fromBufferAttribute(obj.geometry.attributes.position,i).toArray());
          });
          return points.sort((a,b)=>a[2]-b[2]);
        };
        window.seamNormal=this.geometry.attributes.normal.getX(1);
        const rect=renderer.domElement.getBoundingClientRect();
        window.seamTestPoint=(x,z)=>{const p=new Vector3(x,0,z).applyMatrix4(this.matrixWorld).project(camera);return [rect.left+(p.x+1)*rect.width/2,rect.top+(1-p.y)*rect.height/2]};
      }
      return prior.call(this,renderer,scene,camera,...args);
    }
  });
  await canvas.press('Numpad7');await page.waitForFunction(()=>window.seamTestPoint&&document.querySelector('.editor-viewport[data-camera-view=top][data-projection=orthographic]'));
  const clickAt=(x,z)=>page.evaluate(([x,z])=>window.seamTestPoint(x,z),[x,z]);
  // Pick both endpoints from inside the left face. The right UV island stays unselected.
  await page.mouse.click(...await clickAt(-.012,.986));
  await msg.filter({hasText:'已选 1 点'}).waitFor();
  await page.keyboard.down('Shift');
  try{await page.mouse.click(...await clickAt(-.012,-.986));}finally{await page.keyboard.up('Shift');}
  await msg.filter({hasText:'已选 2 点'}).waitFor();
  await page.mouse.click(...await clickAt(-.4,0),{button:'right'});
  await page.getByRole('menu',{name:'视口操作'}).getByRole('menuitem',{name:'按距离合并',exact:true}).click();
  const panel=area.getByLabel('调整按距离合并'),status=panel.locator('output');
  const count=n=>status.filter({hasText:'已合并 '+n+' 个顶点'}).waitFor();
  const include=panel.getByRole('checkbox',{name:'未选中项'}),centroid=panel.getByRole('checkbox',{name:'向质心合并'}),sharp=panel.getByRole('checkbox',{name:'锐边'});
  assert.equal(await centroid.isChecked(),true);assert.equal(await include.isChecked(),false);assert.equal(await sharp.isChecked(),false);
  await count(0);await panel.getByRole('spinbutton').fill('1');await count(0);
  assert.equal((await read()).revision,doc.revision);
  await include.check();await count(2);
  const centered=await model();
  for(const i of [1,2])assert.equal(centered.points[0][i][0],before.points[1][0][0]/2);
  const bar=panel.locator('.workspace-range-field').first(),box=await bar.boundingBox(),saved=(await read()).revision;
  const sx=box.x+box.width*.7,sy=box.y+box.height/2;
  await page.mouse.move(sx,sy);await page.mouse.down();await page.mouse.move(sx-75,sy,{steps:8});
  await status.filter({hasText:/^合并 0 个顶点$/}).waitFor();
  assert.equal((await read()).revision,saved);
  await page.mouse.up();await count(0);
  await canvas.waitFor();
  assert.match(await visibility('双面接缝').getAttribute('aria-label'),/^隐藏/,'拖动预览结束后源物体应可见');
  assert.match(await visibility('保持隐藏').getAttribute('aria-label'),/^显示/,'预览不得恢复用户隐藏的物体');
  await panel.getByRole('spinbutton').fill('1');await count(2);
  await include.uncheck();await count(0);assert.deepEqual((await model()).points,before.points);
  await include.check();await count(2);
  await centroid.uncheck();await count(2);
  // Sample the rendered highlight just inside the orange face at the same camera.
  const highlight=async normals=>{
    await page.waitForFunction(nx=>Math.abs(window.seamNormal-nx)<1e-5,normals[0][1][0]);
    await canvas.waitFor();
    const [x,y]=await clickAt(-.09,.05);
    const png=await page.screenshot({clip:{x:Math.floor(x)-4,y:Math.floor(y)-4,width:9,height:9}});
    return page.evaluate(async encoded=>{
      const image=await createImageBitmap(await (await fetch('data:image/png;base64,'+encoded)).blob());
      const ctx=new OffscreenCanvas(9,9).getContext('2d');ctx.drawImage(image,0,0);
      const pixels=ctx.getImageData(0,0,9,9).data;image.close();
      return [0,1,2].map(c=>Math.round(pixels.filter((_,i)=>i%4===c).reduce((a,b)=>a+b,0)/81));
    },png.toString('base64'));
  };
  const smooth=await model(),off=await highlight(smooth.normals);
  await sharp.check();await count(2);
  const on=await highlight(before.normals);
  assert.ok(on.some((v,i)=>Math.abs(v-off[i])>4),'焊缝附近应有可见的着色差异 '+JSON.stringify({off,on}));
  console.log('焊缝像素 RGB',off,on);
  const welded=await model();assert.deepEqual(welded.uv,before.uv);assert.deepEqual(welded.img,before.img);
  assert.equal(new Set(welded.ids.flat()).size,6);
  assert.deepEqual(welded.points[1],before.points[1]);
  for(const [corner,[x,y,z]] of before.points[0].entries()){
    const expected=x===0?before.points[1].find(([rx,ry,rz])=>rx<.001&&ry===y&&rz===z):[x,y,z];
    assert.deepEqual(welded.points[0][corner],expected);
  }
  assert.deepEqual(welded.normals,before.normals);
  // Navigate the finished weld from an axis tip, including a release over a tip.
  const view=area.locator('.editor-viewport'),axis=area.locator('.vp-axis');
  const tip=name=>axis.locator('[data-axis="'+name+'"] circle');
  const clickTip=name=>tip(name).click();
  const namedView=name=>until(async()=>await view.getAttribute('data-camera-view')===name);
  await msg.filter({hasText:'已选 2 点'}).waitFor();
  const selectedEnds=()=>page.evaluate(()=>window.selectedSeamPoints());
  const expectedEnds=[welded.points[0][2],welded.points[0][1]];
  assert.deepEqual(await selectedEnds(),expectedEnds);
  const weldRevision=(await read()).revision;
  await clickTip('X+');await namedView('side');
  await clickTip('X+');await namedView('left');
  const centerOf=async locator=>{const b=await locator.boundingBox();return [b.x+b.width/2,b.y+b.height/2];};
  const [gx,gy]=await centerOf(tip('X-')),height=await view.evaluate(el=>el.clientHeight);
  const eye=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>done(window.seamEye))));
  await page.mouse.move(gx,gy);await page.mouse.down();
  await page.mouse.move(gx,gy+height/16,{steps:5});
  const oblique=await eye();
  await page.mouse.move(gx-height/4,gy+height/16,{steps:8});
  assert.ok(Math.hypot(...(await eye()).map((v,i)=>v-oblique[i]))>.1);
  const grazing=await highlight(before.normals);
  await page.mouse.move(gx-height,gy+height/16,{steps:24});
  await page.mouse.up();await namedView('user');
  assert.ok(Math.hypot(...(await eye()).map((v,i)=>v-oblique[i]))<1e-4);
  // End a separate drag over its original axis tip in an oblique view.
  const [tx,ty]=await centerOf(tip('Z+'));
  await page.mouse.move(tx,ty);await page.mouse.down();
  await page.mouse.move(tx-30,ty,{steps:4});await page.mouse.move(tx,ty,{steps:4});
  const released=await eye();
  await page.mouse.up();await delay(250);
  assert.deepEqual(await eye(),released);await namedView('user');
  const nav=area.getByRole('group',{name:'视口导航'}),projection=nav.getByRole('button',{name:'正交视图'});
  async function dragControl(name,dx,dy){
    const [x,y]=await centerOf(nav.getByRole('button',{name}));
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:6});await page.mouse.up();
    await eye();
  }
  const span=async()=>{
    const a=await clickAt(0,-1),b=await clickAt(0,1);
    return Math.hypot(a[0]-b[0],a[1]-b[1]);
  };
  await clickTip('Z+');await namedView('top');
  const beforeZoom=await span();
  await dragControl('缩放视图',0,-40);
  assert.ok(await span()>beforeZoom*1.05,'向上拖动应放大焊缝');
  const originalPoint=await clickAt(0,0);
  await dragControl('平移视图',-48,24);
  const panned=await clickAt(0,0);
  assert.ok(Math.abs(panned[0]-originalPoint[0]+48)<1&&Math.abs(panned[1]-originalPoint[1]-24)<1,'焊缝应跟随平移指针');
  await projection.click();await until(async()=>await view.getAttribute('data-projection')==='perspective');
  assert.equal(await projection.getAttribute('aria-pressed'),'false');
  const perspectiveSpan=await span();
  await dragControl('缩放视图',0,40);
  assert.ok(await span()<perspectiveSpan*.96,'透视下向下拖动应缩小焊缝');
  const beforeShot=await eye(),cameraButton=nav.getByRole('button',{name:'相机视图'});
  await cameraButton.click();await until(async()=>(await eye()).every((v,i)=>Math.abs(v-shot.eye[i])<1e-5));
  assert.equal(await cameraButton.getAttribute('aria-pressed'),'true');
  const lock=nav.getByRole('button',{name:'锁定相机到视图'});
  const navBounds=await nav.boundingBox(),beforeFrame=await canvas.boundingBox();
  assert.equal(await lock.getAttribute('aria-pressed'),'false');
  assert.equal(await projection.isVisible(),false);
  await dragControl('平移视图',-32,16);await dragControl('缩放视图',0,-45);
  assert.ok((await canvas.boundingBox()).width>beforeFrame.width);
  assert.deepEqual(await nav.boundingBox(),navBounds);
  assert.ok((await eye()).every((v,i)=>Math.abs(v-shot.eye[i])<1e-5));
  assert.equal((await read()).revision,weldRevision);
  await cameraButton.click();await until(async()=>(await eye()).every((v,i)=>Math.abs(v-beforeShot[i])<1e-5));
  assert.equal(await cameraButton.getAttribute('aria-pressed'),'false');
  await projection.click();await until(async()=>await projection.getAttribute('aria-pressed')==='true');
  assert.equal(await panel.isVisible(),true);
  assert.equal(await panel.getByRole('spinbutton').inputValue(),'1');
  assert.equal(await centroid.isChecked(),false);assert.equal(await include.isChecked(),true);assert.equal(await sharp.isChecked(),true);
  await msg.filter({hasText:'已选 2 点'}).waitFor();await count(2);
  assert.deepEqual(await selectedEnds(),expectedEnds);
  assert.equal((await read()).revision,weldRevision);
  await namedView('top');
  console.log('PASS 坐标球完整环绕、拖回轴端松手、正反视图及焊接选择保持', {top:on,grazing});
  await travel('Control+z',before);await travel('Control+Shift+z',welded);
  await area.getByRole('button',{name:'选择边',exact:true}).click();
  const hit=await clickAt(-.016,.08);
  await page.mouse.click(...hit);await msg.filter({hasText:'已选 1 边'}).waitFor();
  await canvas.press('g');await msg.filter({hasText:'Enter 确认'}).waitFor();
  await page.keyboard.press('x');await page.mouse.move(hit[0]+45,hit[1]+4,{steps:6});await page.keyboard.press('Enter');
  await until(async()=>(await read()).modeling?.steps?.length===1);
  const moved=await model();assert.deepEqual(moved.uv,welded.uv);assert.deepEqual(moved.img,welded.img);
  const shared=welded.ids[0].filter(id=>welded.ids[1].includes(id));assert.equal(shared.length,2);
  for(const id of shared){
    const a=welded.ids[0].indexOf(id),b=welded.ids[1].indexOf(id);
    assert.deepEqual(moved.points[0][a],moved.points[1][b]);assert.notDeepEqual(moved.points[0][a],welded.points[0][a]);
  }
  for(const [f,ids] of welded.ids.entries())for(const [i,id] of ids.entries())if(!shared.includes(id))assert.deepEqual(moved.points[f][i],welded.points[f][i]);
  async function travel(key,expected){
    const rev=(await read()).revision;
    await until(()=>area.getByRole('button',{name:'网格',exact:true}).isEnabled());
    await canvas.press(key);await until(async()=>(await read()).revision>rev);
    assert.deepEqual(await model(),expected);
  }
  await travel('Control+z',welded);await travel('Control+z',before);
  await travel('Control+Shift+z',welded);await travel('Control+Shift+z',moved);
  await page.reload();await canvas.waitFor();assert.deepEqual(await model(),moved);
  await cameraButton.click();await lock.click();
  assert.equal(await lock.getAttribute('aria-pressed'),'true');
  const cameraRevision=(await read()).revision;
  const [lx,ly]=await centerOf(nav.getByRole('button',{name:'平移视图'}));
  await page.mouse.move(lx,ly);await page.mouse.down();await page.mouse.move(lx-36,ly+18,{steps:4});
  await page.keyboard.press('Escape');await page.mouse.up();
  assert.equal((await read()).revision,cameraRevision);
  await dragControl('平移视图',-36,18);
  await until(async()=>(await read()).revision===cameraRevision+1);
  assert.notDeepEqual((await read()).paint.renderCamera.eye,shot.eye);
  await cameraButton.click();await canvas.press('Control+z');
  await until(async()=>(await read()).revision>cameraRevision+1);
  assert.deepEqual((await read()).paint.renderCamera.eye,shot.eye);
  console.log('PASS 相机锁拖动、Esc 取消、单步撤销恢复原机位');
  console.log('PASS 按距离合并实时计数、拖动共边、UV 与贴图、两次撤销重做及重开');
}
