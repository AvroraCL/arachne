import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {unpack,loadPart} from '../mesh-glb.mjs';
import {seamModel} from './mesh-seam-fixture.mjs';

export async function verifyMeshWeld(page,origin,post,until){
  const doc=await(await post('/api/projects/model-import',seamModel(),'model/gltf-binary')).json();
  const route='/api/projects/'+doc.id,url=origin+'/paint.html?project='+doc.id;
  const read=async()=>await(await fetch(origin+route)).json();
  async function model(){
    const document=await read(),response=await post(route+'/paint/model-glb',{revision:document.revision});
    const file=unpack(Buffer.from(await response.arrayBuffer()));
    const faces=[...loadPart(file,0,0,true).faces.values()];
    const image=file.doc.bufferViews[file.doc.images[0].bufferView];
    return {
      points:faces.map(face=>face.map(c=>c.p.toArray())),
      ids:faces.map(face=>face.map(c=>c.id)),
      uv:faces.map(face=>face.map(c=>c.uv.toArray())),
      img:file.bin.subarray(image.byteOffset,image.byteOffset+image.byteLength)
    };
  }
  const before=await model();
  await page.goto(url);await page.locator('[data-area-mode=modeling]').click();
  const area=page.locator('.editor-area[data-editor=viewport]').first(),canvas=area.locator('.editor-viewport[data-state=ready] canvas').first(),msg=area.locator('.editor-message');
  await canvas.waitFor();await page.getByLabel('场景物体列表',{exact:true}).getByText('双面接缝',{exact:true}).click();
  await area.getByRole('button',{name:'交互模式',exact:true}).click();
  await page.getByRole('option',{name:'编辑模式',exact:true}).click();
  await until(()=>area.getByRole('button',{name:'建模选择',exact:true}).isEnabled());
  await canvas.press('1');
  await page.evaluate(async()=>{
    const {Mesh,Vector3}=await import('three');const prior=Mesh.prototype.onBeforeRender;
    Mesh.prototype.onBeforeRender=function(renderer,scene,camera,...args){
      if(this.userData.original&&this.isMesh&&this.geometry.attributes.position?.count===8){
        const rect=renderer.domElement.getBoundingClientRect();
        window.seamTestPoint=(x,z)=>{const p=new Vector3(x,0,z).applyMatrix4(this.matrixWorld).project(camera);return [rect.left+(p.x+1)*rect.width/2,rect.top+(1-p.y)*rect.height/2]};
      }
      return prior.call(this,renderer,scene,camera,...args);
    }
  });
  await canvas.press('Numpad7');await page.waitForFunction(()=>!!window.seamTestPoint);
  await delay(350);
  const clickAt=(x,z)=>page.evaluate(([x,z])=>window.seamTestPoint(x,z),[x,z]);
  // Pick both endpoints from inside the left face. The right UV island stays unselected.
  await page.mouse.click(...await clickAt(-.012,.986));
  await msg.filter({hasText:'已选 1 点'}).waitFor();
  await page.keyboard.down('Shift');
  try{await page.mouse.click(...await clickAt(-.012,-.986));}finally{await page.keyboard.up('Shift');}
  await msg.filter({hasText:'已选 2 点'}).waitFor();
  await area.getByRole('button',{name:'网格',exact:true}).click();
  await page.getByRole('menuitem',{name:'按距离合并…'}).click();
  const dlg=page.getByRole('dialog',{name:'按距离合并'}),alert=dlg.getByRole('alert');
  await alert.filter({hasText:'将合并 0 个顶点'}).waitFor();
  const include=dlg.getByRole('checkbox',{name:'未选中',exact:true});
  assert.equal(await include.isChecked(),false);
  await dlg.getByRole('spinbutton').fill('1');await alert.filter({hasText:'将合并 0 个顶点'}).waitFor();
  await include.check();await alert.filter({hasText:'将合并 2 个顶点'}).waitFor();
  await include.uncheck();await alert.filter({hasText:'将合并 0 个顶点'}).waitFor();
  await include.check();await alert.filter({hasText:'将合并 2 个顶点'}).waitFor();
  assert.equal((await read()).revision,doc.revision);
  await dlg.getByRole('button',{name:'预览',exact:true}).click();
  await alert.filter({hasText:'2 个顶点 · 2 个面'}).waitFor();
  await dlg.getByRole('button',{name:'应用',exact:true}).click();await dlg.waitFor({state:'hidden'});
  await until(async()=>(await read()).revision===doc.revision+1);
  const welded=await model();assert.deepEqual(welded.uv,before.uv);assert.deepEqual(welded.img,before.img);
  assert.equal(new Set(welded.ids.flat()).size,6);
  assert.deepEqual(welded.points[1],before.points[1]);
  for(const [corner,[x,y,z]] of before.points[0].entries()){
    const expected=x===0?before.points[1].find(([rx,ry,rz])=>rx<.001&&ry===y&&rz===z):[x,y,z];
    assert.deepEqual(welded.points[0][corner],expected);
  }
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
  console.log('PASS 按距离合并实时计数、拖动共边、UV 与贴图、两次撤销重做及重开');
}
